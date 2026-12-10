---
title: 'AWS Amplify Offline Sync with SignalDB (Gen 2 and Gen 3)'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/aws-amplify/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/aws-amplify/
- - meta
  - property: og:title
    content: 'AWS Amplify Offline Sync with SignalDB (Gen 2 and Gen 3)'
- - meta
  - property: og:description
    content: 'Use SignalDB as an offline-first, reactive store for AWS Amplify: sync Amplify Data (Gen 2, AppSync) or the Gen 3 Data API, and what replaces DataStore.'
- - meta
  - name: description
    content: 'Use SignalDB as an offline-first, reactive store for AWS Amplify: sync Amplify Data (Gen 2, AppSync) or the Gen 3 Data API, and what replaces DataStore.'
- - meta
  - name: keywords
    content: AWS Amplify, Amplify offline, Amplify DataStore alternative, Amplify DataStore deprecated, Amplify Data, Amplify Gen 2, Amplify Gen 3, AppSync subscriptions, offline-first, local-first, sync engine, SignalDB
---
# AWS Amplify Offline Sync with SignalDB

**SignalDB adds an offline-first, reactive local database to an AWS Amplify app: your UI reads and writes local collections, and SignalDB's [sync engine](/sync/) pushes the changes to Amplify and pulls remote changes in the background.** It works with Amplify Data in Gen 2 (AppSync GraphQL with real-time subscriptions) and with the Data API of the new Amplify Gen 3 (Postgres with a PostgREST-compatible API).

::: info Short answer
Amplify DataStore, Amplify's original offline store, belongs to Amplify Gen 1, which is in maintenance mode and reaches end of life on May 1, 2027. Its migration guide points to Apollo Client or the Amplify API category instead. Neither Amplify Data (Gen 2) nor the Gen 3 Data API keeps a local copy of your data or queues writes made offline. If your app needs to work offline, put a local database such as SignalDB in front of it, as shown below.
:::

