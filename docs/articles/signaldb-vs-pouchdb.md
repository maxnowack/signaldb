---
title: 'SignalDB vs PouchDB: A PouchDB Alternative Compared'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/signaldb-vs-pouchdb/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/signaldb-vs-pouchdb/
- - meta
  - property: og:title
    content: 'SignalDB vs PouchDB: A PouchDB Alternative Compared'
- - meta
  - property: og:description
    content: SignalDB vs PouchDB compared, with code. Queries, reactivity, CouchDB sync, conflicts and storage, and when each one is the better fit for your app.
- - meta
  - name: description
    content: SignalDB vs PouchDB compared, with code. Queries, reactivity, CouchDB sync, conflicts and storage, and when each one is the better fit for your app.
- - meta
  - name: keywords
    content: signaldb vs pouchdb, pouchdb vs signaldb, pouchdb alternative, pouchdb alternatives, couchdb alternative, alternatives to couchdb, couchdb frontend, pouchdb react, pouchdb comparison, local-first database, offline-first database, javascript database
---
# SignalDB vs PouchDB

PouchDB and SignalDB are both local-first JavaScript databases: data lives on the client, reads and writes work offline, and changes are synced with a server. The difference is the server. **PouchDB is the browser counterpart of CouchDB** and replicates with any server that speaks the CouchDB replication protocol. **SignalDB is a reactive data layer that syncs with any backend** through two functions you write, and its queries plug into the signals of your framework.

