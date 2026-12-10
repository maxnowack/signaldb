---
title: 'Vue Database: Local, Reactive and Offline Data in Vue'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/vue-database/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/vue-database/
- - meta
  - property: og:title
    content: 'Vue Database: Local, Reactive and Offline Data in Vue'
- - meta
  - property: og:description
    content: Which database to use in a Vue app, when Pinia or Vue Query is not enough, how the local options compare, and a SignalDB example with IndexedDB.
- - meta
  - name: description
    content: Which database to use in a Vue app, when Pinia or Vue Query is not enough, how the local options compare, and a SignalDB example with IndexedDB.
- - meta
  - name: keywords
    content: vue database, vue local database, vue.js database, vue indexeddb, vue offline database, vue client-side database, nuxt local database, vue local-first, pinia persistence, SignalDB Vue, Dexie Vue, RxDB Vue, TanStack DB Vue
---
# Vue Database

## What Is a Database in a Vue App?

**A database in a Vue app is a client-side data store that keeps records in the browser, persists them in IndexedDB or a similar storage, and answers queries that plug into Vue's reactivity. When a record changes, every `computed`, `watchEffect` and template that depends on a matching query updates, just as if the data were a `ref`.**

Vue apps usually split data between reactive state (`ref`, `reactive`, Pinia) and data fetched from an API (often cached with Vue Query). A local database adds a third place: a queryable copy of the user's data on the client that survives reloads and works without a network connection.

## Local Database vs. Pinia and Vue Query

| | Good for | Persistence | Offline writes | Queries |
|---|---|---|---|---|
| **`ref` / `reactive` / Pinia** | UI state and small shared state | Via plugins such as `pinia-plugin-persistedstate` (whole store, serialized) | Kept in memory only | Getters you write yourself |
| **Vue Query (TanStack Query)** | Server data that the app displays | Optional cache persistence | Mutations need the network | Keyed by request, not by field |
| **Local database** | Records the user creates and edits | Per record, in IndexedDB, OPFS or SQLite | Yes, synced later | Selectors on any field, sorting, paging |

**Pinia** is a great store for application state. It is not designed to hold thousands of records, filter them in many places, or save them efficiently: persisting a store usually means serializing the whole store on every change. Once a store grows getters like `openTodosByProject` and `searchTodos`, it is turning into a hand-written database.

