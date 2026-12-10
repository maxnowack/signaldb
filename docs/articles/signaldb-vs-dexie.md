---
title: 'SignalDB vs Dexie.js: Differences and When to Use Which'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/signaldb-vs-dexie/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/signaldb-vs-dexie/
- - meta
  - property: og:title
    content: 'SignalDB vs Dexie.js: Differences and When to Use Which'
- - meta
  - property: og:description
    content: 'SignalDB vs Dexie.js: an IndexedDB wrapper compared with a reactive data layer. Queries, live queries, large datasets, sync, Dexie Cloud and code side by side.'
- - meta
  - name: description
    content: 'SignalDB vs Dexie.js: an IndexedDB wrapper compared with a reactive data layer. Queries, live queries, large datasets, sync, Dexie Cloud and code side by side.'
- - meta
  - name: keywords
    content: signaldb vs dexie, dexie vs signaldb, dexie.js, dexie alternative, dexie alternatives, dexie cloud, dexie liveQuery, useLiveQuery, indexeddb wrapper, local-first database, offline-first database, javascript database
---
# SignalDB vs Dexie.js

**Dexie.js is a wrapper around IndexedDB**: it gives the browser's built-in database a pleasant API, queries it through the indexes you declare, and turns those queries into live queries. **SignalDB is a reactive data layer** that answers MongoDB-like queries in memory, plugs them into your framework's signals, and can *persist* to IndexedDB (or OPFS, SQLite, the file system) underneath. In short: with Dexie, IndexedDB is the database; with SignalDB, IndexedDB is one place to store the data.

