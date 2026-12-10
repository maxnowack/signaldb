---
title: 'What Is a Sync Engine? How Data Sync Works in Apps'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/sync-engine/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/sync-engine/
- - meta
  - property: og:title
    content: 'What Is a Sync Engine? How Data Sync Works in Apps'
- - meta
  - property: og:description
    content: What a sync engine is, how it works (local store, outbox, push and pull, conflict resolution), the main architectures, the 2026 landscape and how to choose one.
- - meta
  - name: description
    content: What a sync engine is, how it works (local store, outbox, push and pull, conflict resolution), the main architectures, the 2026 landscape and how to choose one.
- - meta
  - name: keywords
    content: sync engine, what is a sync engine, sync engines, data sync engine, local-first sync engine, offline sync, client-server sync, conflict resolution, CRDT, last write wins, server reconciliation, partial sync, Replicache, Zero, ElectricSQL, PowerSync, LiveStore, Automerge, Yjs, TanStack DB, SignalDB
---
# What Is a Sync Engine?

**A sync engine is the part of an application that keeps a local copy of data on the client consistent with a server or other devices. The app reads and writes the local copy instantly, and the sync engine pushes local changes, pulls remote changes and resolves conflicts in the background.**

Instead of calling an API for every screen and every button click, the UI talks to a local data store. Network requests still happen, but they are no longer in the path between the user and the result of their action. That shift is what makes [local-first](/local-first/) and [offline-first](/offline-first/) apps possible, and it is why "sync engine" has become one of the most discussed building blocks in frontend architecture.

::: info Sync engine in one sentence
A sync engine replaces request/response data fetching with a replicated local store: the client works on local data, and the engine continuously reconciles that data with the server (or with peers) by exchanging changes.
:::

## Why Apps Use a Sync Engine

A classic web app fetches data on demand: open a page, call an endpoint, show a spinner, render the response. A write is another request, and the UI either waits for it or fakes the result with hand-written [optimistic updates](/optimistic-ui/). That works, but every interaction costs at least one network round trip, and every screen has to manage its own loading, error and cache state.

A sync engine changes the default in three ways:

- **Latency.** Reads come from local memory or on-device storage, and writes are applied locally first. Interactions take one render instead of one round trip, so the app feels instant even on slow networks.
- **Offline support.** Because the local store is the working copy, the app keeps working without a connection. Writes are queued and sent once the network is back.
- **Collaboration and live data.** The engine also delivers other people's changes. When a teammate edits a record, it shows up in your local store and every view that depends on it updates, without a manual refresh.

There is a fourth, less obvious benefit: **simpler application code**. Loading states, cache invalidation, retry logic and optimistic rollbacks move out of individual components and into one layer that handles them consistently.

## How a Sync Engine Works

Almost every sync engine, whatever the vendor, is assembled from the same building blocks.

```mermaid
sequenceDiagram
    participant UI
    participant Store as Local store
    participant Outbox as Outbox (pending changes)
    participant Server
    UI->>Store: write (applied immediately)
    Store->>Outbox: record change
    UI->>Store: query (reactive)
    Outbox->>Server: push pending changes
    Server-->>Server: validate, apply, resolve conflicts
    Server->>Store: pull / stream authoritative changes
    Store->>Outbox: drop confirmed changes
    Store-->>UI: affected queries update
```

### Local store

The local store holds the data the client works with: an in-memory database, IndexedDB or OPFS in the browser, SQLite on mobile and desktop. It answers queries without the network and is usually **reactive**, so the UI re-renders when data changes, whether the change came from a local write or from sync. See [browser storage options](/browser-storage/) for the trade-offs on the web.

### Change log and outbox

Every local write is recorded as a change (an insert, an update or a delete, sometimes as a named mutation like `completeTodo(id)`). The queue of changes that the server has not confirmed yet is often called the **outbox** or pending-changes queue. It has to be persisted, otherwise a reload or a crash loses work the user believes is saved.

### Push and pull

The engine moves changes in two directions:

