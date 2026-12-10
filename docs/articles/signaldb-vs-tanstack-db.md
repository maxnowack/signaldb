---
title: 'SignalDB vs TanStack DB: Differences and When to Use Which'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/signaldb-vs-tanstack-db/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/signaldb-vs-tanstack-db/
- - meta
  - property: og:title
    content: 'SignalDB vs TanStack DB: Differences and When to Use Which'
- - meta
  - property: og:description
    content: SignalDB and TanStack DB compared, with reactivity, live queries, optimistic writes, sync, persistence and code side by side, plus when to use which.
- - meta
  - name: description
    content: SignalDB and TanStack DB compared, with reactivity, live queries, optimistic writes, sync, persistence and code side by side, plus when to use which.
- - meta
  - name: keywords
    content: signaldb vs tanstack db, tanstack db vs signaldb, tanstack db alternative, tanstack db comparison, tanstack db vs tanstack query, tanstack db offline, live queries, optimistic mutations, local-first database, reactive database, javascript database, signals
---
# SignalDB vs TanStack DB

SignalDB and TanStack DB both keep your app's data in client-side collections, answer reactive queries locally and apply writes optimistically before the server confirms them. The difference is where they start. **TanStack DB is a reactive client store on top of your API or sync engine.** It extends TanStack Query with typed collections, a SQL-like query builder with joins, and optimistic mutations that your handlers send to the server. **SignalDB is a local-first database** with MongoDB-style queries. It plugs into the signals of your framework, persists every collection locally and syncs with any backend through its own sync engine.

