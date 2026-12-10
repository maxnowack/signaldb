---
title: 'React Local Database: Options and How to Use One'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/react-local-database/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/react-local-database/
- - meta
  - property: og:title
    content: 'React Local Database: Options and How to Use One'
- - meta
  - property: og:description
    content: When a React app needs a local database instead of useState or TanStack Query, how the options compare, and a full SignalDB example with IndexedDB.
- - meta
  - name: description
    content: When a React app needs a local database instead of useState or TanStack Query, how the options compare, and a full SignalDB example with IndexedDB.
- - meta
  - name: keywords
    content: react local database, react database, local database for react, react offline database, react indexeddb, react client-side database, react local-first, react native local database, useLiveQuery, SignalDB React, RxDB React, Dexie React
---
# React Local Database

## What Is a Local Database in React?

**A local database in a React app is a client-side data store that keeps your app's records in the browser (or on the device in React Native), persists them across reloads, and lets components query them. Components read the data with live queries and re-render when matching records change, no matter whether the change came from the user, another component or a background sync.**

React itself has no data layer. It renders whatever you hand it, and it leaves the question of where that data lives to you. For most apps the answer is a mix of component state and a server-state cache. A local database is the third option, and it is worth knowing when it is the right one.

## Local Database vs. useState, Redux and TanStack Query

The three approaches solve different problems:

| | Owns the data | Survives a reload | Works offline | Query by any field |
|---|---|---|---|---|
| **useState / Context / Redux / Zustand** | The client, in memory | Only with extra persistence code | Yes, but nothing is saved | You write the filters yourself |
| **TanStack Query, SWR** | The server; the client holds a cache | Optional cache persistence | Reads from cache; writes need the network | No; the cache is keyed by request |
| **Local database** | The client, on disk, synced with the server | Yes | Reads and writes | Yes |

**Plain state** (`useState`, Context, Redux, Zustand) is the right choice for UI state such as open dialogs, form input or the selected tab. It stops being a good fit once you store hundreds of records in it, filter and sort them in several places, and write code to save them in `localStorage`. At that point you are building a database by hand.

