---
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/reference/core/autofetchcollection/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/reference/core/autofetchcollection/
- - meta
  - property: og:title
    content: AutoFetchCollection | SignalDB
- - meta
  - property: og:description
    content: A SignalDB collection that fetches a query's items from a remote source on demand, keeps selectors loaded on request and reports its fetches reactively.
- - meta
  - name: description
    content: A SignalDB collection that fetches a query's items from a remote source on demand, keeps selectors loaded on request and reports its fetches reactively.
- - meta
  - name: keywords
    content: SignalDB, AutoFetchCollection, AutoFetchDataAdapter, on-demand fetching, remote data, registerQuery, isFetching, refetch, purgeDelay, JavaScript, TypeScript
---
# AutoFetchCollection

```ts
import { AutoFetchCollection } from '@signaldb/core'
```

A collection whose items are fetched from a remote source on demand. The first
observer of a selector fetches its items, and they are purged again a while
after the last observer is gone.

It is a [`Collection`](/reference/core/collection/) backed by an
[`AutoFetchDataAdapter`](/reference/core/autofetchdataadapter/), which does all
the fetching, caching and purging. On top of every `Collection` method it adds
a way to keep a selector fetched without observing a cursor, the reactive fetch
state and a manual re-fetch.

If you want the whole collection kept in step with a server instead, you want
[`@signaldb/sync`](/sync/) and a regular collection.

## Usage

```js
import { AutoFetchCollection } from '@signaldb/core'

const Posts = new AutoFetchCollection('posts', {
  fetchQueryItems: async (selector) => {
    const response = await fetch(`/api/posts?q=${encodeURIComponent(JSON.stringify(selector))}`)
    return response.json() // an array of items, each with an `id`
  },
  reactivity: reactivityAdapter,
})

// Observing this query is what triggers the fetch.
const cursor = Posts.find({ authorId: 'user1' })
```

### Sharing one adapter between several collections

When several collections are fetched the same way, create the adapter once and
pass it in place of the fetch options. Its `fetchQueryItems` receives the
collection's name.

```js
import { AutoFetchCollection, AutoFetchDataAdapter } from '@signaldb/core'

const dataAdapter = new AutoFetchDataAdapter({
  fetchQueryItems: async (collectionName, selector) => {
    const response = await fetch(`/api/${collectionName}?q=${encodeURIComponent(JSON.stringify(selector))}`)
    return response.json()
  },
})

const Posts = new AutoFetchCollection('posts', dataAdapter, { reactivity: reactivityAdapter })
const Authors = new AutoFetchCollection('authors', dataAdapter, { reactivity: reactivityAdapter })
```

Any other data adapter is rejected with a `TypeError`.

## Constructor

```ts
new AutoFetchCollection(name: string, options: {
  fetchQueryItems: (selector: Selector<T>) => Promise<T[] | undefined>
  storage?: StorageAdapter<T, I>
  registerRemoteChange?: (onChange: () => Promise<void>) => Promise<void>
  mergeItems?: (stored: T, fetched: T) => T
  purgeDelay?: number
  onError?: (error: Error) => void
  // … and every option of a Collection
})

new AutoFetchCollection(name: string, dataAdapter: AutoFetchDataAdapter, options?: CollectionOptions)
```

* `fetchQueryItems`: Retrieves the items matching a selector from the remote source. Required. It resolves to an array of items, each of which **must** carry an `id`. Resolving to anything else counts as a failed fetch.
* `storage`: The [storage adapter](/data-persistence/) fetched items are cached in. Without it, they are cached in memory and do not survive a reload.
* `registerRemoteChange`: Called once at construction. Call the callback it hands you whenever the remote source changed, and every selector the collection holds is fetched again.
* `mergeItems`: How a freshly fetched item is merged with the one already stored. Default is a shallow spread with the fetched item winning.
* `purgeDelay`: Milliseconds to wait after the last observer of a selector is gone before its items are purged. `0` purges immediately. Default `10000`.
* `onError`: Called with the errors of fetches and queries. Default `console.error`.

The remaining options (`reactivity`, `indices`, `transform`, `transformAll`,
`primaryKeyGenerator`, `fieldTracking`, `enableDebugMode`) are those of a
[`Collection`](/reference/core/collection/).

