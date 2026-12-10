---
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/reference/core/workerdataadapter/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/reference/core/workerdataadapter/
- - meta
  - property: og:title
    content: WorkerDataAdapter | SignalDB
- - meta
  - property: og:description
    content: Run the SignalDB data layer in a web worker — WorkerDataAdapterHost owns the storage inside the worker, WorkerDataAdapter talks to it from the main thread.
- - meta
  - name: description
    content: Run the SignalDB data layer in a web worker — WorkerDataAdapterHost owns the storage inside the worker, WorkerDataAdapter talks to it from the main thread.
- - meta
  - name: keywords
    content: SignalDB, WorkerDataAdapter, WorkerDataAdapterHost, web worker, data adapter, off main thread, serialization, JavaScript, TypeScript
---
# WorkerDataAdapter

```ts
import { WorkerDataAdapter, WorkerDataAdapterHost } from '@signaldb/core'
```

Runs the data layer in a web worker. The two halves are a pair:

* **`WorkerDataAdapterHost`** lives inside the worker. It owns the storage adapters and does the actual querying and writing.
* **`WorkerDataAdapter`** lives on the main thread. It is the `DataAdapter` your collections are constructed with, and it forwards everything to the host.

Use it when queries or writes are large enough that doing them on the main
thread costs you frames.

## Readiness

`await collection.ready()` waits until the host has registered the collection,
including its storage setup and declared indices. Initialization failures reject
that promise. Repeated calls reuse the registration acknowledgment. A collection
whose initialization failed can still be disposed to release its host resources.

## Usage

Inside the worker:

```js
// data-worker.js
import { WorkerDataAdapterHost } from '@signaldb/core'
import createIndexedDBAdapter from '@signaldb/indexeddb'

new WorkerDataAdapterHost(self, {
  id: 'app-data',
  storage: createIndexedDBAdapter({
    databaseName: 'my-app',
    version: 1,
    schema: { posts: ['authorId'] },
  }),
})
```

On the main thread:

```js
import { Collection, WorkerDataAdapter } from '@signaldb/core'

const worker = new Worker(new URL('./data-worker.js', import.meta.url), {
  type: 'module',
})

const dataAdapter = new WorkerDataAdapter(worker, { id: 'app-data' })

const Posts = new Collection('posts', dataAdapter, {
  indices: ['authorId'],
})
```

The `id` on both sides must match — it is how messages are routed when several
adapters share a worker or several workers share a page. Both sides default to
`'default-worker-data-adapter'`, so a single pair works without one.

## `WorkerDataAdapter`

```ts
new WorkerDataAdapter(worker: WorkerDataAdapterEndpoint, options: {
  id?: string
  log?: (message: string, ...args: any[]) => void
})
```

`WorkerDataAdapterEndpoint` is the part of the `Worker` interface this adapter
uses, so anything with the same shape works — a `MessagePort`, a
`SharedWorker`'s port, or a stub in a test:

```ts
interface WorkerDataAdapterEndpoint {
  addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void
  removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void
  postMessage: (message: unknown) => void
  terminate?: () => void
}
```

The adapter waits for the host to announce itself. If no
`WorkerDataAdapterHost` with the same `id` answers within 5 seconds — the
worker failed to load, or the ids differ — initialization fails with
`WorkerDataAdapter initialization timed out`.

Disposing a collection waits for its pending storage setup to finish or fail,
then unregisters it in the worker. Setup cannot continue writing after disposal
has completed. A setup failure is still reported through the initialization error path.
The other collections of
the adapter keep working. When the last of them is disposed, the adapter calls
`terminate()` on the endpoint, if it has one, and rejects every further call
with `WorkerDataAdapter is disposed`.

Inside `collection.batch()` or a scoped `Collection.batch()`, optimistic query
notifications wait until the owning collection's batch ends. Explicit reads
inside the batch still reflect current pending writes. The final notification
does not carry a delta, since such a read may have changed the consumer's
comparison baseline. Other collections continue to notify normally.

## `WorkerDataAdapterHost`

```ts
new WorkerDataAdapterHost(context: WorkerDataAdapterHostEndpoint | null, options: {
  id?: string
  storage: (name: string) => StorageAdapter<any, any>
  onError?: (error: Error) => void
  log?: (message: string, ...args: any[]) => void
})
```

`WorkerDataAdapterHostEndpoint` is the part of the worker's global scope the
host uses — `self` inside a worker:

```ts
interface WorkerDataAdapterHostEndpoint {
  addEventListener: (type: 'message', listener: (event: MessageEvent) => any) => void
  removeEventListener?: (type: 'message', listener: (event: MessageEvent) => any) => void
  postMessage: (message: any) => void
}
```

* `storage`: Called once per collection with the collection's name. Required.
* `onError`: Called when something fails inside the worker. Worth wiring up — an error thrown in a worker with nowhere to go is invisible from the main thread.

### Serving several adapters

One host can serve more than one `WorkerDataAdapter` — several tabs connected
to a `SharedWorker`, or several windows of an Electron app (see
[`@signaldb/electron`](/reference/electron/)). Pass `null` as the context if
there is no first endpoint, and add each one with `connect`:

```ts
host.connect(endpoint: WorkerDataAdapterHostEndpoint): () => Promise<void>
```

```js
// shared-worker.js
const host = new WorkerDataAdapterHost(null, { storage })

self.addEventListener('connect', (event) => {
  const [port] = event.ports
  host.connect(port)
  port.start()
})
```

All connections work on the same storage. A write through one of them reaches
the live queries of every other, and each query's updates go only to the
connections that registered it. A collection's storage is set up when the first
connection registers it and released when the last one is gone.

A write fires the collection's `added`, `changed` and `removed` events only in
the tab that made it. The other tabs see the new data in their queries, but no
event. A [`SyncManager`](/reference/sync/) records local changes from these
events, so with several tabs every tab needs its own; see
[Multiple Tabs](/sync/multiple-tabs/) for syncing once per browser anyway.

`connect` returns a function that disconnects the endpoint again: it stops
listening (through `removeEventListener`, if the endpoint has one) and releases
the collections and queries that connection registered. Call it when the other
side goes away — a closed tab or window never says goodbye on its own. An
adapter that was disconnected receives no further answers.

## Queries are asynchronous

Every answer crosses a message boundary, so a query is not answered the moment
you ask for it. As with the
[`AsyncDataAdapter`](/reference/core/asyncdataadapter/), the cursor serves its
neutral empty result until then, and
[`Cursor#isLoading()`](/reference/core/cursor/) is what tells that apart from a
query that matched nothing.

A write, though, is shown immediately. While it is in flight the adapter layers
it onto the results it holds, so your UI does not wait for the round trip.

There is one exception. An item the adapter knows only through a **projected**
query — one using `fields` — is not shown optimistically. Applying a modifier to
an item that has had fields removed produces something that is not the item, and
a selector naming a projected-away field would no longer match it. The write
still happens; it simply becomes visible when the worker answers rather than
immediately.

## The message boundary is a cost

Everything crossing between the two halves is serialized on its way out and
deserialized on the consumer's main thread. The work behind a message happens in
the worker; the *size* of the message does not.

That is why the host sends the full result only the first time a query is
answered, and only what changed after that, and why a write that leaves a
query's result unchanged produces no message at all. If you write your own
adapter across such a boundary, do the same — see
[the delta contract](/reference/core/dataadapter/#the-delta-contract).

Projecting a query with `fields` is the other lever: it is the difference
between sending a row and sending the two columns you render.
