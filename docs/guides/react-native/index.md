---
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/guides/react-native/
- - meta
  - name: og:type
    content: article
- - meta
  - name: og:url
    content: https://signaldb.js.org/guides/react-native/
- - meta
  - name: og:title
    content: Use SignalDB with React Native
- - meta
  - name: og:description
    content: Learn how to use SignalDB in a React Native or Expo app. This guide covers the setup, persisting collections in SQLite on the device, keeping queries off the JS thread, and the pitfalls specific to Hermes and the app lifecycle.
- - meta
  - name: description
    content: Learn how to use SignalDB in a React Native or Expo app. This guide covers the setup, persisting collections in SQLite on the device, keeping queries off the JS thread, and the pitfalls specific to Hermes and the app lifecycle.
- - meta
  - name: keywords
    content: SignalDB, React Native, Expo, Hermes, SQLite, expo-sqlite, offline-first, mobile, persistence, storage adapter, react-native-worklets, WorkerDataAdapter, reactivity, Maverick Signals
---
# Use SignalDB with React Native

SignalDB runs in React Native the same way it runs in the browser. `@signaldb/core`
supports Hermes, and the React bindings work unchanged. Three things are
different on a phone, and this guide is about them:

* **There is no IndexedDB, OPFS or `localStorage`.** The storage adapters that
  ship with SignalDB target the browser and Node.js, so you persist on the
  device with a storage adapter of your own, usually backed by SQLite.
* **There are no web workers.** The JS thread is the thread that renders your
  UI, so a query that is expensive in JavaScript costs frames. If you want the
  data layer somewhere else, you run it on a second JS runtime.
* **The app lifecycle is different.** A JS runtime can outlive the root
  component, Fast Refresh re-evaluates modules, and Expo Go cannot load custom
  native code.

This guide builds on the [React guide](/guides/react/). Read that one first if
you haven't used SignalDB with React before.

## Prerequisites