**A server-state cache** such as [TanStack Query](https://tanstack.com/query) is the right choice when the server owns the data and the app mostly shows it. Every query is a request, cached by its key. It does not give you a queryable copy of the data, and writes still go to the server first, so they wait for the network.

**A local database** fits when the data belongs to the user and the app should behave like a native app:

- the app has to work **offline** or on a bad connection,
- writes should show up **instantly**, without waiting for the server ([optimistic UI](/optimistic-ui/)),
- several components show **different views of the same records** (a list, a counter, a detail page) and must stay consistent,
- the data has to **survive a reload** without being fetched again.

This is the core of the [local-first](/local-first/) approach: the app reads and writes locally, and a sync engine exchanges changes with the server in the background.

## Options for a Local Database in React

React has the largest choice of local databases of any framework. Here is a short, neutral overview. Status was checked against each project's official documentation and releases in December 2026; the [database comparison](/comparison/) goes into more detail.

- **[SignalDB](/getting-started/)**: reactive collections with MongoDB-like queries. Data is held in memory and persisted through storage adapters (IndexedDB, OPFS, localStorage, and SQLite in React Native). It syncs with any backend through your own `pull` and `push` functions. React integration is a small hook from `@signaldb/react`. MIT.
- **[RxDB](https://rxdb.info/)**: the most feature-complete option, with schemas, migrations, encryption and replication plugins for many backends. Queries are RxJS observables. The free tier ships a Dexie-based storage; the IndexedDB, OPFS and SQLite storages are part of the paid Pro tier.
- **[Dexie.js](https://dexie.org/) with `useLiveQuery`**: a thin wrapper around IndexedDB. `useLiveQuery()` from `dexie-react-hooks` re-renders a component when the data behind a query changes. It queries IndexedDB directly, so data does not have to fit in memory. Sync is available through the Dexie Cloud service.
- **[TanStack DB](https://tanstack.com/db)**: live queries with joins and optimistic mutations on top of TanStack Query, with `useLiveQuery` from `@tanstack/react-db`. Local persistence and offline transactions are opt-in. It reached its first 1.0 release candidate in October 2026.
- **[PouchDB](https://pouchdb.com/)**: a CouchDB-style database with built-in two-way replication to CouchDB-compatible servers. It has no React bindings of its own; you subscribe to its changes feed. The latest release is 9.0.0 from June 2024.
- **[WatermelonDB](https://watermelondb.dev/)**: built for React Native apps with large datasets, backed by SQLite and lazily loaded. Its React integration is based on observables. It is still versioned as 0.x.
- **SQLite in the browser** ([official SQLite WASM build](https://sqlite.org/wasm), wa-sqlite): full SQL, persisted in OPFS from a web worker. It is a storage engine, not a React data layer: re-rendering on change is up to you or a library on top.

## Using SignalDB as a Local Database in React

The example below is a complete to-do list: a persisted collection, a reactive query inside a component, and inserts and updates. The [React guide](/guides/react/) explains each part of the setup in more depth.

Install SignalDB, the IndexedDB storage adapter, a signals library with its reactivity adapter, and the React bindings:

```bash
npm install @signaldb/core @signaldb/indexeddb @signaldb/react @maverick-js/signals @signaldb/maverickjs
```

### 1. Define the collection

The data adapter persists every collection in one IndexedDB database. The reactivity adapter connects queries to Maverick Signals, which the React hook builds on.

```ts
// db.ts
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import createIndexedDBAdapter from '@signaldb/indexeddb'
import maverickReactivityAdapter from '@signaldb/maverickjs'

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
  reactivity: maverickReactivityAdapter,
  indices: ['completed'],
})
```

### 2. Create the `useReactivity` hook

```ts
// useReactivity.ts
import { createUseReactivityHook } from '@signaldb/react'
import { effect } from '@maverick-js/signals'

const useReactivity = createUseReactivityHook(effect)
export default useReactivity
```

### 3. Query and write from a component

```tsx
// TodoList.tsx
import { useState } from 'react'
import type { FormEvent } from 'react'
import useReactivity from './useReactivity'
import { Todos } from './db'
import type { Todo } from './db'

export default function TodoList({ showCompleted }: { showCompleted: boolean }) {
  const [title, setTitle] = useState('')

  const { isReady, todos } = useReactivity(() => ({
    isReady: Todos.isReady(),
    todos: Todos.find(
      showCompleted ? {} : { completed: false },
      { sort: { title: 1 } },
    ).fetch(),
  }), [showCompleted])

  const addTodo = async (event: FormEvent) => {
    event.preventDefault()
    if (!title.trim()) return
    await Todos.insert({ title, completed: false })
    setTitle('')
  }

  const toggleTodo = (todo: Todo) => Todos.updateOne(
    { id: todo.id },
    { $set: { completed: !todo.completed } },
  )

  if (!isReady) return <p>Loading…</p>

  return (
    <>
      <form onSubmit={addTodo}>
        <input value={title} onChange={event => setTitle(event.target.value)} />
        <button type="submit">Add</button>
      </form>
      <ul>
        {todos.map(todo => (
          <li key={todo.id}>
            <label>
              <input
                type="checkbox"
                checked={todo.completed}
                onChange={() => toggleTodo(todo)}
              />
              {todo.title}
            </label>
          </li>
        ))}
      </ul>
    </>
  )
}
```

A few things are worth noting:

- **No `setState` after a write.** `insert` and `updateOne` change the collection, and every component whose query matches re-renders. A second component showing `Todos.find({ completed: false }).count()` stays in sync without any shared state.
- **Dependency list.** The second argument of `useReactivity` works like the one of `useEffect`. List the props and state the query depends on (`showCompleted` here), and the query is set up again when they change.
- **Loading state.** Until the collection has loaded from IndexedDB, a query returns an empty list, which looks exactly like "no to-dos". `Todos.isReady()` is reactive, so the component can tell the two apart.
- **Writes are asynchronous** and return promises, but the change is visible to queries right away.
- **Cleanup is automatic.** The hook stops the effect when the component unmounts, so live queries do not leak.

## Persistence in a React App

In the example, the `DefaultDataAdapter` loads each collection from IndexedDB once when the app starts, answers queries from memory, and writes every change back. That makes queries synchronous, which suits React's render model: there is no `Suspense` boundary or `useEffect` fetch for local data.

Other storage adapters work the same way: [OPFS](/reference/opfs/) for larger datasets in the browser, [localStorage](/reference/localstorage/) for small ones, and the file system in [Electron](/guides/electron/). Browser storage has limits and eviction rules; [localStorage vs IndexedDB vs OPFS](/browser-storage/) explains them.

Two things are specific to React projects:

- **Server-side rendering.** IndexedDB only exists in the browser. With Next.js, React Router or another SSR setup, create persisted collections in code that only runs on the client, and use them from client components.
- **React Native.** There is no IndexedDB on a phone. Use the [SQLite storage adapter](/reference/sqlite/) with `expo-sqlite` or `op-sqlite`; the components and the `useReactivity` hook stay the same. The [React Native guide](/guides/react-native/) covers the setup.

## Offline Support and Sync

A local database makes the app work offline. Sync makes the data follow the user to other devices. SignalDB's [`SyncManager`](/sync/) records every local change, keeps the queue in the same storage so it survives reloads, and calls `pull` and `push` functions that you write for your backend:

```ts
import { SyncManager } from '@signaldb/sync'
import { dataAdapter, Todos } from './db'

const syncManager = new SyncManager({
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
```

The sync manager stores its queue in the stores `app-changes`, `app-snapshots` and `app-sync-operations`. Add them to the IndexedDB `schema` and raise its `version` (see the [offline-first example](/offline-first/#signaldb-a-case-study-in-offline-first-applications)). Because the components read from the collection, data that arrives through sync renders like any local write. There are ready-made examples for [HTTP APIs](https://signaldb.js.org/examples/replication-http/), [Supabase](https://signaldb.js.org/examples/supabase/) and [Firebase](https://signaldb.js.org/examples/firebase/). When the app is open in several tabs, [Multiple Tabs](/sync/multiple-tabs/) shows how to sync once per browser.

## Performance Tips for React

- **Query only what a component renders.** A component re-renders when its query result changes. Narrow the selector, use `limit` for long lists, and use the `fields` option to [project](/queries/#projection) only the fields you display: changes to other fields then do not trigger a re-render.
- **Index the fields you filter by.** List them in `indices` on the collection and in the IndexedDB `schema`, as in the example.
- **One query per concern.** Ask for a count with `.count()` instead of fetching a list and measuring its length.
- **Keep heavy work off the main thread.** If a collection is large enough that queries or writes cost frames, run the data layer in a web worker with the [`WorkerDataAdapter`](/reference/core/workerdataadapter/). Collections and components keep the same API; queries are then answered asynchronously, and [`Cursor#isLoading()`](/reference/core/cursor/#⚡️-isloading-reactive) tells you when a query has its first result.
- **Find long-lived queries.** [`Collection.reportLargeQueries()`](/reference/core/collection/#reportlargequeries-rows-number-null) warns about live queries that hold many rows, which helps when an app gets slow over time.

## Frequently Asked Questions

### What is the best local database for React?

It depends on the app. Dexie.js is a direct choice for large datasets in IndexedDB. RxDB has the most features and replication plugins. TanStack DB fits apps already built on TanStack Query. WatermelonDB targets React Native. SignalDB is a lightweight option with MongoDB-like queries and sync with your existing backend. See the [comparison](/comparison/) for the details.

### Can I use IndexedDB directly in React?

You can, but the raw IndexedDB API is asynchronous, callback-based and has no change notifications, so you have to re-query and update state yourself after every write. A library such as Dexie.js or SignalDB handles that and re-renders components when data changes.

### Do I still need Redux or Zustand with a local database?

Usually only for UI state. Records the app works with (to-dos, documents, messages) belong in the database, where every component can query them. Small UI state such as open panels or the current filter can stay in `useState` or a store.

### Does SignalDB work with React Native?

Yes. `@signaldb/core` runs on Hermes and `@signaldb/react` works unchanged. On the device, collections are persisted in SQLite with [`@signaldb/sqlite`](/reference/sqlite/). See the [React Native guide](/guides/react-native/).

## Next Steps

- Follow the [React guide](/guides/react/) for the full setup.
- Learn how [sync](/sync/) works with your backend.
- Read about [optimistic UI](/optimistic-ui/) and [local-first software](/local-first/).
- Compare SignalDB with other databases in the [database comparison](/comparison/).
