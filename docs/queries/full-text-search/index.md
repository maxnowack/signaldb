---
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/queries/full-text-search/
- - meta
  - name: og:type
    content: article
- - meta
  - name: og:url
    content: https://signaldb.js.org/queries/full-text-search/
- - meta
  - name: og:title
    content: Full-Text Search | SignalDB
- - meta
  - name: og:description
    content: Learn how to add full-text and fuzzy search to SignalDB with a search library of your choice, keep its index in sync with a collection, and combine search results with reactive queries.
- - meta
  - name: description
    content: Learn how to add full-text and fuzzy search to SignalDB with a search library of your choice, keep its index in sync with a collection, and combine search results with reactive queries.
- - meta
  - name: keywords
    content: full-text search, fuzzy search, search index, FlexSearch, MiniSearch, uFuzzy, SignalDB, collection events, reactive search, local-first, offline search
---
# Full-Text Search

SignalDB selectors match values exactly. A `$regex` can find a word inside a field, but it scans every item, ranks nothing and does not forgive a typo. Full-text and fuzzy search are the job of a dedicated search library, and SignalDB deliberately does not ship one. You pick the library that suits your data, and this guide shows how to keep it in step with a collection.

The pattern works with any library that can add a document under an id, remove it by id and return the ids that match a search term. The examples use [FlexSearch](https://github.com/nextapps-de/flexsearch), [MiniSearch](https://github.com/lucaong/minisearch) and [uFuzzy](https://github.com/leeoniya/uFuzzy), but nothing in the pattern depends on them.

## How it fits together

* The collection stays the source of truth. The search index is a derived copy that holds only the text you search and the id of the item it came from.
* The index is built once from the collection's items and then kept current through the collection's [events](/queries/#collection-events).
* A search asks the index for ids in order of relevance, and a reactive query turns those ids into items.

## The search index

Every library has its own API, so the rest of this guide talks to a small object with three functions. Wrapping a library in it takes a few lines, as shown [below](#choosing-a-library).

```js
const index = {
  add: item => {},               // index an item under item.id
  remove: id => {},              // forget an id, and ignore one that is not indexed
  search: (term, limit) => [],   // matching ids, most relevant first
}
```

## Keeping the index in sync

`syncSearchIndex` builds the index from the collection and then follows every insert, update and removal.

```js
export function syncSearchIndex(collection, index, { fields, onUpdate } = {}) {
  let building = true
  const touchedDuringBuild = new Set()
  const touch = (id) => {
    if (building) touchedDuringBuild.add(id)
  }

  const onAdded = (item) => {
    touch(item.id)
    index.add(item)
    onUpdate?.()
  }
  const onChanged = (item, modifier, previousItem) => {
    const previousId = previousItem?.id ?? item.id
    touch(previousId)
    touch(item.id)
    index.remove(previousId)
    index.add(item)
    onUpdate?.()
  }
  const onRemoved = (item) => {
    touch(item.id)
    index.remove(item.id)
    onUpdate?.()
  }

  collection.on('added', onAdded)
  collection.on('changed', onChanged)
  collection.on('removed', onRemoved)

  const ready = (async () => {
    await collection.ready()
    const items = await collection.find({}, { async: true, fields }).fetch()
    for (const item of items) {
      if (!touchedDuringBuild.has(item.id)) index.add(item)
    }
    building = false
    touchedDuringBuild.clear()
    onUpdate?.()
  })()

  const stop = () => {
    collection.off('added', onAdded)
    collection.off('changed', onChanged)
    collection.off('removed', onRemoved)
  }

  return { ready, stop }
}
```

```js
const index = createMiniSearchIndex() // or any other index, see below
const search = syncSearchIndex(Posts, index, {
  fields: { title: 1, body: 1 },
})

await search.ready
```

A few details carry the weight here.

* **The listeners are registered before the items are read.** A write that lands while the initial read is in flight is reported through an event, so nothing falls into the gap between reading and listening.
* **An event wins over the initial read.** The read may have started before such a write and return the item as it was. Every id an event touched during the build is therefore skipped when the read comes back, because the event already put the newer state into the index.
* **An update is a removal followed by an addition.** Not every library can update a document in place, and `replaceOne` can give an item a new id. The `changed` event carries the item as it was before as its third argument, so the old id can be removed. All data adapters shipped with SignalDB report it; for a custom adapter that does not, the sketch falls back to the current id.
* **`fields` projects the initial read** to the fields you search. `id` is always included. The items from events are complete, which does not matter as long as `index.add` reads only the fields it needs.
* **Writes synced from a server are covered.** `@signaldb/sync` applies remote changes through the collection's own methods, so they fire the same events as local writes.

Call `stop()` when the index is no longer needed, for example when the collection is disposed.

::: tip Collections with a `transform`
The events carry items as they are stored, while `find()` returns them with the collection's `transform` applied. If your collection has one, make sure `index.add` works with both, for example by reading only plain stored fields.
:::

## Searching

The index answers with ids. A query with `$in` turns them into items, and sorting by the position in the search result restores the relevance order that `$in` does not keep.

```js
const searchVersion = signal(0) // a signal from your reactivity library; method names vary

const search = syncSearchIndex(Posts, index, {
  fields: { title: 1, body: 1 },
  onUpdate: () => searchVersion.set(searchVersion.peek() + 1),
})

function searchPosts(term, limit = 50) {
  searchVersion.get() // rerun the search whenever the index changed
  const ids = index.search(term, limit)
  const rank = new Map(ids.map((id, position) => [id, position]))
  return Posts.find({ id: { $in: ids } })
    .fetch()
    .sort((a, b) => rank.get(a.id) - rank.get(b.id))
}

effect(() => {
  render(searchPosts(searchTerm.get()))
})
```

The search index is not reactive, which is what `searchVersion` makes up for. The query alone would rerun when an item it already found changes, but not when an insert or an update makes a new item match. Bumping a signal from `onUpdate` reruns the whole search instead. `onUpdate` fires once per changed item, so if your reactivity library does not coalesce several updates within one tick, debounce it.

Keep `limit` small. The ids end up in a selector, and nobody reads the ten-thousandth hit of a search anyway.

With an adapter that answers asynchronously, a new set of ids produces a query that has not been answered yet, and its cursor returns an empty list until it has. Read `isLoading()` on the cursor to tell that apart from a search without hits, as described in [Queries that are not answered immediately](/queries/#queries-that-are-not-answered-immediately).

Outside a reactive scope, run the same steps with `{ async: true }` and await the result.

```js
const ids = index.search('offline', 20)
const rank = new Map(ids.map((id, position) => [id, position]))
const posts = (await Posts.find({ id: { $in: ids } }, { async: true }).fetch())
  .sort((a, b) => rank.get(a.id) - rank.get(b.id))
```

## Choosing a library

Each of these wrappers implements the three functions from above for one library. The FlexSearch and MiniSearch wrappers index a post's `title` and `body`, the uFuzzy one only its `title`.

### FlexSearch

[FlexSearch](https://github.com/nextapps-de/flexsearch) is built for speed and large amounts of text. An `Index` stores no documents, only the ids it maps the text to.

```js
import { Index } from 'flexsearch'

export function createFlexSearchIndex() {
  const index = new Index({ tokenize: 'forward' })
  return {
    add: post => index.add(post.id, `${post.title} ${post.body}`),
    remove: id => index.remove(id),
    search: (term, limit) => index.search(term, { limit }),
  }
}
```

`tokenize: 'forward'` matches the beginning of words, so a search finds results while the user is still typing. FlexSearch's encoder options decide how forgiving it is with spelling.

### MiniSearch

[MiniSearch](https://github.com/lucaong/minisearch) has a small API with fuzzy and prefix matching built in, and it ranks its results.

```js
import MiniSearch from 'minisearch'

export function createMiniSearchIndex() {
  const miniSearch = new MiniSearch({
    fields: ['title', 'body'],
    searchOptions: { prefix: true, fuzzy: 0.2 },
  })
  return {
    add: post => miniSearch.add(post),
    remove: (id) => {
      if (miniSearch.has(id)) miniSearch.discard(id)
    },
    search: (term, limit) => miniSearch.search(term)
      .slice(0, limit)
      .map(result => result.id),
  }
}
```

MiniSearch reads `fields` from the item and uses its `id` field by default. It throws when asked to discard an id it does not know, which is why `remove` checks with `has()` first.

### uFuzzy

[uFuzzy](https://github.com/leeoniya/uFuzzy) keeps no index at all. It searches a plain array of strings, which suits short text such as titles, names or file paths. The wrapper keeps that array and the matching ids side by side.

```js
import uFuzzy from '@leeoniya/ufuzzy'

export function createUFuzzyIndex() {
  const fuzzy = new uFuzzy()
  const ids = []
  const haystack = []
  const positions = new Map()
  return {
    add: (post) => {
      positions.set(post.id, ids.length)
      ids.push(post.id)
      haystack.push(post.title)
    },
    remove: (id) => {
      const position = positions.get(id)
      if (position === undefined) return
      const last = ids.length - 1
      ids[position] = ids[last]
      haystack[position] = haystack[last]
      positions.set(ids[position], position)
      positions.delete(id)
      ids.pop()
      haystack.pop()
    },
    search: (term, limit) => {
      const [matches, info, order] = fuzzy.search(haystack, term)
      if (!matches) return []
      const ranked = order ? order.map(position => info.idx[position]) : matches
      return ranked.slice(0, limit).map(position => ids[position])
    },
  }
}
```

`remove` moves the last entry into the freed slot, so removing an item costs the same no matter how many there are. uFuzzy only ranks a result set that is small enough, up to 1000 matches unless you pass a different `infoThresh` to `search()`. For a larger one, `order` is `null` and the matches come back in array order. Since every search scans the whole array, its cost grows with the number of items, while the libraries above look terms up in an index.

## With the other data adapters

The pattern works unchanged with every [data adapter](/data-adapters/). The events are emitted by the `Collection` itself, on the thread the collection lives on, once the data layer has confirmed a write. What differs is what the initial read costs and what the index can see.

* **`DefaultDataAdapter`** holds every item in memory, so the initial read only copies them.
* **`AsyncDataAdapter`** keeps the items in storage, so the initial read loads every item from there once. Afterwards the index lives in memory even though the collection does not. That is the price of searching text that is not in memory, and it is why the [projection](/queries/#projection) to the searched fields matters.
* **`WorkerDataAdapter`** answers the initial read in the worker and sends the result to the main thread, where it is deserialized. The projection is applied inside the worker, so only the searched fields cross the boundary. The search index itself lives on the main thread with this pattern. If searching is expensive enough to cost frames, run the search library in a worker of its own. FlexSearch, for example, has a worker mode.

With `WorkerDataAdapter`, a write shows up in live queries optimistically before the worker confirms it, but its event fires only after the confirmation. The search index trails the rest of the UI by one round trip to the worker.

### What the events do not see

The events describe the writes made through this collection. The index misses every change that reaches the data some other way.

* another `Collection` writing to the same storage, such as one in another browser tab or in another process,
* code that changes the storage directly, bypassing SignalDB,
* a reload of the items from storage, for example through `DefaultDataAdapter#fetchItemsFromStorage()`.

If your application has one of these, rebuild the index when it happens. Call `stop()`, create a new index and call `syncSearchIndex` again.

## Large collections

An external index duplicates the text it searches. Keep it to the fields people actually search, and let the library store ids rather than whole documents. FlexSearch's `Index` and MiniSearch without `storeFields` do that already.

The initial build is the expensive part. It reads every item and indexes it on the main thread, and with tens of thousands of items that blocks input for a noticeable time. Index in chunks and yield between them, so the page stays responsive while the index fills up.

```js
const items = await collection.find({}, { async: true, fields }).fetch()
for (const [position, item] of items.entries()) {
  if (!touchedDuringBuild.has(item.id)) index.add(item)
  if (position % 1000 === 999) await new Promise(resolve => setTimeout(resolve))
}
```

The events keep arriving while the build yields, and the ids they touch are still skipped, so this replaces the loop in `syncSearchIndex` without further changes.

Reading the items in pages with `skip` and `limit` does not make the read cheaper. The storage adapters shipped with SignalDB narrow a query by its selector and apply sorting and windowing afterwards, so every page reads the whole store again. Read once with a projection, and save the result of the work instead, as described next.

## Persisting the index

Rebuilding the index on every start reads the whole collection every time. Most search libraries can serialize their index, which turns that into a single load.

* MiniSearch serializes with `JSON.stringify(miniSearch)` and restores with `MiniSearch.loadJSON(json, options)`.
* FlexSearch exports its index in parts with `index.export(callback)` and restores each part with `index.import(key, data)`. It can also keep its index in IndexedDB directly.
* uFuzzy has no index to save. Rebuilding its string array is the whole build.

Store the snapshot wherever suits you, for example in IndexedDB or the [origin private file system](/reference/opfs/). Save it after updates, debounced, and when the page is hidden.

A saved index is a cache, and it can be older than the data. The application may have closed between a write and the next save, and every change from the [previous section](#what-the-events-do-not-see) bypasses it as well. Two approaches handle that.

* **Trust the snapshot** when every write goes through this collection in this tab and you save before the page is hidden. Load it and keep only the event listeners of `syncSearchIndex`, without its initial read.
* **Use the snapshot as a head start** otherwise. Load it so that search works immediately, then build a fresh index in the background with `syncSearchIndex` and swap it in once its `ready` resolves.

Either way, put a version into the storage key and change it when you change what gets indexed. An old snapshot then gets rebuilt instead of answering searches with fields that are no longer there.
