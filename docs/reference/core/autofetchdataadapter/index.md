---
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/reference/core/autofetchdataadapter/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/reference/core/autofetchdataadapter/
- - meta
  - property: og:title
    content: AutoFetchDataAdapter | SignalDB
- - meta
  - property: og:description
    content: The SignalDB data adapter that fetches a query's items from a remote source on demand and drops them again when nothing watches the query any more.
- - meta
  - name: description
    content: The SignalDB data adapter that fetches a query's items from a remote source on demand and drops them again when nothing watches the query any more.
- - meta
  - name: keywords
    content: SignalDB, AutoFetchDataAdapter, AutoFetchCollection, on-demand fetching, remote data, data adapter, purgeDelay, JavaScript, TypeScript
---
# AutoFetchDataAdapter

```ts
import { AutoFetchDataAdapter } from '@signaldb/core'
```

Fetches a query's items from a remote source the first time that query is
registered, and drops them again a while after nothing is watching it any more.

Use it for data you want to pull on demand rather than synchronise in full. This
is the successor to v1's `AutoFetchCollection`; see the
[upgrade guide](/upgrade/v2/) if you are migrating from it.

If you want the whole collection kept in step with a server instead, you want
[`@signaldb/sync`](/sync/).

## Usage

```js
import { Collection, AutoFetchDataAdapter } from '@signaldb/core'

const dataAdapter = new AutoFetchDataAdapter({
  fetchQueryItems: async (collectionName, selector) => {
    const response = await fetch(`/api/${collectionName}?q=${encodeURIComponent(JSON.stringify(selector))}`)
    return response.json()
  },
})

const Posts = new Collection('posts', dataAdapter)

// Registering this query is what triggers the fetch.
const cursor = Posts.find({ authorId: 'user1' })
```

## Options

```ts
new AutoFetchDataAdapter(options: {
  fetchQueryItems: (
    collectionName: string,
    selector: Selector<BaseItem>,
  ) => Promise<BaseItem[] | undefined>
  storage?: (name: string) => StorageAdapter<any, any>
  id?: string
  onError?: (error: Error) => void
  registerRemoteChange?: (onChange: () => Promise<void>) => Promise<void>
  mergeItems?: <T>(a: T, b: T) => T
  purgeDelay?: number
})
```

* `fetchQueryItems`: Retrieves the items matching a selector from the remote source. Required. It resolves to an array of items, each of which **must** carry an `id`. Resolving to `undefined` — or anything that is not an array — counts as a failed fetch: the queries for that selector are put into the error state and `onError` is called.
* `storage`: Called once per collection with the collection's name, and returns the [storage adapter](/data-persistence/) fetched items are cached in. Optional: without it, the fetched items are cached in memory and do not survive a reload.
* `id`: A logical name, handy when several adapters run side by side.
* `onError`: Called when a fetch fails.
* `registerRemoteChange`: Called once at construction. Invoke the callback it hands you whenever the remote source changed and every active query should be re-fetched — a websocket message, a server-sent event.
* `mergeItems`: How a freshly fetched item is merged with the one already held. Default is a shallow spread with the fresh item winning.
* `purgeDelay`: Milliseconds to wait after a query becomes inactive before its items are purged. `0` purges immediately. Default `10000`.

## The result is not there yet

The fetch happens after the query is registered, so the cursor serves its
neutral empty result until the answer arrives — and an empty result is a
legitimate answer, which makes the two indistinguishable. Use
[`Cursor#isLoading()`](/reference/core/cursor/):

```js
const cursor = Posts.find({ authorId: 'user1' })

effect(() => {
  if (cursor.isLoading()) return renderSpinner()
  renderPosts(cursor.fetch())
})
```

## purgeDelay

Items fetched for a query are dropped `purgeDelay` milliseconds after the last
cursor on that query goes away. The delay exists because navigating away from a
view and back again is common, and re-fetching what you had a second ago is
waste.

Raise it if your users move between views quickly. Lower it, or set it to `0`,
if holding the data costs more than fetching it again.

## Methods

### `isFetching(collectionName, selector?)`

Returns `true` while a fetch from the remote source is running for the
collection — the first fetch of a selector as well as a re-fetch. Pass a
selector to ask about that selector only.

This is a different question from
[`Cursor#isLoading()`](/reference/core/cursor/), which reports whether a query
has delivered its first result. A re-fetch keeps showing the previous result, so
the cursor stays out of its loading state while `isFetching` is `true`. Use
`isLoading()` for a spinner in place of the data and `isFetching` for a refresh
indicator next to it. The method is not reactive itself;
[`AutoFetchCollection#isFetching()`](/reference/core/autofetchcollection/) is
the reactive form.

### `onFetchStateChange(collectionName, callback)`

Calls `callback` with the selector whenever a fetch of the collection starts or
settles. Read `isFetching` inside it for the new state. Returns a function that
unsubscribes.

### `refetch(collectionName, selector?)`

Fetches selectors of the collection again, the way the callback handed to
`registerRemoteChange` does for every collection at once. Without a selector,
every selector of the collection is fetched. Only selectors whose items the
adapter currently holds are fetched — those that are observed or still waiting
for their purge — and any other selector is ignored, because nothing would ever
purge what it fetched.

The returned promise resolves once the fetched items are stored. A failed fetch
does not reject it. The failure goes to `onError`, and the collection emits
`query.error` for the queries on that selector.

```js
await dataAdapter.refetch('posts', { authorId: 'user1' })
```

## Not for synced collections

Do not add a collection backed by this adapter to a
[`SyncManager`](/reference/sync/). The adapter decides which items exist — it
writes what it fetched and purges it again — while the sync engine assumes it
owns the collection's data. `SyncManager#addCollection` rejects an
[`AutoFetchCollection`](/reference/core/autofetchcollection/) with an error. It
still accepts a plain `Collection` on this adapter, so that existing setups keep
working, but the conflict is the same.