**[Vue Query](https://tanstack.com/query/latest/docs/framework/vue/overview)** (`@tanstack/vue-query`) is the right tool when the server is the only source of truth. It caches responses per query key and refetches them, but it does not give you a local copy you can query freely, and a write waits for the server.

**A local database** is the better fit when:

- the app must keep working **offline** or on mobile connections,
- changes should appear **immediately** and sync in the background ([optimistic UI](/optimistic-ui/)),
- the same records appear in **several components** with different filters,
- the data should **still be there after a reload** without refetching it.

That is the [local-first](/local-first/) model: read and write locally, sync with the server in the background.

## Database Options for Vue

Fewer local databases ship official Vue bindings than React ones, so how a library reaches Vue's reactivity matters. The status below was checked against official documentation in December 2026; see the [database comparison](/comparison/) for more.

- **[SignalDB](/getting-started/)**: collections with MongoDB-like queries, persisted through storage adapters (IndexedDB, OPFS, localStorage) and synced with any backend through your own `pull` and `push` functions. `@signaldb/vue` uses Vue's own refs for reactivity, so there is no extra signals or observables library. MIT.
- **[RxDB](https://rxdb.info/)**: schemas, migrations and replication plugins. Queries are RxJS observables that you subscribe to and write into a `ref`. The free tier uses a Dexie-based storage; the IndexedDB, OPFS and SQLite storages are paid (Pro).
- **[Dexie.js](https://dexie.org/)**: a wrapper around IndexedDB. Its Vue tutorial combines `liveQuery()` with `useObservable()` from `@vueuse/rxjs`. Queries read IndexedDB directly, so large datasets do not have to fit in memory. Sync is offered through Dexie Cloud.
- **[TanStack DB](https://tanstack.com/db)**: live queries with joins and optimistic mutations on top of TanStack Query, with a `useLiveQuery` composable in `@tanstack/vue-db`. Persistence and offline transactions are opt-in. The first 1.0 release candidate came out in October 2026.
- **[PouchDB](https://pouchdb.com/)**: replicates with CouchDB-compatible servers. No Vue bindings; you listen to its changes feed. Last release: 9.0.0 (June 2024).
- **SQLite in the browser** ([SQLite WASM](https://sqlite.org/wasm), wa-sqlite): SQL with OPFS persistence inside a web worker. There is no reactivity layer, so updating refs after a write is your job.

WatermelonDB, which often shows up in these lists, is designed for React and React Native, not for Vue.

## Using SignalDB as a Vue Database

Vue's `ref()` already is a signal: it tracks who reads it and notifies them on change. The SignalDB adapter for Vue builds directly on that, so a query run inside `watchEffect()` is tracked by Vue itself. The [Vue guide](/guides/vue/) covers the basics; here is a complete to-do app with persistence.

```bash
npm install @signaldb/core @signaldb/indexeddb @signaldb/vue
```

### 1. Define the collection

```ts
// db.ts
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import createIndexedDBAdapter from '@signaldb/indexeddb'
import vueReactivityAdapter from '@signaldb/vue'

export type Todo = {
  id: string,
  title: string,
  completed: boolean,
}

export const dataAdapter = new DefaultDataAdapter({
  storage: createIndexedDBAdapter({
    databaseName: 'todo-app',
    version: 1,
    schema: {
      todos: ['completed'],
    },
  }),
})

export const Todos = new Collection<Todo>('todos', dataAdapter, {
  reactivity: vueReactivityAdapter,
  indices: ['completed'],
})
```

### 2. Write a small composable

Vue cannot clean up a SignalDB query automatically, so the cursor has to be released through `watchEffect`'s `onCleanup`. A composable keeps that in one place:

```ts
// useFind.ts
import { shallowRef, watchEffect } from 'vue'
import type { Cursor } from '@signaldb/core'

export default function useFind<U>(createCursor: () => Cursor<any, U>) {
  const items = shallowRef<U[]>([])
  watchEffect((onCleanup) => {
    const cursor = createCursor()
    items.value = cursor.fetch()
    onCleanup(() => cursor.cleanup())
  })
  return items
}
```

`watchEffect` re-runs when a collection change affects the query, and also when any Vue ref or prop read inside `createCursor` changes. `onCleanup` releases the previous cursor before each re-run and when the component unmounts. A `shallowRef` is enough, because every run assigns a new array: Vue does not need to wrap each record in a deep proxy.

### 3. Use it in a component

```vue
<script setup lang="ts">
import { ref } from 'vue'
import useFind from './useFind'
import { Todos } from './db'
import type { Todo } from './db'

const props = defineProps<{ showCompleted: boolean }>()

const isReady = ref(false)
Todos.ready().then(() => {
  isReady.value = true
})

const todos = useFind(() => Todos.find(
  props.showCompleted ? {} : { completed: false },
  { sort: { title: 1 } },
))

const title = ref('')

async function addTodo() {
  if (!title.value.trim()) return
  await Todos.insert({ title: title.value, completed: false })
  title.value = ''
}

function toggleTodo(todo: Todo) {
  return Todos.updateOne({ id: todo.id }, { $set: { completed: !todo.completed } })
}
</script>

<template>
  <p v-if="!isReady">Loading…</p>
  <template v-else>
    <form @submit.prevent="addTodo">
      <input v-model="title">
      <button type="submit">Add</button>
    </form>
    <ul>
      <li v-for="todo in todos" :key="todo.id">
        <label>
          <input type="checkbox" :checked="todo.completed" @change="toggleTodo(todo)">
          {{ todo.title }}
        </label>
      </li>
    </ul>
  </template>
</template>
```

What happens here:

- **Props are tracked for free.** `props.showCompleted` is read inside `watchEffect`, so the query is rebuilt when the prop changes. There is no dependency list to maintain.
- **Writes need no store action.** `insert` and `updateOne` update the collection, and every component with a matching query re-renders.
- **Empty is not the same as loading.** Until the collection has loaded from IndexedDB, the query returns an empty array. `Todos.ready()` resolves once the data is there, so the template can show a loading state instead of an empty list.

### Reading outside `watchEffect`

The Vue adapter cannot detect whether a query runs inside a reactive scope. A query in an event handler or a Pinia action would register a dependency that is never cleaned up. Pass `{ reactive: false }` there:

```ts
async function clearCompleted() {
  const count = Todos.find({ completed: true }, { reactive: false }).count()
  if (count === 0) return
  await Todos.removeMany({ completed: true })
}
```

## Persistence in Vue and Nuxt

The `DefaultDataAdapter` loads each collection from IndexedDB once at startup, answers queries synchronously from memory, and writes changes back record by record. Compared to a persisted Pinia store, nothing is serialized as a whole, and every collection can be queried by any field.

Other storages plug in the same way: [OPFS](/reference/opfs/) for larger datasets, [localStorage](/reference/localstorage/) for small ones, and the file system in [Electron](/guides/electron/). See [localStorage vs IndexedDB vs OPFS](/browser-storage/) for their limits. When you change the IndexedDB `schema`, raise its `version`; the stores are only updated during an upgrade.

In **Nuxt** or any other SSR setup, IndexedDB exists only in the browser. Create persisted collections in code that runs on the client only, for example a client-only plugin, and render the components that query them on the client.

## Offline Support and Sync

With a local database, the app reads and writes offline. To bring the data to the server and to other devices, register the collection with a [`SyncManager`](/sync/) and give it `pull` and `push` functions for your API:

```ts
import { SyncManager } from '@signaldb/sync'
import { dataAdapter, Todos } from './db'

export const syncManager = new SyncManager({
  id: 'app',
  dataAdapter,
  pull: async ({ apiPath }) => {
    const items = await fetch(apiPath).then(response => response.json())
    return { items }
  },
  push: async ({ apiPath }, { changes }) => {
    await fetch(apiPath, { method: 'POST', body: JSON.stringify(changes) })
  },
})

syncManager.addCollection(Todos, { name: 'todos', apiPath: '/api/todos' })

window.addEventListener('online', () => {
  syncManager.syncAll()
})
```

The sync manager persists its change queue in the stores `app-changes`, `app-snapshots` and `app-sync-operations`, so add those to the IndexedDB `schema` (the [offline-first article](/offline-first/#signaldb-a-case-study-in-offline-first-applications) shows the full schema). Local changes are replayed on top of the latest server data, so edits made offline are not lost; [Sync Flow & Conflict Resolution](/sync/#sync-flow-conflict-resolution) explains the details. Example apps exist for an [HTTP API](https://signaldb.js.org/examples/replication-http/), [Supabase](https://signaldb.js.org/examples/supabase/) and [Firebase](https://signaldb.js.org/examples/firebase/).

## Performance Tips for Vue

- **Use `shallowRef` for query results.** Records from a query are replaced as a whole on change, so deep reactivity adds proxy overhead without benefit.
- **Project the fields you show.** Fields read in the template are not tracked by the query. Use the `fields` option to [return only the fields](/queries/#projection) a component displays; then changes to other fields do not re-run it.
- **Paginate long lists** with `limit` and `skip`, and index the fields you filter by (`indices` on the collection and the IndexedDB `schema`).
- **Avoid leaked queries.** Every query outside `watchEffect` gets `{ reactive: false }`, and every cursor inside one is released with `onCleanup`. [`Collection.reportLargeQueries()`](/reference/core/collection/#reportlargequeries-rows-number-null) shows live queries that hold many rows.
- **Move a large data layer into a worker.** With the [`WorkerDataAdapter`](/reference/core/workerdataadapter/), storage, queries and writes run in a web worker. The collection API stays the same; queries then get their first result asynchronously, which [`Cursor#isLoading()`](/reference/core/cursor/#⚡️-isloading-reactive) reports.

## Frequently Asked Questions

### What is the best database for Vue?

For data that only lives on a server, any backend database works and Vue Query is the client side of it. For a local database in the browser, Dexie.js suits large datasets queried directly in IndexedDB, RxDB offers the most features, TanStack DB fits apps built on TanStack Query, and SignalDB integrates with Vue's own refs and syncs with an existing backend. The [comparison](/comparison/) has the details.

### How do I use IndexedDB in Vue?

You can call the IndexedDB API in a composable, but it has no change notifications, so you must refresh refs after every write yourself. A library such as SignalDB or Dexie.js keeps refs up to date when data changes.

### Can Pinia replace a database?

For UI state and small amounts of data, yes. For many records that are filtered, sorted, persisted and synced, a database is simpler: Pinia stays in charge of UI state, and records live in collections that any component can query.

### Does SignalDB work with Nuxt?

Yes, on the client. Collections persisted in IndexedDB must be created in the browser, since the storage does not exist during server-side rendering.

## Next Steps

- Follow the [Vue guide](/guides/vue/) and the [`@signaldb/vue` reference](/reference/vue/).
- Set up [sync](/sync/) with your backend.
- Read about [optimistic UI](/optimistic-ui/) and [local-first software](/local-first/).
- Compare the options in the [database comparison](/comparison/).