You need a React Native project, either bare or with [Expo](https://docs.expo.dev/).
The examples use Expo modules where a native module is needed. A basic
understanding of [signal-based reactivity](/core-concepts/#signals-and-reactivity)
and of [data adapters](/data-adapters/) helps.

## Installation

Install SignalDB, a signals library with its reactivity adapter, and the React
bindings, exactly as on the web:

```bash
npm install @signaldb/core @maverick-js/signals @signaldb/maverickjs @signaldb/react
```

For persistence on the device, this guide uses `expo-sqlite`:

```bash
npx expo install expo-sqlite
```

## Reactivity

Create the reactivity hook once and import it wherever you read data:

```ts
// useReactivity.ts
import { effect, peek } from '@maverick-js/signals'
import { createUseReactivityHook } from '@signaldb/react'

const useReactivity = createUseReactivityHook((reactiveFunction: () => void) =>
  peek(() => effect(() => {
    try {
      reactiveFunction()
    } catch (error) {
      if (__DEV__) console.error('A reactive query threw', error)
    }
  })))

export default useReactivity
```

The two differences from the React guide matter more in an app than on a web
page:

* **`try`/`catch` inside the effect.** With Maverick Signals, an error that
  escapes an effect leaves the effect scheduler in a state where no effect is
  scheduled again. One query throwing (for example while a write races it)
  would freeze *every* reactive read in the app until it restarts. A web page
  gets reloaded; an app may stay in memory for days. If you need the error,
  store it and rethrow it during render, so an error boundary can handle it.
* **`peek`.** Creating the effect inside `peek` keeps it from being tracked by
  an outer reactive scope that the hook happens to run in.

## Choosing a data adapter

Pick the [data adapter](/data-adapters/) by how much data a collection holds:

| | Where queries run | First read | Use when |
| --- | --- | --- | --- |
| `DefaultDataAdapter` | In memory, on the JS thread | Synchronous, after loading everything at startup | The data is small: settings, a few hundred items |
| `AsyncDataAdapter` | In SQLite, called from the JS thread | Asynchronous | The data does not fit comfortably in memory, or loading all of it at startup takes too long |
| `WorkerDataAdapter` on a worklet runtime | On a second JS runtime | Asynchronous | Queries and writes are large enough to cost frames on the JS thread |

All three take the same storage adapter, so you can start with the first and
move to another one later without changing your collections or components.

## Persisting collections with SQLite

A [storage adapter](/data-persistence/) only persists documents and reads them
back. Query semantics stay in SignalDB, so a small adapter is enough. The one
below stores each collection in its own table, with every document as a JSON
string, and keeps the indices SignalDB asks for in memory:

```ts
// createSQLiteAdapter.ts
import { createStorageAdapter, get, serializeValue } from '@signaldb/core'
import type { SQLiteDatabase } from 'expo-sqlite'

type Index = Map<string | null, Set<string>>

/**
 * Creates a storage adapter that persists one collection in one SQLite table.
 * @param databasePromise - The database, opened once and shared by every collection.
 * @param tableName - The table the collection is stored in.
 * @returns The storage adapter for the collection.
 */
export default function createSQLiteAdapter<T extends { id: string }>(
  databasePromise: Promise<SQLiteDatabase>,
  tableName: string,
) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tableName)) {
    throw new Error(`Invalid table name: ${tableName}`)
  }

  const indices = new Map<string, Index>()

  // One connection runs one transaction at a time, so writes are queued.
  let writeQueue: Promise<unknown> = Promise.resolve()
  const serially = <R>(work: () => Promise<R>): Promise<R> => {
    const result = writeQueue.then(work)
    writeQueue = result.catch(() => undefined)
    return result
  }

  const parse = (rows: { data: string }[]) => rows.map(row => JSON.parse(row.data) as T)
  const readAll = async () => parse(await (await databasePromise)
    .getAllAsync<{ data: string }>(`SELECT data FROM ${tableName}`))

  const addToIndices = (item: T) => {
    indices.forEach((index, field) => {
      const key = serializeValue(get(item, field))
      const ids = index.get(key) ?? new Set<string>()
      ids.add(item.id)
      index.set(key, ids)
    })
  }
  const removeFromIndices = (id: string) => {
    indices.forEach((index) => {
      index.forEach((ids, key) => {
        ids.delete(id)
        if (ids.size === 0) index.delete(key)
      })
    })
  }

  const write = (items: T[], statement: string) => serially(async () => {
    const database = await databasePromise
    await database.withExclusiveTransactionAsync(async (transaction) => {
      for (const item of items) {
        await transaction.runAsync(statement, item.id, JSON.stringify(item))
      }
    })
    items.forEach((item) => {
      removeFromIndices(item.id)
      addToIndices(item)
    })
  })

  return createStorageAdapter<T, string>({
    setup: async () => {
      const database = await databasePromise
      await database.execAsync(
        `CREATE TABLE IF NOT EXISTS ${tableName} (id TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL)`,
      )
    },
    teardown: () => Promise.resolve(),

    readAll,
    readIds: async (ids) => {
      const database = await databasePromise
      const items: T[] = []
      for (let start = 0; start < ids.length; start += 500) {
        const chunk = ids.slice(start, start + 500)
        const placeholders = chunk.map(() => '?').join(', ')
        items.push(...parse(await database.getAllAsync<{ data: string }>(
          `SELECT data FROM ${tableName} WHERE id IN (${placeholders})`,
          ...chunk,
        )))
      }
      return items
    },

    createIndex: async (field) => {
      const index: Index = new Map()
      indices.set(field, index)
      const items = await readAll()
      items.forEach((item) => {
        const key = serializeValue(get(item, field))
        const ids = index.get(key) ?? new Set<string>()
        ids.add(item.id)
        index.set(key, ids)
      })
    },
    dropIndex: (field) => {
      indices.delete(field)
      return Promise.resolve()
    },
    readIndex: (field) => {
      const index = indices.get(field)
      if (!index) throw new Error(`No index on "${field}"`)
      return Promise.resolve(index)
    },

    insert: items => write(items, `INSERT INTO ${tableName} (id, data) VALUES (?, ?)`),
    replace: items => write(items, `INSERT OR REPLACE INTO ${tableName} (id, data) VALUES (?, ?)`),
    remove: items => serially(async () => {
      const database = await databasePromise
      await database.withExclusiveTransactionAsync(async (transaction) => {
        for (const item of items) {
          await transaction.runAsync(`DELETE FROM ${tableName} WHERE id = ?`, item.id)
        }
      })
      items.forEach(item => removeFromIndices(item.id))
    }),
    removeAll: () => serially(async () => {
      const database = await databasePromise
      await database.execAsync(`DELETE FROM ${tableName}`)
      indices.forEach(index => index.clear())
    }),
  })
}
```

A few things in this adapter are easy to get wrong:

* **Index keys are `serializeValue(value)`**, not the raw field value. An index
  keyed by raw values answers nothing for every non-string field, and nothing
  points you to the cause. See [Index keys](/reference/core/createstorageadapter/#index-keys).
* **Writes are serialized.** SQLite runs one transaction per connection at a
  time. Two collections writing "at the same time" would otherwise open a
  second transaction before the first one commits.
* **The database is opened once**, as a promise, and shared by every
  collection. React Native has no top-level `await`, so the adapter waits for
  the promise inside its methods instead.

Wire it up with the data adapter of your choice:

```ts
// db.ts
import { AsyncDataAdapter } from '@signaldb/core'
import { openDatabaseAsync } from 'expo-sqlite'
import createSQLiteAdapter from './createSQLiteAdapter'

const databasePromise = openDatabaseAsync('app.db').then(async (database) => {
  await database.execAsync('PRAGMA journal_mode = WAL')
  return database
})

export const dataAdapter = new AsyncDataAdapter({
  storage: name => createSQLiteAdapter(databasePromise, name),
  onError: error => console.error('[SignalDB]', error),
})
```

```ts
// collections/Todos.ts
import { Collection } from '@signaldb/core'
import maverickReactivityAdapter from '@signaldb/maverickjs'
import { dataAdapter } from '../db'

export type Todo = { id: string, text: string, listId: string, done: boolean }

const Todos = new Collection<Todo>('todos', dataAdapter, {
  reactivity: maverickReactivityAdapter,
  indices: ['listId'],
})

export default Todos
```

With `AsyncDataAdapter` and `WorkerDataAdapter`, every query goes to the
storage adapter. Each query that no index covers reads the whole table through
`readAll`, so declare an index for every field your selectors filter on. Once a
table grows, implement the optional
[`query`](/reference/core/createstorageadapter/#answering-queries-with-query)
method: it lets SQLite apply an equality, an order or a limit itself, instead of
SignalDB doing it in JavaScript after reading every row.

## Reading data in components

`AsyncDataAdapter` and `WorkerDataAdapter` cannot answer a query on the spot. A
reactive query first returns its neutral result (an empty list, a count of
zero) and updates once the answer arrives. An empty list is also a legitimate
answer, so use [`Cursor#isLoading()`](/reference/core/cursor/#⚡️-isloading-reactive)
to tell the two apart:

```tsx
import { ActivityIndicator, FlatList, Text } from 'react-native'
import useReactivity from './useReactivity'
import Todos from './collections/Todos'

const TodoList = ({ listId }: { listId: string }) => {
  const { loading, todos } = useReactivity(() => {
    const cursor = Todos.find({ listId }, { sort: { text: 1 } })
    return { loading: cursor.isLoading(), todos: cursor.fetch() }
  }, [listId])

  if (loading) return <ActivityIndicator />
  return (
    <FlatList
      data={todos}
      keyExtractor={todo => todo.id}
      renderItem={({ item }) => <Text>{item.text}</Text>}
    />
  )
}
```

Outside a component (in an event handler, a background task or your business
logic), await the query instead:

```ts
const openTodos = await Todos.find({ listId, done: false }, { async: true }).fetch()
```

A query read synchronously outside a reactive scope logs the
`Cursor.depend()` warning. Treat that warning as a bug: the read is answered
with the neutral result and never updates. See
[Queries that are not answered immediately](/queries/#queries-that-are-not-answered-immediately).

## Keeping queries off the JS thread

If your collections are large enough that querying them costs frames, run the
data layer on a second JS runtime. React Native has no web workers, but
[`react-native-worklets`](https://docs.swmansion.com/react-native-worklets/)
can create one with `createWorkletRuntime`. SignalDB's
[`WorkerDataAdapter`](/reference/core/workerdataadapter/) does not need a real
`Worker`: it takes anything that implements `WorkerDataAdapterEndpoint`, and the
host takes anything that implements `WorkerDataAdapterHostEndpoint`. So the
setup is two small endpoints that pass messages between the runtimes:

```ts
import { WorkerDataAdapter, WorkerDataAdapterHost } from '@signaldb/core'
import type { WorkerDataAdapterEndpoint } from '@signaldb/core'
import { createWorkletRuntime, scheduleOnRN, scheduleOnRuntime } from 'react-native-worklets'
import createWorkletSQLiteAdapter from './createWorkletSQLiteAdapter' // see below

type HostScope = typeof globalThis & {
  signalDbHostListeners: Set<(event: MessageEvent) => unknown>
}

const runtime = createWorkletRuntime({ name: 'signaldb' })
const listeners = new Set<(event: MessageEvent) => void>()
let readyMessage: string | null = null

// JS thread: receives messages from the host
const receiveFromHost = (serialized: string) => {
  const data: unknown = JSON.parse(serialized)
  if ((data as { type?: string }).type === 'ready') readyMessage = serialized
  listeners.forEach(listener => listener({ data } as MessageEvent))
}

// worklet runtime: starts the host once
const startHost = () => {
  'worklet'
  const hostListeners = new Set<(event: MessageEvent) => unknown>()
  ;(globalThis as HostScope).signalDbHostListeners = hostListeners
  new WorkerDataAdapterHost({
    addEventListener: (_type, listener) => { hostListeners.add(listener) },
    postMessage: message => scheduleOnRN(receiveFromHost, JSON.stringify(message)),
  }, {
    id: 'app-data',
    storage: name => createWorkletSQLiteAdapter(name),
  })
}

// worklet runtime: receives messages from the JS thread
const receiveFromAdapter = (serialized: string) => {
  'worklet'
  const data: unknown = JSON.parse(serialized)
  ;(globalThis as HostScope).signalDbHostListeners.forEach(listener => listener({ data } as MessageEvent))
}

scheduleOnRuntime(runtime, startHost)

const endpoint: WorkerDataAdapterEndpoint = {
  addEventListener: (_type, listener) => {
    listeners.add(listener)
    if (readyMessage) listener({ data: JSON.parse(readyMessage) } as MessageEvent)
  },
  removeEventListener: (_type, listener) => { listeners.delete(listener) },
  postMessage: message => scheduleOnRuntime(runtime, receiveFromAdapter, JSON.stringify(message)),
}

export const dataAdapter = new WorkerDataAdapter(endpoint, { id: 'app-data' })
```

The sketch shows the shape. Before you use it, know about these constraints:

* **Storage has to be reachable from the worklet runtime.** The host and its
  storage adapter run there, so the SQLite connection must be callable from that
  runtime. JS modules like `expo-sqlite` are installed on the main JS runtime,
  not on a runtime you create. In practice this means a small native module that
  installs a JSI-based SQLite binding into the worklet runtime. The storage
  adapter above stays the same apart from the calls it makes.
* **Make `@signaldb/core` importable in the worklet runtime.** With the
  worklets Babel plugin in bundle mode, list it under `importForwarding`.
  Otherwise `WorkerDataAdapterHost` is copied into the worklet's closure as a
  remote function, and constructing it fails with
  `Tried to synchronously call a Remote Function`:

  ```js
  // babel.config.js
  plugins: [['react-native-worklets/plugin', {
    bundleMode: true,
    importForwarding: { moduleNames: ['@signaldb/core'] },
  }]]
  ```

* **Every message is serialized, and decoded on the JS thread.** The work
  happens on the worklet runtime, but parsing the answer does not. Keep messages
  small: project queries with `fields` to the fields you render, and remember
  that the host sends deltas after the first answer. Don't pass a reviver to
  `JSON.parse` on the hot path. On Hermes a reviver makes the cost grow with
  the number of keys in the payload, not with its size.
* **The host must announce itself within five seconds.** If the adapter does
  not hear the host's `ready` message in time, every operation fails with
  `WorkerDataAdapter initialization timed out`. Replay the `ready` message to
  listeners that register late (as above), and if you have to run migrations
  before the first query, buffer the adapter's outgoing messages until then
  rather than delaying the host.

## App lifecycle and Hermes

* **Open the database once per JS runtime, not per mount.** On Android, the
  root component can be unmounted and mounted again in the same JS runtime: when
  the activity is recreated after a configuration change, or when the user
  presses Back on the root screen. Keep the database and the collections at module
  scope, and memoize the startup promise, so a second mount joins the first
  startup instead of opening a second connection.
* **Survive Fast Refresh.** When a module is evaluated again, a
  `new Collection(...)` at its top level creates a second collection over the
  same table. During development, keep collections on `globalThis` under a
  `Symbol.for(...)` key and reuse them when they exist.
* **Load exactly one copy of `@signaldb/core`.** `Collection` has static state,
  for example the threshold set by `Collection.reportLargeQueries()`. If Metro
  resolves two copies (a linked package, a monorepo with nested
  `node_modules`), statics set on one copy don't affect collections built from
  the other. If you link SignalDB locally, add the linked package *and* the
  `node_modules` directories above it to Metro's `watchFolders`.
* **Expo Go cannot load custom native modules.** If your app uses a native
  SQLite binding for the worklet runtime, fall back to `AsyncDataAdapter`
  with `expo-sqlite` when running in Expo Go. Both adapters answer queries
  asynchronously, so components behave the same either way.
* **Your own code runs on Hermes too.** SignalDB core supports Hermes, but
  your storage adapter and any worklet code are your own. Before you use a recent
  language or standard-library feature in them, check that Hermes supports it.
* **Report large live queries in development.** A reactive query is evaluated
  again on every write to its collection. One that holds thousands of rows works
  correctly but makes every write slow, and nothing visible warns you. Turn on
  [`Collection.reportLargeQueries()`](/reference/core/collection/#reportlargequeries-rows-number-null) in
  development builds, before the first collection is created:

  ```ts
  if (__DEV__) Collection.reportLargeQueries(200)
  ```

## Synchronizing with a backend

Syncing works the same in React Native as everywhere else. See the
[Synchronization Overview](/sync/) to get started.

## Next Steps

* [Data Adapters](/data-adapters/): what each adapter does and when to switch.
* [Storage Adapters](/data-persistence/): the storage contract in detail.
* [`createStorageAdapter`](/reference/core/createstorageadapter/): the
  reference, including the optional `query` method.
* [`WorkerDataAdapter`](/reference/core/workerdataadapter/): the worker
  boundary and its costs.