::: info About this comparison
This page is written by the SignalDB maintainers. Information about TanStack DB was checked against the [TanStack DB documentation](https://tanstack.com/db/latest/docs/overview), the [TanStack blog](https://tanstack.com/blog) and the [GitHub repository](https://github.com/TanStack/db) in December 2026, when the current release was 1.0 RC (`@tanstack/db` 1.0.0-rc.1.8). TanStack DB is moving quickly. If something is outdated, please [open an issue](https://github.com/maxnowack/signaldb/issues/new). For a comparison with more databases, see the [JavaScript database comparison](/comparison/).
:::

## Overview

| | SignalDB | TanStack DB |
|---|---|---|
| **Status** | Stable, v2 | 1.0 release candidate (RC1 announced October 2026) |
| **Core idea** | Local-first database with a sync engine for any backend | Reactive client store that loads data from TanStack Query or a sync engine |
| **Reactivity** | Signals of your framework via [reactivity adapters](/reactivity/) (Angular, Solid, Vue, Preact, Svelte, MobX and more); a hook for React | Live query hooks per framework (`useLiveQuery` in React) and `createEffect` for side effects |
| **Data model** | Schema-less document collections | Typed collections with a `getKey` function; optional Standard Schema validation |
| **Queries** | MongoDB-like selectors (powered by [mingo](https://github.com/kofrasa/mingo)), sort, projection, skip, limit; one collection per query | Query builder with `where`, `select`, joins, `groupBy`, aggregates, `distinct`, `orderBy`, `limit`, subqueries and nested `includes` |
| **Incremental updates** | A live query is updated from a description of each write | Differential dataflow (d2ts) updates query results incrementally, joins included |
| **Writes** | Local writes; the sync engine pushes them later | Optimistic mutations; `onInsert`/`onUpdate`/`onDelete` handlers write to the server, a failed handler rolls back |
| **Sync** | Built-in [sync engine](/sync/); you implement `pull` and `push` | Collection types: TanStack Query, ElectricSQL, PowerSync, RxDB, TrailBase, Supabase, Convex, Neon Realtime, custom |
| **Conflicts** | Local changes are replayed on the latest server data; last change wins | The server's synced state replaces the optimistic state; resolution depends on the backend |
| **Persistence** | Every collection through a storage adapter: IndexedDB, OPFS, localStorage, file system, SQLite | Optional: IndexedDB and localStorage collections, SQLite persistence packages per runtime |
| **Offline writes** | Pending changes are persisted and pushed on the next sync | Optional durable outbox (`@tanstack/offline-transactions`) |
| **Platforms** | Browser, web workers, Node.js, React Native/Expo, Electron | Browser, Node.js, React Native/Expo, Capacitor, Tauri, Electron, Cloudflare Durable Objects (persistence packages) |
| **Extras** | Full-text search plugin, worker data adapter, devtools (beta), multi-tab sync | SSR and TanStack Start integration, virtual props (`$synced`, `$origin`), paced mutations, on-demand sync |
| **License** | MIT | MIT |

## Reactivity: Your Signals vs. Live Query Hooks

SignalDB has no reactive primitives of its own. You run a normal query inside an effect of your framework (`effect`, `createEffect`, `watchEffect`, `$effect`, `autorun`), and a small [reactivity adapter](/reactivity/) registers the dependency. The query reruns when matching data changes, and the cursor is cleaned up when the effect is disposed. There are adapters for Angular, Solid, Vue, Preact, Svelte, MobX, Maverick, Meteor Tracker and several smaller signal libraries. In React, `@signaldb/react` turns any of them into a `useReactivity` hook. See [JavaScript Signals Explained](/signals/) for background.

TanStack DB ships one adapter per framework: React, Vue, Solid, Svelte, Angular and Preact. Each provides a live query primitive such as `useLiveQuery`, which returns the current rows and a status. Every live query is itself a collection that other queries can read from. Outside of components, `createEffect` runs callbacks when the rows of a query change.

**In practice:** both approaches give you components that update by themselves. SignalDB feels native if your app is already built on signals. TanStack DB feels native if you use TanStack Query or another TanStack library.

## Queries: Selectors vs. a Query Builder

SignalDB uses MongoDB-style selectors on a single collection: `find({ completed: false }, { sort: { createdAt: -1 }, limit: 20 })`. Operators like `$in`, `$regex` or `$elemMatch` work on any field without declaring anything up front. Relationships are composed in code: each query reads one collection, and `transformAll` loads related items in bulk for a whole result (see [Relationships](/relationships/)). For full-text and fuzzy search, [`@signaldb/search`](/queries/full-text-search/) keeps the index of a search library in sync with a collection.

TanStack DB has a typed, SQL-like query builder: `q.from({ todo: todos }).where(({ todo }) => eq(todo.completed, false))`. It supports inner, left, right and full joins, `groupBy` with aggregates, `distinct`, subqueries and `includes`, which shapes normalized data into nested results. Joins are TanStack DB's biggest advantage over SignalDB: filtering by a field of a related collection is one declarative query instead of two.

Both libraries update live queries incrementally. TanStack DB compiles each query into a differential dataflow graph and only processes the rows that changed. SignalDB updates a live query from a description of each write, so a write costs the size of the change, not the size of the data or of the result.

## Writes and Optimistic Updates

In both libraries a write is visible immediately. The difference is what happens next.

**TanStack DB** keeps optimistic state separately from synced data and overlays it in every query. A collection's `onInsert`, `onUpdate` and `onDelete` handlers send the change to your API. The optimistic state stays until the handler finishes and the confirmed data has synced back. If the handler throws, the change is rolled back. For more complex flows there are `createOptimisticAction`, manual transactions with `createTransaction`, and paced mutations (debounce, throttle, queue). Virtual props such as `$synced` let a query show which rows are still pending.

**SignalDB** writes to the local collection and persists the change right away. The [sync engine](/sync/) records every change and pushes all pending changes to your backend in a debounced `push`. If the push fails because of a network or server error, the changes stay queued and are retried on the next sync, also after a reload. If the server rejects a change (a validation error), you handle it in `push`, and the following pull restores the server's version. See [Optimistic UI](/optimistic-ui/) for the pattern in detail.

**In practice:** TanStack DB treats each mutation as a transaction with its own lifecycle, which suits request/response APIs. SignalDB treats the local database as the source of truth and syncs in the background, which suits apps that must keep working offline.

## Sync and Backends

**TanStack DB** gets its data from *collection types*. The Query Collection loads data with TanStack Query from any REST or RPC endpoint. Sync collections connect to sync engines and backends: ElectricSQL, PowerSync, RxDB, TrailBase, Supabase, Convex and Neon Realtime. You can also write your own collection type. Collections either load everything up front (eager mode) or load only what active queries request (on-demand mode), so a component's query can become the API call. If one of the integrations matches your backend, you get real-time sync with little code.

**SignalDB** has one generic [sync engine](/sync/), the `SyncManager`. You write a `pull` function that returns all items or the changes since the last sync, a `push` function that sends local changes, and optionally `registerRemoteChange` for live updates over WebSockets or server-sent events. The SyncManager queues and debounces pushes, replays local changes on the latest server data and coordinates [multiple tabs](/sync/multiple-tabs/). That keeps sync close to your existing REST or GraphQL API and your server's validation logic. For data that should be fetched on demand rather than synced, [`AutoFetchCollection`](/reference/core/autofetchcollection/) fetches the items of a query when it is observed and purges them later.

## Persistence and Offline Support

**SignalDB** is [local-first](/local-first/) by default: every collection can be [persisted](/data-persistence/) through a storage adapter for IndexedDB, OPFS, localStorage, the file system or SQLite. Pass the same data adapter to the `SyncManager`, and its queue of pending changes survives a reload too. The default data adapter keeps collections in memory for synchronous queries. The `AsyncDataAdapter` answers queries from storage instead, and the `WorkerDataAdapter` moves the data layer into a web worker.

**TanStack DB** started as an in-memory store, and persistence is now opt-in. Since version 0.6 there are SQLite persistence packages for the browser (OPFS), Node.js, React Native, Expo, Capacitor, Tauri, Electron and Cloudflare Durable Objects. The core package also includes IndexedDB and localStorage collections for local data. Pending mutations are stored separately by `@tanstack/offline-transactions`, a durable outbox with retries and leader election across tabs. Some sync collections (PowerSync, RxDB) bring their own local persistence.

**In practice:** both can now build offline-capable apps. In SignalDB, persistence and the offline write queue are part of the basic setup. In TanStack DB, you add them per collection when you need them.

## Framework and Platform Support

| | SignalDB | TanStack DB |
|---|---|---|
| **React** | `@signaldb/react` hook combined with a signal library | `@tanstack/react-db` |
| **Vue, Solid, Svelte, Angular, Preact** | Reactivity adapters | Framework packages |
| **Other reactivity libraries** | MobX, Maverick, Meteor Tracker, oby, Reactively, Sinuous, S.js, uSignal | – |
| **SSR** | Not a focus | SSR and hydration, TanStack Start integration |
| **React Native / Expo** | [Supported](/guides/react-native/), with SQLite persistence | Supported, with SQLite persistence |
| **Electron** | [`@signaldb/electron`](/guides/electron/): the main process owns the data, windows query it live | SQLite persistence for renderers |
| **Capacitor, Tauri** | No dedicated package; through a custom storage adapter | SQLite persistence packages |

## Bundle Size and Runtime

SignalDB's core depends on two libraries, `fast-sort` and `mingo`. Storage, sync, search and framework support are separate packages, so you only ship what you use. The core runs in browsers, web workers, Node.js and React Native's Hermes engine.

TanStack DB's core depends on `@tanstack/db-ivm` (its differential dataflow engine), `@tanstack/pacer-lite` and `@standard-schema/spec`. A typical setup adds a framework package, a collection package and, for the Query Collection, `@tanstack/query-core`. If your app already uses TanStack Query, part of that cost is already paid.

Bundle sizes change with every release, so measure both with your own bundler and the packages you actually import.

## Code Side by Side

The same task in both libraries: a React component that lists open todos from `/api/todos`, newest first, and toggles a todo optimistically.

**SignalDB** (persisted in IndexedDB, synced with the SyncManager; React uses Maverick signals through `@signaldb/react`):

```jsx
import { effect } from '@maverick-js/signals'
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import createIndexedDBAdapter from '@signaldb/indexeddb'
import maverickReactivityAdapter from '@signaldb/maverickjs'
import { createUseReactivityHook } from '@signaldb/react'
import { SyncManager } from '@signaldb/sync'

const dataAdapter = new DefaultDataAdapter({
  storage: createIndexedDBAdapter({
    databaseName: 'my-app',
    version: 1,
    schema: {
      'todos': ['completed'],
      // stores the SyncManager keeps its change queue in
      'app-changes': ['collectionName'],
      'app-snapshots': ['collectionName'],
      'app-sync-operations': ['collectionName', 'status'],
    },
  }),
})

const todos = new Collection('todos', dataAdapter, {
  reactivity: maverickReactivityAdapter,
})

const syncManager = new SyncManager({
  id: 'app',
  dataAdapter,
  pull: async () => ({ items: await fetch('/api/todos').then(res => res.json()) }),
  push: async (options, { changes }) => {
    // changes.added and changes.removed are handled the same way
    await Promise.all(changes.modified.map(async (todo) => {
      const response = await fetch(`/api/todos/${todo.id}`, {
        method: 'PUT',
        body: JSON.stringify(todo),
      })
      if (!response.ok) throw new Error('Push failed') // retried on the next sync
    }))
  },
})
syncManager.addCollection(todos, { name: 'todos' })

const useReactivity = createUseReactivityHook(effect)

function Todos() {
  const openTodos = useReactivity(
    () => todos.find({ completed: false }, { sort: { createdAt: -1 } }).fetch(),
    [],
  )

  const toggle = todo => todos.updateOne(
    { id: todo.id },
    { $set: { completed: !todo.completed } },
  )

  return (
    <ul>
      {openTodos.map(todo => (
        <li key={todo.id} onClick={() => toggle(todo)}>{todo.text}</li>
      ))}
    </ul>
  )
}
```

**TanStack DB** (loaded with the Query Collection; data lives in memory):

```tsx
import { QueryClient } from '@tanstack/query-core'
import { queryCollectionOptions } from '@tanstack/query-db-collection'
import { createCollection, eq, useLiveQuery } from '@tanstack/react-db'

type Todo = { id: string, text: string, completed: boolean, createdAt: string }

const queryClient = new QueryClient()

const todos = createCollection(
  queryCollectionOptions<Todo>({
    id: 'todos',
    queryKey: ['todos'],
    queryClient,
    queryFn: async () => (await fetch('/api/todos')).json(),
    getKey: todo => todo.id,
    onUpdate: async ({ transaction, collection }) => {
      const { original, modified } = transaction.mutations[0]
      const response = await fetch(`/api/todos/${original.id}`, {
        method: 'PUT',
        body: JSON.stringify(modified),
      })
      if (!response.ok) throw new Error('Update failed') // rolls back the optimistic change
      await collection.utils.refetch()
    },
  }),
)

function Todos() {
  const { data: openTodos } = useLiveQuery(q =>
    q.from({ todo: todos })
      .where(({ todo }) => eq(todo.completed, false))
      .orderBy(({ todo }) => todo.createdAt, 'desc'))

  const toggle = (todo: Todo) => todos.update(todo.id, (draft) => {
    draft.completed = !draft.completed
  })

  return (
    <ul>
      {openTodos.map(todo => (
        <li key={todo.id} onClick={() => toggle(todo)}>{todo.text}</li>
      ))}
    </ul>
  )
}
```

The difference in style is typical. TanStack DB attaches the server write to each mutation and rolls back on failure. To keep the data across reloads, you would add a SQLite persistence package and, for offline writes, the offline transactions outbox. SignalDB persists and queues by default and pushes all pending changes through one `push` function. The trade-off is a few more lines of setup.

## When to Choose TanStack DB

- Your app **already uses TanStack Query** or TanStack Start, and you want live queries on top of the data you load.
- You need **joins, aggregates or nested results** across collections in a single declarative query.
- Your backend is **ElectricSQL, PowerSync, Supabase, Convex, Neon or TrailBase**, and you want a ready-made integration.
- You want **per-mutation transactions** with automatic rollback when the server rejects a write.
- You need **SSR** with hydrated collections.
- Your data is too large to load up front, and you want **on-demand sync** driven by queries.

## When to Choose SignalDB

- Your framework is **signal-based** (Angular, Solid, Vue, Svelte 5, Preact) or you use MobX, and you want queries that use its reactivity directly.
- You want **local persistence and offline writes by default**, without assembling separate packages.
- You have **an existing backend** and want to keep full control over the sync logic in two functions.
- You prefer **MongoDB-style selectors** and schema-less documents.
- You need a **stable API** today rather than a release candidate.
- You build an **Electron app** in which several windows share live collections.

## Frequently Asked Questions

### Is TanStack DB a replacement for TanStack Query?

No. TanStack DB builds on TanStack Query. The Query Collection uses TanStack Query to fetch data, then TanStack DB adds normalized collections, live queries with joins and optimistic mutations on top. You can keep using TanStack Query for everything else and add TanStack DB where views need to combine or filter loaded data.

### Is TanStack DB stable?

As of December 2026, TanStack DB is at 1.0 release candidate. The maintainers announced RC1 in October 2026 and describe the API as stable and production-ready, but a final 1.0 had not been released yet. Check the [migration guide](https://tanstack.com/db/latest/docs/guides/migrate-to-1-0-rc) if you are upgrading from 0.x. SignalDB is in its second major version.

### Does TanStack DB work offline?

Yes, with opt-in packages. Since version 0.6, collections can be persisted in SQLite on the web and on mobile and desktop runtimes, and `@tanstack/offline-transactions` stores pending mutations in a durable outbox. Without them, TanStack DB keeps data in memory, and a reload fetches it again. In SignalDB, persistence and the queue of pending changes are part of the standard setup.

### Does SignalDB support joins like TanStack DB?

Not as a query operator. Each SignalDB query reads one collection, and related data is loaded with additional queries or in bulk with `transformAll`. You can express the same relationships, but filtering by a field of a related collection takes an extra query. See [Relationships](/relationships/).

## Further Reading

- [JavaScript Database Comparison](/comparison/): SignalDB, RxDB, Dexie.js, PouchDB, WatermelonDB, TinyBase and TanStack DB
- [SignalDB vs RxDB](/signaldb-vs-rxdb/): a detailed comparison with RxDB
- [Sync Engine](/sync/): how SignalDB syncs with any backend
- [Optimistic UI](/optimistic-ui/): how optimistic updates and rollbacks work
- [Local-First Software](/local-first/): the ideas behind local-first apps