::: info About this comparison
This page is written by the SignalDB maintainers. Information about Dexie.js was checked against [dexie.org](https://dexie.org/), the [Dexie.js repository](https://github.com/dexie/Dexie.js) and the npm registry (Dexie 4.4.7, December 2026). If something is outdated, please [open an issue](https://github.com/maxnowack/signaldb/issues/new). For a comparison with more databases, see the [JavaScript database comparison](/comparison/).
:::

## Overview

| | SignalDB | Dexie.js |
|---|---|---|
| **What it is** | Reactive data layer with pluggable storage and sync | Wrapper around IndexedDB |
| **Data model** | Schema-less document collections | IndexedDB object stores; the schema declares the primary key and indexes |
| **Queries** | MongoDB-like selectors (powered by [mingo](https://github.com/kofrasa/mingo)) on any field, sort, projection, skip, limit | `where()` clauses on declared indexes (including compound and multi-entry indexes), plus JavaScript `filter()` |
| **Where queries run** | In memory, synchronously, by default; against storage or in a web worker with other data adapters | In IndexedDB, asynchronously |
| **Reactivity** | Signals of your framework via [reactivity adapters](/reactivity/); a hook for React | `liveQuery()` observables; `useLiveQuery()` for React |
| **Storage** | IndexedDB, OPFS, localStorage, SQLite, file system; custom adapters | IndexedDB |
| **Large datasets** | `AsyncDataAdapter` reads from storage instead of memory | Native: nothing is loaded that a query does not read |
| **Multiple tabs** | Each tab holds its own copy; a `SharedWorker` setup shares one | Live queries update across tabs out of the box |
| **Sync** | Built-in [sync engine](/sync/); you implement `pull` and `push` for your backend | Dexie Cloud (hosted or self-hosted, commercial) or your own code |
| **Platforms** | Browser, Node.js, React Native, Electron | Browser, Electron, Capacitor |
| **Bundle size** (min+gzip, Bundlephobia) | About 54 KB for `@signaldb/core` including mingo | About 31 KB for `dexie` |
| **License** | MIT, all packages free | Apache 2.0; Dexie Cloud is a paid service with a free tier |

## Data Model and Queries

Dexie mirrors IndexedDB's model. You declare a schema once per version — `db.version(1).stores({ todos: '++id, listId, [listId+createdAt]' })` — where the first entry is the primary key and the rest are indexes. Every `where()` query walks one of those indexes, which is why Dexie queries are fast on large tables: IndexedDB never touches records outside the key range. Compound indexes (`[listId+createdAt]`) let you filter on one field and sort on another in a single index walk, and multi-entry indexes (`*tags`) index the elements of an array.

The trade-off is that the query shape is bound to the index design. A condition on a field without an index ends up in `filter()`, a JavaScript predicate that Dexie runs on each record it reads. Sorting by a non-indexed field (`sortBy()`) happens in memory after the read. And because IndexedDB keys cannot be booleans, `completed: false` can never be an index lookup; such conditions are a filter or a modeling decision (`0`/`1`). Changing which queries are fast means changing the schema and bumping the version.

SignalDB is schema-less. A query is a [MongoDB-like selector](/queries/) such as `{ listId, completed: false, priority: { $gte: 2 } }`, with `$or`, `$in`, `$regex`, nested fields and arrays, plus `sort`, `skip`, `limit` and `fields` in the options. Any field can be queried at any time, without declaring it first. [Indexes](/reference/core/collection/) are an optimization you add for frequent lookups, not a precondition.

**In practice:** if you know your access patterns and can design indexes for them, Dexie's queries are lean and predictable. If queries are ad hoc, user-defined or change often, SignalDB's selectors are more flexible.

## Reactivity

Dexie's `liveQuery()` takes a function that performs Dexie calls and returns an observable. Dexie records which index ranges the query read and re-runs it when a committed write touches one of those ranges, including writes from other tabs and workers. In React, `useLiveQuery()` from `dexie-react-hooks` wraps this; it returns `undefined` until the first result arrives. Svelte can use the observable as a store directly, Angular through the `async` pipe, and Vue through `useObservable()` from VueUse.

SignalDB does not ship its own observable. You run a normal query inside your framework's effect or computed — `effect`, `createEffect`, `watchEffect`, `$effect`, `autorun` — and the query registers a dependency through a small [reactivity adapter](/reactivity/). There are adapters for Angular, Solid, Vue, Svelte, Preact, MobX, Meteor and others, and a hook factory for React. Results are plain arrays, re-computed from the in-memory data on every relevant change, and `cursor.isLoading()` tells you whether a result is real or still the empty placeholder.

**In practice:** both libraries give you live queries. Dexie's are observable-based and framework-agnostic; SignalDB's feel like any other signal in a signal-based framework (see [JavaScript Signals Explained](/signals/)).

## Persistence and Large Datasets

This is the biggest structural difference.

With Dexie, IndexedDB *is* the database. Nothing is loaded into memory unless a query reads it, so a table with a million records is not a problem as long as your queries use indexes. Every read is asynchronous, which is the nature of IndexedDB.

With its default [data adapter](/data-adapters/), SignalDB loads each collection into memory and persists changes through a [storage adapter](/data-persistence/) such as [IndexedDB](/reference/indexeddb/). Queries are synchronous and very fast, and writes appear in the UI immediately, but all documents of a collection live in memory. That suits typical per-user data — thousands to tens of thousands of documents — and becomes a cost well before Dexie would notice.

For data that should not be held in memory, SignalDB has two other data adapters:

- **`AsyncDataAdapter`** answers every query from storage. With the IndexedDB adapter, an equality on an indexed field becomes an IndexedDB key-range read; the rest of the selector, the sort and the window are evaluated in JavaScript. That is a real improvement over loading everything, but Dexie is still closer to the metal for range queries and index-ordered paging.
- **`WorkerDataAdapter`** moves the data layer into a web worker, so large queries and writes do not cost frames on the main thread.

Dexie also handles **multiple tabs** natively: all tabs read the same IndexedDB, and live queries update everywhere. In SignalDB with the default adapter, each tab holds its own copy; to share one, you run a `WorkerDataAdapterHost` in a `SharedWorker` (see [Multiple Tabs](/sync/multiple-tabs/)).

## Sync: Dexie Cloud vs. SyncManager

Dexie itself has no sync engine. Sync comes from **Dexie Cloud**, an add-on (`dexie-cloud-addon`) plus a server that adds authentication, access control through realms and roles, sharing, and real-time updates. Conflicts are resolved on the server: operations are re-executed against current data, changes to different properties of the same object merge, and for the same property the later write wins. For collaborative text, Dexie supports Y.js documents.

Dexie Cloud is commercial. As of December 2026 it offers a free hosted tier (3 production users, 100 MB), a Pro tier billed per user (€0.12 per user per month), and self-hosted licenses that start at a one-time €3,495. The client add-on is Apache 2.0; the server's source code is only included in the Enterprise license. If you don't use Dexie Cloud, you write sync on top of Dexie yourself.

SignalDB's [`SyncManager`](/sync/) is part of the open-source library and talks to **any backend**. You implement a `pull` function that fetches data and a `push` function that sends local changes; optionally, `registerRemoteChange` triggers a pull when the server reports changes. The `SyncManager` persists pending changes until they are pushed and replays local changes on the latest server data. There is no hosted service and no auth layer: you keep your own API, your own permission checks and your own database. Examples exist for [HTTP](https://signaldb.js.org/examples/replication-http/), [Supabase](/supabase/), [Firebase](/firebase/) and [AWS Amplify](/aws-amplify/).

**In practice:** Dexie Cloud is a complete product — sync, users, permissions, sharing — that you can adopt without writing server code. SignalDB is the better fit when the backend already exists and sync should go through it.

## Framework and Platform Support

| | SignalDB | Dexie.js |
|---|---|---|
| **React** | `@signaldb/react` hook with any signals library | `useLiveQuery()` from `dexie-react-hooks` |
| **Angular, Vue, Svelte** | Dedicated reactivity adapters | Via the `liveQuery()` observable (async pipe, `useObservable()`, Svelte store) |
| **Solid, Preact, MobX, others** | Dedicated reactivity adapters | Wherever an observable can be consumed |
| **Mobile** | React Native with [SQLite](/reference/sqlite/) | Capacitor (IndexedDB in the WebView) |
| **Desktop** | Electron, with the data layer in the main process | Electron (IndexedDB in the renderer) |
| **Node.js** | File system and SQLite adapters | Only with an IndexedDB shim |

## Code Side by Side

The same task in both libraries, using React: a persisted todo collection, a live list of a list's open todos sorted by creation time, an insert and an update.

**Dexie.js:**

```jsx
import Dexie from 'dexie'
import { useLiveQuery } from 'dexie-react-hooks'

const db = new Dexie('my-app')
db.version(1).stores({ todos: '++id, listId' })

function OpenTodos({ listId }) {
  const todos = useLiveQuery(
    () => db.todos
      .where('listId').equals(listId)
      .filter(todo => !todo.completed)
      .sortBy('createdAt'),
    [listId],
  )
  if (!todos) return null // still loading
  return todos.map(todo => <Todo key={todo.id} todo={todo} />)
}

const id = await db.todos.add({ listId, title: 'Buy milk', completed: false, createdAt: Date.now() })
await db.todos.update(id, { completed: true })
```

**SignalDB** (here with Maverick Signals; any signals library works):

```jsx
import { effect } from '@maverick-js/signals'
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import createIndexedDBAdapter from '@signaldb/indexeddb'
import maverickReactivityAdapter from '@signaldb/maverickjs'
import { createUseReactivityHook } from '@signaldb/react'

const dataAdapter = new DefaultDataAdapter({
  storage: createIndexedDBAdapter({
    databaseName: 'my-app',
    version: 1,
    schema: { todos: ['listId'] },
  }),
})

const Todos = new Collection('todos', dataAdapter, {
  reactivity: maverickReactivityAdapter,
  indices: ['listId'],
})

const useReactivity = createUseReactivityHook(effect)

function OpenTodos({ listId }) {
  const todos = useReactivity(
    () => Todos.find({ listId, completed: false }, { sort: { createdAt: 1 } }).fetch(),
    [listId],
  )
  return todos.map(todo => <Todo key={todo.id} todo={todo} />)
}

const id = await Todos.insert({ listId, title: 'Buy milk', completed: false, createdAt: Date.now() })
await Todos.updateOne({ id }, { $set: { completed: true } })
```

The difference is typical. Dexie's query follows the index: `listId` is looked up in IndexedDB, `completed` is filtered in JavaScript, and the sort happens after the read. SignalDB's query is a single selector against in-memory data, and the setup is longer because storage and reactivity are separate, pluggable pieces.

## Using Both Together

Running both on the same data is rarely a good idea. With SignalDB's default adapter, a write that goes to IndexedDB through Dexie never reaches the in-memory collection, so the two would disagree. Two setups do make sense:

- **Split by data.** Keep large, append-heavy data — message history, logs, an offline archive — in Dexie, and the working set that drives the UI in SignalDB collections. Each table has exactly one owner.
- **Dexie as storage.** If an app already uses Dexie, you can write a SignalDB storage adapter on top of a Dexie table with [`createStorageAdapter`](/reference/core/createstorageadapter/). SignalDB keeps owning queries, reactivity and sync; Dexie only stores. As long as nothing else writes to that table, this is consistent.

## When to Use Dexie.js

- Your data is **large** — hundreds of thousands of records or more — and should be read from IndexedDB on demand.
- You know your **access patterns** and want index-backed range queries and paging.
- You want **cross-tab live queries** without extra setup.
- You want **sync, authentication and sharing as a service** and are fine with Dexie Cloud's pricing.
- You want the **smallest possible layer over IndexedDB** and no further abstraction.

## When to Use SignalDB

- Your data per user **fits in memory** and you want synchronous, ad hoc queries on any field.
- Your framework is **signal-based** (Angular, Solid, Vue, Svelte, Preact) and queries should behave like any other signal.
- You have **an existing backend** and want sync through your own API, without a hosted service.
- You need storage **beyond IndexedDB**: OPFS, SQLite on React Native, the file system in Node.js or Electron.
- You want an **MIT-licensed** stack in which sync is part of the free library.

## Frequently Asked Questions

### Is SignalDB a Dexie.js alternative?

For web apps whose data fits in memory and that sync with their own backend, yes. If you mainly need efficient access to a large IndexedDB database, Dexie is the more direct tool, and SignalDB is not trying to replace it there.

### Does SignalDB use IndexedDB?

It can. The [IndexedDB adapter](/reference/indexeddb/) persists collections in IndexedDB, but SignalDB is not tied to it: the same collections can be stored in OPFS, localStorage, SQLite or the file system. See [localStorage vs IndexedDB vs OPFS](/browser-storage/) for how to choose.

### Is Dexie.js free?

Dexie.js and its React hooks are open source under the Apache 2.0 license. Dexie Cloud, the sync service, has a free tier with limits; production use beyond it is billed per user, and self-hosting requires a paid license.

### Which is faster, SignalDB or Dexie.js?

It depends on the workload. Once data is loaded, SignalDB queries it synchronously in memory, which is hard to beat for interactive filtering and sorting. Dexie avoids loading data at all and wins on large datasets and index-backed range queries. Benchmark with your own data and queries.

## Further Reading

- [JavaScript Database Comparison](/comparison/)
- [SignalDB vs RxDB](/signaldb-vs-rxdb/)
- [localStorage vs IndexedDB vs OPFS](/browser-storage/)
- [IndexedDB adapter reference](/reference/indexeddb/)
- [Sync with any backend](/sync/)