## Methods

`AutoFetchCollection` has every method of a
[`Collection`](/reference/core/collection/), and these in addition.

### `registerQuery(selector, options?)`

Keeps a selector fetched and its items cached, as if a cursor on it were
observed, until the registration is released. Returns a function that releases
it. Use it to load the data of a screen before it opens, or to keep a selector
loaded independently of any view.

```js
const release = Posts.registerQuery({ authorId: 'user1' })
// …
release()
```

Registrations are counted, so every call needs its own release. A registration
and an observed cursor on the same query share one fetch. The remote source is
asked per selector, so `options` only decides which cursor the registration is
shared with.

### `unregisterQuery(selector, options?)`

Releases one registration made with `registerQuery`, for code that does not keep
the returned function. Once the last registration is released and no cursor
observes the query either, its items are purged after `purgeDelay`.

### ⚡️ `isFetching(selector?)` *(reactive)*

Returns `true` while a fetch from the remote source is running for the
collection — the first fetch of a selector as well as a re-fetch. Pass a
selector to ask about that selector only.

It answers a different question from
[`Cursor#isLoading()`](/reference/core/cursor/). `isLoading()` reports whether a
query has delivered its first result, and stays `false` while a re-fetch runs,
because the previous result is still shown. Use `isLoading()` for a spinner in
place of the data and `isFetching()` for a refresh indicator next to it.

```js
effect(() => {
  const cursor = Posts.find({ authorId: 'user1' })
  if (cursor.isLoading()) return renderSpinner()
  renderPosts(cursor.fetch(), { isRefreshing: Posts.isFetching({ authorId: 'user1' }) })
})
```

### `refetch(selector?)`

Fetches the selectors this collection holds from the remote source again — those
that are observed or registered, and those still waiting for their purge. Pass a
selector to fetch only that one. Any selector the collection does not hold is
ignored, because nothing would ever purge what it fetched. The returned promise
resolves once the fetched items are stored. A failed fetch does not reject it;
it is reported through `onError` and the
[`query.error`](/queries/#collection-events) event.

### `dispose()`

Releases every registration, then disposes the collection like
[`Collection#dispose()`](/reference/core/collection/).

## Waiting for the data

The fetch happens after the query is registered, so a cursor serves its neutral
empty result until the answer arrives. Inside a reactive scope,
[`Cursor#isLoading()`](/reference/core/cursor/) tells "not answered yet" apart
from "nothing matched". Outside of one, await the query, which resolves once the
fetched items are stored. Its items stay cached for `purgeDelay` afterwards.

```js
const posts = await Posts.find({ authorId: 'user1' }, { async: true }).fetch()
```

## Writes stay local

`insert`, `updateOne` and the other writes change the local cache only. They are
never sent to the remote source. An item that a fetch delivered is purged
together with its selector even if you have written to it since; an item that
only ever came from your own writes stays.

## Not for synced collections

An `AutoFetchCollection` cannot be added to a [`SyncManager`](/reference/sync/).
Its adapter decides which items exist — it writes what it fetched and purges it
again — while the sync engine assumes it owns the collection's data.
`SyncManager#addCollection` rejects such a collection with an error.

## Migrating from v1

| v1 | v2 |
| --- | --- |
| `new AutoFetchCollection({ name: 'posts', … })` | `new AutoFetchCollection('posts', { … })` |
| `fetchQueryItems` resolving to `{ items }` | `fetchQueryItems` resolving to the items |
| `persistence` | `storage`, a v2 [storage adapter](/data-persistence/) |
| `registerQuery(selector)` / `unregisterQuery(selector)` | unchanged; `registerQuery` also returns a release function |
| `isLoading(selector)` for the first load | `find(selector).isLoading()` |
| `isLoading(selector)` for a refresh indicator | `isFetching(selector)` |
| `isLoading()` | `isFetching()`, or `Collection#isLoading()` for async queries and writes |
| `persistence.error` event | the `onError` option or the `query.error` event |

See the [upgrade guide](/upgrade/v2/) for everything else that changed in v2.