- **Push** sends pending local changes to the server.
- **Pull** fetches changes from the server, either everything that changed since a checkpoint (a cursor, a version or a timestamp) or a fresh snapshot.

Pulls are triggered by polling, by a "something changed" notification over WebSockets or server-sent events, or by a server that streams changes continuously. Real-world engines also batch and debounce pushes so that typing in a text field does not produce one request per keystroke.

### Server authority

In most production systems the server is the **source of truth**. It validates each pushed change, enforces business rules and permissions, assigns the final order of changes, and may reject or rewrite a change. The client's local state is therefore a *prediction*: confirmed server state plus pending local changes on top. When the server's answer differs from the prediction, the client corrects itself.

### Conflict resolution

Conflicts happen when two clients change the same data before seeing each other's changes. There are three widespread strategies:

| Strategy | How it works | Strengths | Weaknesses |
|---|---|---|---|
| **Last write wins (LWW)** | The change with the later timestamp or the later arrival at the server overwrites the other, usually per document or per field | Simple, predictable, easy to implement on any backend | Concurrent edits to the same field are silently lost |
| **CRDTs** | Conflict-free replicated data types merge concurrent changes mathematically, so every replica converges to the same state without a coordinator | Works peer-to-peer and fully offline; ideal for collaborative text | Harder to validate on a server, metadata overhead, merges are "correct" but not always what users intended |
| **Server reconciliation (rebase)** | The client pulls the latest server state and re-applies (replays) its pending changes on top of it, like a git rebase; the server decides what is accepted | Keeps business rules on the server, handles rejected changes cleanly | Needs a server; intent-preserving mutations take more design work |

Many engines combine these: field-level LWW for simple records, server reconciliation for business logic, and a CRDT only for rich text.

### Partial sync: shapes and queries

Real databases do not fit on a phone, and users should not receive data they are not allowed to see. Sync engines therefore sync a **subset** of the data. Different tools describe that subset differently: as *shapes* (a table plus a filter), as *sync rules* or *buckets* defined on the server, or as the *queries* the client is currently running. Choosing the subset is one of the most important design decisions, because it determines initial load time, storage use and what is available offline.

### Authentication and permissions

When clients write to a local store and push changes in bulk, the server can no longer rely on "the client only calls allowed endpoints". Every pushed change and every synced subset has to be checked against the current user's permissions. In practice this means authenticated push and pull requests, permission rules on the server, and a plan for what happens when a user loses access to data that is already on their device.

## Sync Engine Architectures

### Server-authoritative sync

Clients hold a replica of a subset of server data, queue changes, and let the server decide. Conflicts are resolved by LWW or by server reconciliation. This is the dominant model for business applications because it fits existing backends, keeps validation and permissions in one place, and works with ordinary databases. Its limit is that collaboration always goes through a server.

Within this family there are two flavors:

- **Database replication**: the engine reads changes directly from a specific server database (for example the Postgres write-ahead log) and replicates them to clients.
- **API-based sync**: the engine talks to your own API (REST, GraphQL, RPC) through pull and push endpoints, so it does not care which database is behind it.

### Peer-to-peer and CRDT-based sync

Every replica is equal. Changes are encoded as CRDT operations and can be exchanged between any two peers, directly or through a relay server that only stores and forwards. This model gives the strongest offline and ownership guarantees and powers most collaborative editors, but it makes centralized validation, permissions and schema migrations harder, and the document model is less natural for relational data.

### Event-sourced sync

A third, newer pattern syncs an append-only log of *events* rather than rows. Clients materialize their local state from the event log, and the sync engine orders events, similar to git. It offers a clear audit trail and flexible read models, at the cost of thinking in events instead of tables.

## The Sync Engine Landscape in 2026

The ecosystem moved quickly over the past two years, including several acquisitions. Status as of December 2026, based on each project's own announcements:

- **[Replicache](https://replicache.dev/)** (Rocicorp): the client-side sync library that popularized server reconciliation; now open source, free, and in maintenance mode, with users pointed to Zero.
- **[Zero](https://zero.rocicorp.dev/)** (Rocicorp): a query-driven sync engine for Postgres; stable since 1.0 in 2026, open source and self-hostable.
- **[Electric](https://electric.ax/)** (ElectricSQL): an open-source, HTTP-based sync engine that streams Postgres data as "shapes"; the team joined Databricks in 2026, the code stays open source and the hosted Electric Cloud is winding down.
- **[PowerSync](https://www.powersync.com/)**: an open-source sync engine that keeps a client-side SQLite database in sync with Postgres, MySQL, MongoDB and SQL Server backends.
- **[LiveStore](https://livestore.dev/)**: a local-first data layer built on reactive SQLite and event-sourced, git-like sync; in beta.
- **[Triplit](https://www.triplit.dev/)**: a full-stack, open-source sync database; its founder joined Supabase in 2025.
- **[InstantDB](https://www.instantdb.com/)**: a real-time backend with sync, auth and permissions; the team joined OpenAI in 2026, the hosted service shuts down on August 31, 2027, and the open-source code remains available for self-hosting.
- **[Convex](https://www.convex.dev/)**: a reactive backend that combines database, server functions and live query sync in TypeScript; open source and self-hostable, but online-first rather than offline-first.
- **[Automerge](https://automerge.org/)** and **[Yjs](https://yjs.dev/)**: CRDT libraries for collaborative and peer-to-peer apps; they provide merge semantics and sync protocols, not a full database.
- **[TanStack DB](https://tanstack.com/db)**: a client-side layer of typed collections, live queries and optimistic writes that sits on top of TanStack Query or a sync engine such as Electric or PowerSync; it is a client, not a sync engine by itself.
- **[SignalDB](/sync/)**: a reactive client-side database with a built-in, backend-agnostic sync engine that talks to your own API (see [below](#how-signaldb-s-sync-engine-works)).

For a feature-by-feature view of client-side databases, see the [JavaScript database comparison](/comparison/).

## How to Choose a Sync Engine

Start from your backend and your data, not from the tool:

1. **Where does the data live today?** If you are committed to Postgres and want sync straight from the database, a replication engine (Zero, Electric, PowerSync) fits. If you have an existing REST or GraphQL API, or several data sources, an API-based engine avoids coupling the client to one database.
2. **Who resolves conflicts?** Business rules, validation and permissions on a server point to server-authoritative sync. Real-time co-editing of documents, peer-to-peer or no server at all points to CRDTs.
3. **How much data does a client need?** Check how the engine defines partial sync (shapes, sync rules, queries) and whether that matches how your users access data.
4. **How serious is offline?** "Survives a flaky connection" and "works for days in the field" are different requirements. Check that pending changes are persisted, survive reloads and are pushed in order.
5. **Hosted or self-hosted?** Several hosted services changed hands or shut down in 2025 and 2026. Prefer tools whose open-source version you could run yourself, and make sure your data model is not locked to one vendor.
6. **What does the client need to do?** Reactive queries, framework integration, bundle size, React Native support and multi-tab behavior differ widely between engines.

There is no single best sync engine. A team with a Postgres backend and a relational data model has different needs from a team building a collaborative whiteboard.

## How SignalDB's Sync Engine Works

[SignalDB](/getting-started/) is a reactive, client-side database for JavaScript with a built-in sync engine, the [`SyncManager`](/reference/sync/). It follows the **server-authoritative, API-based** model:

- **Local store:** collections are queried and written locally and update the UI reactively through your framework's signals.
- **Outbox:** the `SyncManager` records every insert, update and remove as a change and persists the queue in the data adapter you pass, so pending changes survive a reload.
- **Push and pull:** you implement two functions. `pull` returns the current items (or a changeset of added, modified and removed items) and receives the timestamps of the last finished sync for incremental pulls. `push` receives the pending changes as added, modified and removed items, plus the modified fields per item if you prefer PATCH requests. Pushes are debounced (100 ms by default).
- **Conflict resolution:** on every sync, SignalDB pulls the latest server data, **replays the pending local changes on top of it**, pushes the result and pulls again. Conflicts are resolved by "last change operation wins", and the server stays the source of truth.
- **Live updates:** `registerRemoteChange` lets a WebSocket or server-sent events connection trigger a pull, or deliver the changes directly.
- **Partial sync and auth:** the options you pass to `addCollection` are handed to `pull` and `push`, so each collection can map to its own endpoint, filter or tenant, and authentication is whatever your API already uses.

Because SignalDB never talks to a database directly, it works with any backend: a plain REST API, GraphQL, Supabase, Firebase, Appwrite or your own server.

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
      // stores of the SyncManager's change queue
      'app-changes': ['collectionName'],
      'app-snapshots': ['collectionName'],
      'app-sync-operations': ['collectionName', 'status'],
    },
  }),
})

const todos = new Collection('todos', dataAdapter)

const syncManager = new SyncManager({
  id: 'app',
  dataAdapter, // persist the outbox next to the data
  pull: async ({ apiPath }) => {
    const items = await fetch(apiPath).then(res => res.json())
    return { items }
  },
  push: async ({ apiPath }, { changes }) => {
    const response = await fetch(apiPath, {
      method: 'POST',
      body: JSON.stringify(changes),
    })
    // rejected by the server: drop the change, the next pull restores server state
    if (response.status >= 400 && response.status <= 499) return
    if (!response.ok) throw new Error(`Push failed: ${response.status}`)
  },
  registerRemoteChange: ({ name }, onChange) => {
    const events = new EventSource(`/api/events?collection=${name}`)
    events.addEventListener('message', () => onChange())
    return () => events.close()
  },
  onError: ({ name }, error) => console.error(`Sync of ${name} failed`, error),
})

syncManager.addCollection(todos, { name: 'todos', apiPath: '/api/todos' })

// local write: visible immediately, pushed in the background
await todos.insert({ title: 'Read about sync engines', completed: false })
```

The [sync documentation](/sync/) walks through the full flow, including error handling and running sync in [one tab only](/sync/multiple-tabs/) when your app is open in several tabs. There are complete examples for a [plain HTTP API](https://signaldb.js.org/examples/replication-http/), [Supabase](https://signaldb.js.org/examples/supabase/), [Firebase](https://signaldb.js.org/examples/firebase/) and [Appwrite](https://signaldb.js.org/examples/appwrite/).

SignalDB is a good fit when you want local-first behavior on top of a backend you already have. If you need peer-to-peer collaboration on rich text, pair it with or choose a CRDT library; if you want the sync engine to read directly from Postgres, a replication engine may be the better match.

## Frequently Asked Questions

### What is the difference between a sync engine and a database?

A database stores and queries data. A sync engine keeps two or more copies of data consistent with each other. Many products bundle both, a client-side database with a built-in sync engine, but the jobs are different: you can sync a plain in-memory store, and you can run a local database without any sync.

### Do I need CRDTs for a sync engine?

No. CRDTs are one conflict-resolution strategy, best suited to collaborative editing and peer-to-peer setups. Most business applications use a server-authoritative engine with last-write-wins or server reconciliation, which keeps validation and permissions on the server.

### Is a sync engine the same as real-time updates?

Not quite. [Real-time updates](/real-time/) push server changes to connected clients. A sync engine also covers the other direction: it applies writes locally first, queues them while offline, pushes them later and resolves conflicts. Real-time delivery is often one part of a sync engine.

### Can I add a sync engine to an existing app with a REST API?

Yes, if the engine is API-based. Engines that replicate from a specific database expect that database behind them. An API-based engine such as SignalDB's `SyncManager` only needs a way to fetch data (`pull`) and to send changes (`push`), which most existing REST or GraphQL APIs can provide with small additions.

## Conclusion

A sync engine moves the network out of the interaction path: the app works on local data, and the engine exchanges changes with the server or with peers in the background. Its building blocks, a local store, a persisted outbox, push and pull, server authority, conflict resolution and partial sync, are the same across tools; what differs is where the data lives, who resolves conflicts and how much of the stack a tool wants to own. Pick the architecture that matches your backend and your collaboration model first, then the tool. To try the server-authoritative, backend-agnostic approach, start with [SignalDB's sync engine](/sync/).