::: info About this comparison
This page is written by the SignalDB maintainers. Information about PouchDB and CouchDB was checked against [pouchdb.com](https://pouchdb.com/), the [PouchDB repository](https://github.com/apache/pouchdb) and the [Apache CouchDB repository](https://github.com/apache/couchdb) in **December 2026**. If something is outdated, please [open an issue](https://github.com/maxnowack/signaldb/issues/new). For a comparison with more databases, see the [JavaScript database comparison](/comparison/).
:::

## Overview

| | SignalDB | PouchDB |
|---|---|---|
| **What it is** | Reactive, local-first data layer with a backend-agnostic sync engine | JavaScript implementation of the CouchDB API that runs in the browser and Node.js |
| **Data model** | Schema-less document collections with an `id` field; [ORM-style relations](/orm/) | Schema-less JSON documents with `_id` and `_rev`; the database is the unit of storage and sync |
| **Queries** | MongoDB-like selectors (powered by [mingo](https://github.com/kofrasa/mingo)), sort, projection, skip, limit | `allDocs()` by key, Mango queries through the separate `pouchdb-find` plugin, map/reduce views |
| **Reactivity** | Reactive queries that use the signals of your framework via adapters | None built in; you listen to the `changes()` feed and re-run queries |
| **Storage** | IndexedDB, OPFS, localStorage, file system, SQLite; custom adapters | IndexedDB in the browser (`idb`, and the newer `indexeddb` adapter), LevelDB in Node.js, in-memory |
| **Sync** | Built-in [sync engine](/sync/); you implement `pull` and `push` for your API | Built-in two-way replication with CouchDB-compatible servers |
| **Conflicts** | Local changes are replayed on the latest server data; last change wins | Revision trees; a deterministic winner, losing revisions kept as `_conflicts` for you to resolve |
| **Attachments** | Not built in | Binary attachments on documents |
| **Platforms** | Browser, web workers, Node.js, React Native (SQLite), Electron | Browser, Node.js; other environments through additional adapters |
| **Bundle size (min + gzip, Bundlephobia)** | `@signaldb/core` ~54 KB (most of it the mingo query engine), `@signaldb/sync` ~6 KB | `pouchdb-browser` ~39 KB, `pouchdb-find` ~17 KB |
| **TypeScript** | Written in TypeScript | Community types (`@types/pouchdb`) |
| **Release activity** | Regular releases (2.x in December 2026) | Latest release 9.0.0 (June 2024); the repository still receives commits |
| **License** | MIT | Apache 2.0; PouchDB is currently undergoing incubation at the Apache Software Foundation |

## Data Model and Queries

PouchDB adopts CouchDB's document model one to one. Every document has an `_id` and a `_rev` (revision), every update must pass the current `_rev`, and a deletion is a new revision marked `_deleted`. There are no collections: a PouchDB database is the unit of storage and replication, and apps typically either use one database per type or put a `type` field on each document.

For queries, PouchDB offers three tools. `allDocs()` reads documents by `_id` or a key range, which is fast and is why many PouchDB apps encode meaning into their IDs. Mango queries (`find()`) provide MongoDB-inspired selectors with operators like `$gt`, `$in`, `$regex` and `$elemMatch`, but they live in the separate `pouchdb-find` plugin, and sorting needs a matching index created with `createIndex()`. Since PouchDB 9.0, `find()` returns at most 25 documents unless you pass a `limit`. For aggregations there are map/reduce views.

SignalDB organizes documents into [collections](/reference/core/collection/). Each document has an `id`, and updates use MongoDB-style modifiers (`$set`, `$inc`, `$push`, …) without any revision bookkeeping. [Queries](/queries/) use MongoDB-like selectors with sort, projection, skip and limit, on any field and without defining an index first. Indices (the `indices` option of a [collection](/reference/core/collection/)) are an optimization you add when a collection grows, not a requirement for a query to work.

## Reactivity

PouchDB does not have live or reactive queries. What it has is the `changes()` feed: with `live: true` it emits an event for every write to the database, local or replicated. To keep a UI up to date, you subscribe to the feed, decide whether a change affects what is on screen, and re-run the query. Every app builds this glue itself, or picks a third-party library for it.

SignalDB is built around reactive queries. You run a normal `find()` inside an effect of your framework (`effect`, `createEffect`, `watchEffect`, `$effect`, `autorun`), and SignalDB registers the dependency through a small [reactivity adapter](/reactivity/). When a write changes the result, only the affected queries update. There is no subscription to manage, and results are plain arrays. See [JavaScript Signals Explained](/signals/) for the model behind it.

## Sync and Conflicts

This is where PouchDB is strongest. `db.sync(remoteUrl, { live: true, retry: true })` gives you continuous, resumable two-way replication with Apache CouchDB or any server that implements its replication protocol. Because both sides track revision histories, replication is incremental and survives long offline periods.

Conflicts follow CouchDB's model. An *immediate conflict* happens when you write with an outdated `_rev` and get a `409` error; the PouchDB guide recommends retrying such writes. An *eventual conflict* happens when two devices edit the same document offline: both revisions are kept in the document's revision tree, a deterministic algorithm picks the same winner on every replica, and the losing revisions show up in `_conflicts` so your app can merge them. That is powerful for data where no edit may be lost, but it means conflict resolution is your job, and revision trees cost storage until you compact them.

SignalDB has one generic [sync engine](/sync/). You write a `pull` function (fetch data from your backend) and a `push` function (send local changes), and optionally `registerRemoteChange` to react to live updates. The `SyncManager` records every local change, keeps a persisted queue of unsent changes, pushes them when the app is online, and pulls the latest data afterwards. Conflicts are resolved by replaying local changes on top of the latest server data, so the last change wins. There is no revision tree on the client, and your server stays the authority: its validation and permission logic decide what is accepted.

The practical consequence: **PouchDB needs a CouchDB-compatible server; SignalDB needs a server you can reach with `fetch`.** If your backend is REST, GraphQL, WebSockets or a BaaS like [Supabase](/supabase/) or [Firebase](/firebase/), SignalDB fits without a second database. If your backend is CouchDB, PouchDB gives you replication without writing any sync code.

## Storage

PouchDB is, in its own words, an abstraction layer over other databases. In the browser it stores data in IndexedDB; the long-standing `idb` adapter is the default, and PouchDB 9.0 greatly improved the stability and performance of the newer `indexeddb` adapter. In Node.js it uses LevelDB, and an in-memory adapter exists for tests. Queries read from storage, so a PouchDB database can be larger than what you would want to hold in memory.

With its default [data adapter](/data-adapters/), SignalDB loads each collection into memory and persists writes through a [storage adapter](/data-persistence/): IndexedDB, OPFS, localStorage, the file system or SQLite (for React Native and Node.js). Queries run synchronously on the in-memory data, which makes them very fast and allows ad-hoc filters on any field. The trade-off is that a collection must fit into memory, which is the case for typical per-user datasets of thousands to tens of thousands of documents. For more, the `AsyncDataAdapter` answers queries from storage, and the `WorkerDataAdapter` moves the data layer into a web worker.

## Framework Integration

PouchDB is framework-agnostic in the sense that it knows nothing about frameworks: it returns promises and emits events, and there are no official bindings for React, Vue, Angular, Solid or Svelte. Connecting it to a component tree means wiring the changes feed into your state management.

SignalDB ships reactivity adapters for Angular, Solid, Vue, Svelte, Preact, MobX, Meteor and several other signal libraries, plus [`@signaldb/react`](/reference/react/) for React. There are guides for [React](/guides/react/), [Angular](/guides/angular/), [Vue](/guides/vue/), [Solid](/guides/solid-js/), [Svelte](/guides/svelte/), [React Native](/guides/react-native/) and [Electron](/guides/electron/).

## Code Side by Side

The same task in both databases: a persisted todo list, a list of open todos that updates on every change, and an insert.

**PouchDB** (with `pouchdb-find` for the query):

```js
import PouchDB from 'pouchdb-browser'
import PouchDBFind from 'pouchdb-find'

PouchDB.plugin(PouchDBFind)

const db = new PouchDB('todos')
await db.createIndex({ index: { fields: ['completed'] } })

async function renderOpenTodos() {
  const { docs } = await db.find({ selector: { completed: false }, limit: 1000 })
  render(docs)
}

db.changes({ since: 'now', live: true }).on('change', renderOpenTodos)
await renderOpenTodos()

await db.put({ _id: crypto.randomUUID(), title: 'Buy milk', completed: false })
```

**SignalDB** (here with Preact Signals; other frameworks use their own adapter):

```js
import { effect } from '@preact/signals-core'
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import preactReactivityAdapter from '@signaldb/preact'
import createIndexedDBAdapter from '@signaldb/indexeddb'

const dataAdapter = new DefaultDataAdapter({
  storage: createIndexedDBAdapter({
    databaseName: 'my-app',
    version: 1,
    schema: { todos: ['completed'] },
  }),
})

const todos = new Collection('todos', dataAdapter, {
  reactivity: preactReactivityAdapter,
})

effect(() => {
  const cursor = todos.find({ completed: false })
  render(cursor.fetch())
  return () => cursor.cleanup()
})

await todos.insert({ title: 'Buy milk', completed: false })
```

In PouchDB, the UI code decides when to query again; in SignalDB, the effect re-runs on its own when the result of the query changes.

## Syncing SignalDB with CouchDB

SignalDB has no CouchDB replication plugin, and it does not implement the CouchDB replication protocol. Because `pull` and `push` are plain functions, you can still talk to CouchDB's HTTP API directly. The following sketch keeps a collection in sync with one CouchDB database. It maps CouchDB's `_id` to SignalDB's `id` and keeps `_rev` as a normal field, so updates and deletions can send the revision CouchDB expects:

```js
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import createIndexedDBAdapter from '@signaldb/indexeddb'
import { SyncManager } from '@signaldb/sync'

const dataAdapter = new DefaultDataAdapter({
  storage: createIndexedDBAdapter({
    databaseName: 'my-app',
    version: 1,
    schema: {
      'todos': [],
      'couch-changes': ['collectionName'],
      'couch-snapshots': ['collectionName'],
      'couch-sync-operations': ['collectionName', 'status'],
    },
  }),
})

const toItem = ({ _id, ...doc }) => ({ id: _id, ...doc })
const toDoc = ({ id, ...item }) => ({ _id: id, ...item })

const syncManager = new SyncManager({
  id: 'couch',
  dataAdapter,
  pull: async ({ url }) => {
    const response = await fetch(`${url}/_all_docs?include_docs=true`, {
      credentials: 'include',
    })
    if (!response.ok) throw new Error(`Pull failed with status ${response.status}`)
    const { rows } = await response.json()
    return {
      items: rows
        .filter(row => !row.id.startsWith('_design/'))
        .map(row => toItem(row.doc)),
    }
  },
  push: async ({ url }, { changes }) => {
    const docs = [
      ...changes.added.map(toDoc),
      ...changes.modified.map(toDoc),
      ...changes.removed.map(({ id, _rev }) => ({ _id: id, _rev, _deleted: true })),
    ]
    const response = await fetch(`${url}/_bulk_docs`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docs }),
    })
    if (!response.ok) throw new Error(`Push failed with status ${response.status}`)
    const results = await response.json()
    // An outdated _rev: keep the changes and retry them on the next sync,
    // where they are replayed on the latest revision.
    if (results.some(result => result.error === 'conflict')) {
      throw new Error('CouchDB rejected an outdated revision')
    }
  },
})

const todos = new Collection('todos', dataAdapter)
syncManager.addCollection(todos, { name: 'todos', url: 'https://couch.example.com/todos' })
await syncManager.syncAll()
```

Every option above is part of the [`SyncManager` API](/reference/sync/): the extra `url` passed to `addCollection` is handed to `pull` and `push` as part of the collection options, and a `push` that throws keeps its changes for the next sync. After a successful push, the sync manager pulls again, so local documents pick up their new `_rev`.

Be aware of what this approach is and is not. It is a normal HTTP client of CouchDB, not a replica: there is no revision tree on the client, CouchDB's eventual conflicts are not surfaced, attachments are not handled, and `_all_docs` downloads the whole database on every sync. For live updates and smaller transfers, you can follow CouchDB's `_changes` feed in `registerRemoteChange` and call its `onChange` callback when something arrives. The browser also needs CORS enabled on your CouchDB server. If you rely on true multi-master replication, stay with PouchDB.

## Migrating from PouchDB to SignalDB

A migration usually happens because the backend changes (away from CouchDB) or because the app needs reactive queries. A practical path:

1. **Map databases to collections.** Create a SignalDB [collection](/reference/core/collection/) for each PouchDB database, or one per `type` if you stored several kinds of documents in one database. Choose a [storage adapter](/data-persistence/) for its [data adapter](/data-adapters/).
2. **Copy existing local data once.** Read everything with `db.allDocs({ include_docs: true })`, skip `_design/` documents, strip `_rev` (unless you keep syncing with CouchDB), rename `_id` to `id`, and write the result with `collection.insertMany()`. Then remove the PouchDB database with `db.destroy()`. Attachments need a separate home, for example your server's file storage.
3. **Translate queries.** A Mango selector usually works as a SignalDB selector unchanged; `sort`, `skip`, `limit` and `fields` move to the options object of `find()`. Drop `createIndex()` calls, or declare indices on the collection where they help. `allDocs()` key-range lookups become selectors on `id` or another field.
4. **Replace the changes feed.** Remove `changes()` listeners that re-run queries, and run the queries inside your framework's effects instead, or use `useReactivity` in React.
5. **Replace `put()` and `remove()`.** Writes become `insert()`, `updateOne()` with modifiers and `removeOne()`, without `_rev` handling or `409` retries.
6. **Replace replication.** Implement `pull` and `push` for your new backend in a [`SyncManager`](/sync/), or adapt the CouchDB sketch above if CouchDB stays for now.

## When to Use Which

**Choose PouchDB if:**

- Your backend is **CouchDB** (or another CouchDB-compatible server), or you want one.
- You need **multi-master replication** where every device keeps a full replica and syncs incrementally, even after long offline periods.
- **No edit may be lost silently**, and you are willing to resolve conflicting revisions in your app.
- You store **binary attachments** with your documents.
- Your local dataset is **too large to keep in memory**.

**Choose SignalDB if:**

- You have **an existing backend** (REST, GraphQL, WebSockets, Supabase, Firebase, Appwrite) and do not want to run CouchDB next to it.
- You want **reactive queries** that integrate with Angular, Solid, Vue, Svelte, Preact or React, instead of wiring a changes feed into your UI.
- Your data per user **fits in memory** and you want fast, ad-hoc MongoDB-style queries without creating indexes first.
- You want **simple conflict handling** where the latest change wins and the server has the last word.
- You want a **TypeScript-first, MIT-licensed** library with regular releases.

## Frequently Asked Questions

### What is a good PouchDB alternative?

It depends on why you are moving. If you want to keep CouchDB as your backend, [RxDB](/signaldb-vs-rxdb/) has a CouchDB replication plugin and adds reactive queries and schemas. If you want to drop CouchDB and sync with your own API or a BaaS, SignalDB gives you a local-first database with reactive queries and a sync engine that works with any backend. The [JavaScript database comparison](/comparison/) covers more options.

### Is there a CouchDB alternative for the frontend?

CouchDB is a server, and PouchDB is its counterpart in the browser. If what you need is an offline-capable database on the client, you do not need CouchDB: SignalDB keeps data locally, persists it in IndexedDB or OPFS, and syncs it with whatever backend you already run. See [offline-first apps](/offline-first/) and the [sync engine](/sync/) for how this works.

### Is PouchDB still maintained?

As of December 2026, the most recent PouchDB release is 9.0.0 from June 2024. The repository is not archived and still receives commits and fixes, and PouchDB is undergoing incubation at the Apache Software Foundation. CouchDB itself is an actively developed Apache project.

### Can SignalDB sync with CouchDB?

Yes, through CouchDB's HTTP API with a custom `pull` and `push`, as shown in the sketch above. SignalDB does not implement the CouchDB replication protocol, so it does not keep revision trees or surface CouchDB's eventual conflicts. If you need full replication semantics, PouchDB is the better fit.