::: info Checked against the official AWS docs (December 2026)
The Amplify facts on this page were checked against the [Amplify documentation](https://docs.amplify.aws/), the [Amplify (Gen 3) user guide](https://docs.aws.amazon.com/amplify/latest/userguide/welcome.html) and the [announcement of November 30, 2026](https://aws.amazon.com/about-aws/whats-new/2026/11/reintroducing-aws-amplify-for-web-apps/). Amplify is changing quickly; check the current docs before you rely on a detail.
:::

## Which Amplify Are You Using?

Amplify's data layer looks different in each generation, and that decides how you sync:

| | Data layer | Real-time | Offline |
|---|---|---|---|
| **Gen 1** (maintenance mode, end of life May 1, 2027) | AppSync and DynamoDB, with DataStore on the client | Yes | DataStore, now a migration target rather than an option for new apps |
| **Gen 2** | Amplify Data: AppSync GraphQL and DynamoDB, accessed through `generateClient()` from `aws-amplify/data` | Yes: `onCreate`, `onUpdate`, `onDelete` and `observeQuery` subscriptions | Not built in |
| **Gen 3** (generally available since November 30, 2026) | Managed PostgreSQL, Better Auth and a PostgREST-compatible Data API, accessed through `@aws-amplifygen3/backend-client-js` | No: the Data API has no subscriptions; the docs recommend polling | Not built in |

AWS states that existing Amplify apps and backends keep running and deploying without code changes. A Gen 2 app is not forced onto Gen 3, so both are covered below.

## What SignalDB Adds

Amplify gives you the backend: auth, a database and an API. SignalDB is the client half that makes the app work without the network:

- **Local persistence**: collections are stored in IndexedDB or OPFS through a [storage adapter](/data-persistence/) and loaded on start, so the app shows data before any request is made (see [localStorage vs IndexedDB vs OPFS](/browser-storage/)).
- **Offline writes**: every insert, update and removal is applied locally and recorded in a persisted change queue, which survives reloads until it is pushed.
- **Optimistic UI**: writes appear immediately; there is no spinner waiting for AppSync or the Data API ([optimistic UI](/optimistic-ui/)).
- **Reactive queries**: MongoDB-style queries update your components through the signals of your framework (React, Angular, Vue, Solid, Svelte and others).
- **Conflict handling**: during a sync, local changes are replayed on top of the latest server data, and only the resulting differences are pushed (see [Sync Flow & Conflict Resolution](/sync/#sync-flow-conflict-resolution)).

## Set Up the Local Database

The local side is the same for every Amplify generation. Collections and the `SyncManager` share one data adapter, so the change queue is persisted next to your data:

```js
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import createIndexedDBAdapter from '@signaldb/indexeddb'

export const dataAdapter = new DefaultDataAdapter({
  storage: createIndexedDBAdapter({
    databaseName: 'my-amplify-app',
    version: 1,
    schema: {
      'todos': ['completed'],
      // stores of the SyncManager with the id 'amplify'
      'amplify-changes': ['collectionName'],
      'amplify-snapshots': ['collectionName'],
      'amplify-sync-operations': ['collectionName', 'status'],
    },
  }),
})

export const Todos = new Collection('todos', dataAdapter)
```

To make queries reactive, pass the reactivity adapter of your framework as `reactivity` to the collection (see the [framework guides](/guides/react/)).

## Sync with Amplify Data (Gen 2)

Assume a Gen 2 backend with a `Todo` model in `amplify/data/resource.ts`:

```ts
import { a, defineData, type ClientSchema } from '@aws-amplify/backend'

const schema = a.schema({
  Todo: a.model({
    title: a.string().required(),
    completed: a.boolean().required(),
  }).authorization(allow => [allow.owner()]),
})

export type Schema = ClientSchema<typeof schema>
export const data = defineData({
  schema,
  authorizationModes: { defaultAuthorizationMode: 'userPool' },
})
```

On the client, the `SyncManager` gets the Amplify model and its fields through the options of `addCollection`, so one `pull`, `push` and `registerRemoteChange` serve every model:

```js
import { Amplify } from 'aws-amplify'
import { generateClient } from 'aws-amplify/data'
import { SyncManager } from '@signaldb/sync'
import outputs from '../amplify_outputs.json'
import { dataAdapter, Todos } from './collections'

Amplify.configure(outputs)
const client = generateClient()

function check({ errors }) {
  if (errors?.length) throw new Error(errors.map(error => error.message).join('\n'))
}

const syncManager = new SyncManager({
  id: 'amplify',
  dataAdapter,
  async pull({ model, fields }) {
    const items = []
    let nextToken = null
    do {
      const response = await model.list({ selectionSet: fields, nextToken })
      check(response)
      items.push(...response.data)
      nextToken = response.nextToken
    } while (nextToken)
    return { items }
  },
  async push({ model, fields }, { changes }) {
    const pick = item => Object.fromEntries(fields.map(field => [field, item[field]]))
    await Promise.all([
      ...changes.added.map(item => model.create(pick(item)).then(check)),
      ...changes.modified.map(item => model.update(pick(item)).then(check)),
      ...changes.removed.map(({ id }) => model.delete({ id }).then(check)),
    ])
  },
  registerRemoteChange({ model }, onChange) {
    const subscriptions = [model.onCreate(), model.onUpdate(), model.onDelete()]
      .map(observable => observable.subscribe({ next: () => void onChange() }))
    return () => subscriptions.forEach(subscription => subscription.unsubscribe())
  },
  onError(collectionOptions, error) {
    console.error(`Sync of ${collectionOptions.name} failed`, error)
  },
})

syncManager.addCollection(Todos, {
  name: 'todos',
  model: client.models.Todo,
  fields: ['id', 'title', 'completed'],
})

await syncManager.syncAll()
```

How it fits together:

- **`pull`** reads every record page by page (`list` returns 100 items per page by default, with a `nextToken` for the next one). The `selectionSet` keeps the local items to the model's own fields, without `createdAt`, `updatedAt` or related records.
- **`push`** sends the changes as `create`, `update` and `delete` mutations. SignalDB generates the `id` of a new item locally, and the item is created with that `id`, so the local and the remote record stay the same item.
- **`registerRemoteChange`** listens to the AppSync subscriptions of the model and triggers a sync for that collection when another client changes something. Calling `onChange()` without data makes the `SyncManager` pull. You can pass the received records as `{ changes }` instead, but only complete items (see [Implementing the `pull` method](/sync/#implementing-the-pull-method)).
- **Errors**: Amplify Data reports GraphQL errors in `errors` instead of throwing, so `check` turns them into exceptions. A failed `push` keeps its changes and retries them on the next sync, which is what you want while offline. For errors that will never succeed, such as a rejected authorization, handle them in `push` and return instead of throwing, or the same changes are retried forever (see [Implementing the `push` method](/sync/#implementing-the-push-method)).

## Sync with the Amplify Gen 3 Data API

Gen 3 replaces AppSync and DynamoDB with PostgreSQL. Tables are created in SQL migrations, access is controlled by row-level security, and the client reads and writes rows through the PostgREST-compatible Data API. For SignalDB, the table needs a text `id` primary key, so the client can choose the `id` of a new row:

```js
import { createClient } from '@aws-amplifygen3/backend-client-js'
import { SyncManager } from '@signaldb/sync'
import { dataAdapter, Todos } from './collections'

// backend URL and publishable key of your deployment
const backend = createClient(backendUrl, publishableKey)

function check({ error }) {
  if (error) throw new Error(error.message)
}

const pageSize = 1000 // the Data API returns at most 1,000 rows per read

const syncManager = new SyncManager({
  id: 'amplify',
  dataAdapter,
  async pull({ table, columns }) {
    const items = []
    for (let from = 0; ; from += pageSize) {
      const response = await backend.from(table).select(columns)
        .order('id')
        .range(from, from + pageSize - 1)
      check(response)
      items.push(...response.data)
      if (response.data.length < pageSize) break
    }
    return { items }
  },
  async push({ table }, { changes }) {
    await Promise.all([
      ...changes.added.map(item => backend.from(table).insert(item).then(check)),
      ...changes.modified.map(({ id, ...fields }) => backend.from(table)
        .update(fields)
        .eq('id', id)
        .then(check)),
      ...changes.removed.map(({ id }) => backend.from(table).delete().eq('id', id).then(check)),
    ])
  },
  registerRemoteChange(collectionOptions, onChange) {
    // the Gen 3 Data API has no subscriptions, so poll
    const interval = setInterval(() => void onChange(), 30_000)
    return () => clearInterval(interval)
  },
})

syncManager.addCollection(Todos, {
  name: 'todos',
  table: 'todos',
  columns: 'id, title, completed',
})

await syncManager.syncAll()
```

Polling through `registerRemoteChange` has an advantage over a plain timer: the `SyncManager` stops it when the collection's sync is paused or removed, or the sync manager is disposed (`pauseSync`, `pauseAll`, `removeCollection`, `dispose`), and with a [sync coordinator for several tabs](/sync/multiple-tabs/) only the leading tab polls. Choose the interval by how fresh other users' changes need to be; your own changes are pushed right away and never wait for it.

Leaving `owner_id` out of `columns` keeps it out of the local items, so the database fills it with its `auth.uid()` default on insert and updates never overwrite it.

## Conflicts and Limits

- **Last change wins**: when two clients edit the same record, the change pushed last wins on the server; SignalDB replays its local changes on the newest server data, so a stale local copy does not overwrite fields it never touched in an update. If you need field-level merges or a review step, implement them in your backend (an AppSync resolver or a Postgres function).
- **Full pulls**: the examples pull every record the user can read. That is simple and catches deletions, and it fits the per-user datasets typical for Amplify apps. For larger tables, return `{ changes }` from `pull` and use `lastFinishedSyncStart` to fetch only what changed, which needs a way to learn about deletions (for example soft deletes).
- **Authorization**: the local database holds what the signed-in user was allowed to read. On sign-out, stop syncing with `await syncManager.dispose()` and delete the local database before another user signs in on the same device.
- **Asset caching**: SignalDB keeps the data offline; for the app itself to load offline, add a Service Worker (see the [offline-first guide](/offline-first/)).

## Frequently Asked Questions

### Is Amplify DataStore deprecated?

DataStore is part of Amplify Gen 1, which AWS put into maintenance mode; Gen 1 reaches end of life on May 1, 2027. AWS's migration guide moves DataStore apps to Apollo Client or the Amplify API category. Neither Amplify Data (Gen 2) nor Amplify Gen 3 has a DataStore equivalent.

### Does Amplify Gen 2 work offline?

Not on its own. `observeQuery` and the subscriptions keep a connected client up to date, but there is no persisted local copy and no queue for writes made offline. A local database with a sync engine, such as SignalDB, adds both.

### Does Amplify Gen 3 support real-time updates?

No. According to the Gen 3 docs, the backend has no real-time subscriptions and no GraphQL endpoint, and recommends polling to show changes as they happen. With SignalDB, poll through `registerRemoteChange` as shown above.

### Can I use SignalDB with another backend later?

Yes. Only `pull`, `push` and `registerRemoteChange` know about Amplify. Your collections, queries and components stay the same if you move to another API, [Supabase](/supabase/) or [Firebase](/firebase/).

## Next Steps

- [Sync engine guide](/sync/) and the [`@signaldb/sync` reference](/reference/sync/)
- [Offline-first databases for JavaScript](/offline-first/) and [local-first software](/local-first/)
- [Getting started with SignalDB](/getting-started/)
