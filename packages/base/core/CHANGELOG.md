# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

* Updates that only `$set` top-level fields are much cheaper. Every update used to rebuild all of mingo's operator tables, even for a plain assignment. A sync writes each changed item with such an update, so a sync that changes many items at once now blocks the thread for a fraction of the time: with about 3,000 changed items and three live queries over all of them, the longest pause fell from about 300 ms to about 100 ms (Node 24, default adapter). The values are now copied deeply, so nested arrays and objects are no longer shared with the modifier either. Updates with field paths (`'a.b'`) or other operators are unchanged.

## [2.1.2] - 2026-12-24

### Changed

* The first read of a new cursor inside a reactive scope no longer compares the whole result against an empty one. Every run of a reactive scope builds new cursors, and their first `fetch()`, `count()` or `isLoading()` registers a listener that skips the initial result, so that comparison told nobody anything. The result is now adopted as the baseline directly whenever no listener wants to hear about it. On 5,000 items a reactive `find().fetch()` through a new cursor took 0.29 ms before and 0.11 ms after (Node 26, default adapter); a consumer with history-sized results read from frequently re-running scopes gains the most. Listeners that do want the initial result are told exactly as before.

## [2.1.1] - 2026-12-02

### Fixed

* Worker-backed collection readiness now waits for registration and storage setup to finish, and rejects if setup fails. Disposing a collection whose registration failed still releases its host resources. Repeated readiness checks reuse the same acknowledgment.

## [2.1.0] - 2026-12-02

### Added

* `withPlugins(collection, ...plugins)` installs collection plugins, which add methods to a collection, so that a package can extend collections without a change to core. It returns the same collection typed with the added methods, also for a collection created with an explicit item type (`new Collection<Post>(…)`). A plugin that would replace an existing member throws, and `Collection#dispose()` disposes the plugins first, while the collection is still usable. To write a plugin, implement the exported `CollectionPlugin` type. Collections without plugins behave as before.
* Operation-specific validation events on `Collection`: `validate.insert(next)`, `validate.update(next, previous, modifier)`, `validate.replace(next, previous)` and `validate.remove(previous)`. They are emitted before the write, and throwing rejects it, so inserts and updates can now follow different schemas (an update that must set `updatedAt`, for example) and removes can be validated at all. `updateMany` and `removeMany` emit them once per item and validate every item before writing any. An upsert that inserts emits `validate.insert`. The existing `validate` event is unchanged and fires first. Updates, replaces and removes read the affected items before writing only while a matching validator is registered, which costs one extra round trip with an asynchronous data adapter.
* `WorkerDataAdapterHost#connect(endpoint)` serves additional `WorkerDataAdapter`s from one host, for instance several tabs on a `SharedWorker` or several windows of an Electron app. All connections share the host's storage: a write through one of them reaches the live queries of every other, and query updates go only to the connections holding that query. The returned function disconnects the endpoint and releases its collections and queries; a collection's storage is set up once and released when its last connection is gone. The constructor now also accepts `null` instead of an endpoint, for a host that is only reached through `connect`. Existing single-endpoint setups behave as before.
* `AutoFetchDataAdapter` reports and controls its remote fetches. `isFetching(collectionName, selector?)` is `true` while a fetch of the collection (or of that selector) runs, including a re-fetch, and `onFetchStateChange(collectionName, callback)` notifies whenever one starts or settles. `refetch(collectionName, selector?)` fetches the selectors the adapter currently holds again, for one collection or one selector instead of everything at once like `registerRemoteChange`, and resolves once the items are stored. `Cursor#isLoading()` is unchanged: it still only reports whether a query has delivered its first result and stays `false` during a re-fetch.
* `AutoFetchCollection` is back, as a `Collection` backed by an `AutoFetchDataAdapter`. `new AutoFetchCollection(name, { fetchQueryItems, … })` creates an adapter for that collection alone, and `fetchQueryItems` receives just the selector; `new AutoFetchCollection(name, dataAdapter, options?)` shares an existing `AutoFetchDataAdapter`. On top of the `Collection` API it brings back `registerQuery(selector, options?)` (now also returning a release function) and `unregisterQuery`, to keep a selector fetched without observing a cursor, and adds the reactive `isFetching(selector?)` and `refetch(selector?)`. Coming from v1, `fetchQueryItems` resolves to the items instead of `{ items }`, `persistence` became `storage`, and `isLoading(selector)` maps to `find(selector).isLoading()` for the first load or `isFetching(selector)` for a refresh. An `AutoFetchCollection` cannot be added to a `SyncManager` from `@signaldb/sync`, which throws for it. `new Collection(name, new AutoFetchDataAdapter(…))` keeps working unchanged.

### Fixed

* `AutoFetchDataAdapter` now purges the items of a query that was observed again within `purgeDelay` once that query is released. Before this fix, such a query counted as observed forever, so its items were never purged and every `registerRemoteChange` notification fetched it again. A remote change also no longer re-fetches a query that is no longer observed and only waits for its purge.
* `WorkerDataAdapter` reuses each active query’s compiled selector across optimistic writes and their acknowledgments, instead of recompiling it for every item. A synthetic 4,000-record batch improved from 105 ms to 48 ms with one observed projection and from 984 ms to 231 ms with ten observed projections (five samples each); pending-write and query notification semantics are unchanged.
* `Cursor#isLoading()` no longer returns `true` again for a live query that has already delivered a result. Previously a query that settled while nothing was reading its `isLoading()` (for instance because another component observed it first) counted as loading again whenever a write or an `AutoFetchDataAdapter` re-fetch re-ran it, so a spinner flashed on every refresh. A settled query now stays settled for as long as it stays registered, whoever first asks.

## [2.0.4] - 2026-12-02

### Fixed

* Worker-backed collection batches no longer reproject and compare growing query results for every inserted record. Optimistic notifications are coalesced until that collection's batch ends; explicit reads inside the batch stay current, including nested or rejected batches. In a local MessageChannel benchmark, a 4,000-record batch into an observed projection averaged 100 ms instead of 13,536 ms; 1,000 records averaged 27 ms instead of 809 ms, over five samples each.
* Disposing a worker-backed collection now waits for its pending storage setup to finish or fail before acknowledging disposal. Initialization can no longer continue writing migrated data after disposal has completed.
* Queries consisting of `id: { $nin: [...] }` with string or numeric exclusions now build the membership set once instead of rebuilding it for every record. Other selectors and id values retain their existing matching semantics. This speeds up sync snapshot reconciliation: a local unchanged-snapshot benchmark averaged 457 ms instead of 1,312 ms for 5,000 records, and 33 ms instead of 59 ms for 1,000 records, over five samples each.

## [2.0.3] - 2026-12-01

### Fixed

* A write through `WorkerDataAdapter` that the worker refuses now rejects. Before this fix, an insert of an id that already exists resolved as if it had been written, and so did an update that would have moved an item onto a taken id. A caller that claims something exactly once by inserting its id and catching the duplicate error claimed it twice.
* Two inserts of the same id that reach the worker in one batch no longer fail together. The first is written and only the second is refused as a duplicate. Before this fix, the storage refused the whole batch, including the first insert and any unrelated insert in the same batch.
* Regular expressions in selectors now retain their patterns and flags in query cache keys. Concurrent searches with different expressions no longer reuse each other's results.
* `DefaultDataAdapter` now computes live-query cache updates once per collection batch. A 64-record batch with an active query computes one update rather than 64; explicit reads inside the batch still see current data, and repeated changes to the same ID publish its final state.

## [2.0.2] - 2026-11-10

### Fixed

* Matching a selector against many items is much faster. Before this fix, every item tested against a selector compiled the selector again, and compiling costs far more than testing an item. This applied to scans, to finding the queries a write affects, and to resolving a write locally. Now each selector is compiled once per scan. A `findOne` that has to scan 10,000 items in memory takes about 3 ms instead of 82 ms, and a scan of 1,000 items about 1 ms instead of 14 ms.
* A write through `WorkerDataAdapter` whose selector names `id` together with another condition, such as `{ id, version: { $lt: 3 } }`, is now resolved from the items with that id instead of from every item an active query holds. A hundred such writes against a query holding 1,000 items take about 26 ms instead of 750 ms. Against 4,000 items they take 80 ms instead of 4.7 s.

## [2.0.1] - 2026-11-10

### Fixed

* A write made to a persisted collection while `DefaultDataAdapter` loads it from storage is no longer lost. Before this fix, the load replaced memory with what `readAll` returned. An item inserted during the first load was missing from `find`/`findOne` until the next page reload, even though storage had it, and inserting the same id again succeeded. During a `fetchItemsFromStorage()` reload, an update was reverted and a removed item came back. Now the result of every write made during a load is applied on top of what storage returned. This holds whether or not storage already had the write, and works the same way for the legacy `persistence` option.
* A query that was registered before the `DefaultDataAdapter` finished loading the persisted items now updates once they are loaded. Until now it kept the result it had before the load — usually empty — until a later write touched a matching item, and a `findOne` or `find(...).fetch()` with the same selector and options returned that stale result even after `ready()`. A reactive query run at startup, for instance in a component that renders before the storage answers, now sees the stored items without waiting for `ready()` first.

## [2.0.0] - 2026-10-27

### BREAKING CHANGES

* `StorageAdapter.readIndex` now declares `Map<string | null, Set<I>>` instead of `Map<any, Set<I>>`. The keys always had to be `serializeValue(value)` — that is what SignalDB looks an index up with — but the type did not say so, and an adapter keying its index by the raw field value answered nothing for every non-string field and everything for a `$ne` on one. If your adapter stores raw keys, wrap them in `serializeValue` from `@signaldb/core`.
* The `insert`, `insertMany`, `updateOne`, `updateMany`, `replaceOne`, `removeOne` and `removeMany` methods on the `Collection` are now asynchronous. They resolve to what they always returned: `insert` to the new item's id, `insertMany` to the new ids, `updateOne`, `replaceOne` and `removeOne` to `0` or `1`, and `updateMany` and `removeMany` to the number of items they touched. Await them — a rejected write that nobody awaits, a failed validation for instance, surfaces as an unhandled rejection instead of reaching your error handling.
* The `createMemoryAdapter` method and `MemoryAdapter` type were removed.
* The `memory` option for a `Collection` was removed.
* The `AutoFetchCollection` was removed. Use the `AutoFetchDataAdapter` instead.
* `Collection#resetData()` was removed without replacement. To reload a collection from storage, dispose it and create it again.
* `isLoading()` on the `Collection` no longer describes the initial load. It is initially `false` and is `true` only while a `find(…, { async: true })` query (`isPulling()`) or a write (`isPushing()`) is running. Code that waited for `isLoading()` to turn `false` before showing data should use `ready()` / `isReady()` for the collection, or `Cursor#isLoading()` for a single query.
* Indices on a `Collection` are now specified as an array of strings instead of using `IndexProvider` or `LowLevelIndexProvider` instances.
* `PersistenceAdapter` was renamed to `StorageAdapter` and the signature was changed in a non backward compatible way.
* The error messages that named the old concept were renamed with it: `No persistence adapter for collection <name>` is now `No storage adapter for collection <name>`, and the `console.error` for a failed background write says `Error during storage operation in collection <name>`. If you match on either string — in a test, a log filter, or an error reporter's grouping rule — update it.
* The `createPersistenceAdapter` method was renamed to `createStorageAdapter`.
* The `LoadResponse` type is no longer exported from `@signaldb/core`. It described the shape a `PersistenceAdapter` loaded, which the new `StorageAdapter` does not have. `@signaldb/sync` still uses a type of that name for what a `pull` resolves to, but does not export it either — if you were naming it explicitly, infer it from the `SyncManager` options instead.
* The `combinePersistenceAdapters` method was removed.
* All persistence events on the `Collection` were removed.
* Exports for `createIndexProvider` and `createIndex` were removed. Specify indices as strings instead.
* `.isReady()` method on `Collection` was renamed to `.ready()`. A new reactive `.isReady` method was added to check if the collection is ready in a reactive way.
* Observing a query now reports the *minimal* set of `movedBefore` events for a reordering. In v1, every item whose neighbouring item had changed was reported as moved, so moving a single item could produce a `movedBefore` for several of them. Applying the reported moves still produces the same order, but consumers that count `movedBefore` calls, or that rely on being notified about items which did not themselves move, will now see fewer events.

### Added

* Introduced support to use a `DataAdapter` with a `Collection` to handle data operations in a more structured way.
* Added `DefaultDataAdapter` which provides a basic and backward compatible implementation of the `DataAdapter` interface.
* Added `AsyncDataAdapter` which provides an asynchronous implementation of the `DataAdapter` interface.
* Added `WorkerDataAdapter` and `WorkerDataAdapterHost` which provides a `DataAdapter` implementation that runs in a web worker.
* Added `isBatchOperationInProgress` method to `Collection` to check if a batch operation is currently in progress.
* Added the previous state (before the update) as an argument to `'changed'` event handlers on the `Collection` and to the `changed` callback of `observeChanges`. This provides additional information to handlers, enabling e.g. history functionality (thanks @robot-controller!)
* The write methods of a `CollectionBackend` — `updateOne`, `updateMany` and `replaceOne` — may now resolve to `{ items, previousItems }` instead of a plain array, which is what lets the `'changed'` event report the previous state. Returning a plain array is still valid, so a custom adapter keeps working unchanged; the event then omits its third argument. All adapters shipped with SignalDB report the previous state, which grows a `WorkerDataAdapter` write response by the size of the items the write changed.
* The callback passed to `onQueryStateChange` on a `CollectionBackend` may now receive a second argument describing how the query result changed. Existing callbacks are unaffected — the argument is only passed when the adapter can produce it, and adapters that cannot simply omit it.
* `CollectionBackend`, `QueryOptions`, `StateChangeCallback`, `WriteResult`, `DetailedWriteResult` and `QueryDelta` are now exported, so a custom `DataAdapter` can name the types it has to implement. `WorkerDataAdapterEndpoint` and `WorkerDataAdapterHostEndpoint` describe what the two halves of the worker adapter need from a `Worker`, so anything with the same shape — a `MessagePort`, a test stub — can take its place.
* Queries can be run asynchronously: `find(selector, { async: true })` returns a cursor whose `fetch()`, `count()`, `map()` and `forEach()` resolve to their result instead of returning it. The types follow the option, so a synchronous cursor is still synchronous. This is what makes the `AsyncDataAdapter`, the `WorkerDataAdapter` and the `AutoFetchDataAdapter` usable — they cannot answer a query on the spot. `AnyFindOptions`, `AsyncFindOptions` and `SyncFindOptions` are exported for naming the two forms.
* A `StorageAdapter` may implement an optional `query` method that answers a whole query — selector, sort, window and projection — as far as its backend can, and reports what it applied; SignalDB applies the rest. It lets a backend that can read less than everything answer a bounded query without reading the whole collection first. It is consulted by the `AsyncDataAdapter`, the `AutoFetchDataAdapter` and the `WorkerDataAdapterHost`; adapters without it keep working unchanged. `StorageQuery` and `StorageQueryAnswer` are exported for implementing it.
* Added `Cursor.isLoading()`, which reports whether the query behind a cursor has produced an outcome yet. A query that has not been answered publishes a *neutral* result — an empty array, a zero — and that is indistinguishable from a real one, because empty is a legitimate answer. This is the only way to tell the two apart, and it matters as soon as you use an adapter that does not answer on the spot.
* Added `Cursor.applyDelta(delta)`, which brings a cursor up to date from a description of what changed rather than by re-running its query, falling back to `requery()` when the delta does not fit. For integrations that receive deltas from a data adapter themselves.
* Added a new `query.error` event on the `Collection`. A query backing a live cursor that fails keeps serving its neutral empty result, which a consumer cannot distinguish from "no data" — this event is how you find out.
* `serializeValue`, `get`, `reactiveOrAsync` and `unwrap` are now exported. `serializeValue` is the one a custom `StorageAdapter` needs: it produces the keys `readIndex` is looked up with.
* `QueryStateAccessor` is exported, for supplying a `Cursor` with the query state it reports through `isLoading()`.
* `Collection.batch` accepts the collections to batch: `Collection.batch([a, b], () => …)`. Without them it still batches every collection in the process, which defers every live query everywhere until the batch ends — fine for a few writes belonging to one event, and harmful around a loop whose length is data-dependent.
* Added `Collection.reportLargeQueries(rows)`, which reports each live query holding more than `rows` rows once, together with the stack that registered it. `enableDebugMode()` switches it on at 500 rows. A reactive query registered from a long-lived place keeps its cost for the lifetime of the application, and there is otherwise nothing to see: the query works, and its price only shows up as an application that has grown slow.
* A `transformAll` can now read related data the same way its query is read. An asynchronous read (`{ async: true }`) calls it with `{ async: true }` as a third argument and awaits a promise returned for it, so a `transformAll` built with `reactiveOrAsync` reads related collections reactively inside a reactive scope and with `{ async: true }` — not reactively, but waiting for the real data — everywhere else. A plain `transformAll` that returns the items keeps working unchanged; one that returns a promise for a synchronous read now throws instead of handing the promise to the cursor.

### Changed

* A write is now propagated to live queries as a description of what changed, instead of by re-running each affected query and comparing its new result against the previous one. A write that touches one item costs the size of that change rather than the size of every result on screen.
* `WorkerDataAdapterHost` sends the full result only the first time a query is answered; every update after that carries just the change. Editing one field of one row no longer serialises the entire result set across the worker boundary.
* `WorkerDataAdapter` answers `isReady()` from the promise it already started when the collection registered, instead of asking the worker again every time. Readiness happens once and never goes back, but each question used to cost a round trip — and callers ask often: a helper awaiting `ready()` before touching each record turned a thousand-record sync into a thousand extra messages.
* `DefaultDataAdapter`, `AsyncDataAdapter` and `WorkerDataAdapterHost` bring a query's result up to date from its previous result where they can, instead of reading the whole collection back from storage on every write. Queries using `limit` or `skip`, and projected queries that are also sorted, still re-execute, because their previous result cannot answer the change on its own.
* `WorkerDataAdapter` routes every worker message through a single listener instead of adding one per query and per pending request. Previously each incoming message was offered to every listener in turn, and each of them re-serialised its own selector to decide the message was not for it.
* A write that leaves a query's result unchanged no longer notifies that query's observers at all, and no longer produces a message across the worker boundary.
* `WorkerDataAdapter` no longer shows a write before the worker confirms it when the item it modifies is known only through a projected query. Applying a modifier to a projected item produces something that is not the item, and a selector naming a projected-away field would no longer match it. The write itself is unaffected; it simply becomes visible when the worker answers rather than immediately.
* `updateOne`, `updateMany` and `replaceOne` no longer read the items back from the data layer before writing them. The write's own answer says what changed, and an empty answer is what turns an upsert into an insert. The read still happens when something is listening for `validate`, so a validator can still inspect an item — and refuse the write — before it happens.
* `changed` is no longer emitted for a write that matched nothing. It previously was, whenever the item had still existed at the moment it was read back.
* A query with a `limit` is now brought up to date from its own window where the window allows it, instead of always being re-executed against the store. A window losing one of its items still needs the store, because what fills the gap is something the window has never held.
* Reading a query that is already observed — `fetch()`, `count()`, `isLoading()` and the other reactive cursor methods inside a reactive scope — no longer re-runs the query and compares its whole result with the previous one. Every render of a component showing a live list paid that comparison, although the observer already holds the current result; a read now only hands over the result and registers its dependency. Measured on a live query holding 5000 items, a read on a collection with `transformAll` (which hands out fresh objects every time) drops from about 8 ms to about 3 ms; on a collection without one the comparison was already cheap and the read costs the same as before.
* `mingo` is now required at `^7.2.4` instead of `^7.1.1`. An application that pins an older `mingo` 7 has to update it, or it ends up with a second copy in its bundle.

### Fixed

* An observation without callbacks — `cursor.observeChanges({})`, used to keep a query live — now keeps it live until it is stopped. It did not count as observing, so the first reactive read of the same cursor that ended took the shared observer down with it and unregistered the query; a cursor waiting on `isLoading()` could then never settle. Calling the returned stop function twice is now harmless as well.
* A synchronous read outside of a reactive scope on a collection with a reactivity adapter no longer registers a dependency. Nothing would ever have disposed it, so every such read left a live query behind for the rest of the session in addition to printing the `Cursor.depend()` warning. The read still warns; it now behaves as it did before the warning was introduced.
* `Cursor#isLoading()` on a collection whose `transformAll` reads other collections stays `true` until the queries `transformAll` made have been answered too. With an asynchronous data adapter behind the related collection it used to report the list as loaded while the data it is enriched with was still missing — an author shown as absent rather than as loading. Like the query's own state it is latched: a later write that makes `transformAll` read something new does not send a loaded list back into loading.
* A `transformAll` that reads another collection no longer leaves a dependency behind when its query is brought up to date after a write. That update runs outside of any reactive scope, so each read of the other collection used to register a live query there that was never released — one more for every write — and printed the `Cursor.depend()` warning. Reads made by a `transformAll` outside of a reactive scope now register nothing; inside one they stay reactive as before.
* `insertMany` resolves to the ids in the order of the items passed to it. They were collected as the individual inserts completed, so with a storage adapter that answers out of order the ids did not line up with the items.
* `removeOne` emits `removed` only when it removed an item. A `removeOne` that matched nothing emitted `removed` with `undefined`, which a listener reading the item's fields crashed on.
* A listener registered with `once` can be removed with `off` before it fires. `once` registered a wrapper, so `off` with the original listener did nothing and the listener still ran.
* `ready()` rejects, and `isReady()` stays `false`, when the `DefaultDataAdapter` cannot set up a collection's storage adapter or load its stored items. The error was only passed to `onError` (or logged), and `ready()` resolved as if the stored data had been loaded. If you await `ready()`, handle its rejection; the collection keeps working in memory.
* Disposing one collection of a `WorkerDataAdapter` no longer ends the adapter for all of them. It terminated the worker and rejected every call of the other collections with `WorkerDataAdapter is disposed`; now only that collection is unregistered, and the worker is terminated once the last collection is disposed.
* The `AutoFetchDataAdapter` answers a query on a newly observed selector only after the first fetch for it has settled. It answered from the local cache at once, so `isLoading()` turned `false` and an `{ async: true }` read resolved — usually to an empty list — before the remote items had arrived, and an application could not tell that list from a real answer. If the first fetch fails, the query now settles as failed instead of with the cached items.
* The `AutoFetchDataAdapter` purges the items a selector fetched once its last observer is gone, also after `registerRemoteChange` fetched them again. Every refetch counted the items once more, while a purge released them once, so they were never removed.
* The `AutoFetchDataAdapter` works without a `storage` option, caching the fetched items in memory. Every operation failed with `No storage adapter for collection <name>` instead, although the option is optional. A `fetchQueryItems` that does not resolve to an array is reported as `fetchQueryItems must resolve to an array of items`; the message used to ask for the `{ items }` object of an earlier version.
* `observeChanges` passes the field, its old value and its new value to `changedField`, as `ObserveCallbacks` declares. It only passed the item and the field name — and ran the collection's `transform` on the field name, so with a `transform` the second argument was not even the field name.
* A query combining an indexed field with an `$or` no longer returns documents that do not match it. The `$or` branches were unioned with the ids the rest of the selector had already narrowed down to, rather than intersected with them, and the optimized selector came back empty — so nothing filtered the surplus out again. `find({ status: 'open', $or: [{ tag: 'a' }, { tag: 'b' }] })` returned every indexed document instead of those satisfying both halves. Only queries whose fields are all indexed were affected, so indexing more made it more likely, not less.
* No data adapter reads a whole collection out of storage any more to answer a query that selects several ids at once. `{ id: { $in: [...] } }` is now resolved through the storage adapter's `readIds`, like a single scalar `id` always was, so the query costs the ids it asks for instead of the size of the collection. **This applies to every `insert`**, which checks for existing ids exactly that way — inserting one item into a collection of 2,000 used to read all 2,000 back first. An application reported both: a ledger lookup and each of its writes taking seconds as its history grew. `DefaultDataAdapter`, `AsyncDataAdapter` and `AutoFetchDataAdapter` had the same restriction and were fixed with it.
* Fixed a bug in `WorkerDataAdapter` where a query going back to the `'active'` state discarded the result it was holding, leaving readers of that query with nothing to show until the recomputation landed.
* Fixed a bug in `WorkerDataAdapter` where a query using `fields` returned an empty result for as long as any write was in flight. Its stored items are projected, and they were being matched against the selector again — which no field the projection had dropped could satisfy.
* Fixed `WorkerDataAdapter` letting a failed `registerCollection`, `registerQuery` or `unregisterQuery` escape as an uncaught promise rejection — which a disposed collection produced every time a cursor was cleaned up after it. A query the worker cannot register is now published as failed, so it reaches the collection's `query.error` event instead of waiting forever on an empty result.

## [1.8.1] - 2026-03-17

### Fixed

* Filter out gone items when getting items from index. This fixes a bug where items that were removed from the collection but were still present in the index and lead to an exception when trying to get the item from the collection.

## [1.8.0] - 2026-03-13

### Added

* Introduced the `transformAll` option when creating a `Collection`. This allows you to define a function that transform items after they are retrieved from persistence, enabling the integration of data from other collections or external sources (thanks @signalize!)
* Added `Collection.resetData()` to clear in-memory state and reload data from the persistence adapter.

### Fixed

* Fixed a race condition in SyncManager.dispose() that could cause unhandled "Collection is disposed" errors during organization/context switches while sync operations were still in flight (thanks @shajan-journal!)

## [1.7.2] - 2026-01-07

### Changed

* Upgraded mingo dependency to v7

## [1.7.1] - 2025-08-25

### Fixed

* Fixed index info for `$or` queries with mixed indexed and non-indexed fields

## [1.7.0] - 2025-07-08

### Added

* Type safety for modifiers in `updateOne`, `updateMany`, and `replaceOne` methods

### Fixed

* Fixed a bug where nested array parts where not resolved correctly
* Removed non-working `$text` operator from query selector type
* Fixed function signature for `$where` operator

## [1.6.0] - 2025-05-12

### Added

* Introduced `primaryKeyGenerator`. A function that generates a unique ID for the item. If not provided, a default generator will be used (thanks @signalize!)

### Fixed

* Improve performance of checking id index
* Export `Cursor` type

### Changed

* Leverage null and undefined values for indexing

## [1.5.4] - 2025-05-02

### Fixed

* Fixed a bug where the index wasn't filtered correctly when it was outdated

## [1.5.3] - 2025-05-02

### Changed

* deep clone items before modifying them

## [1.5.2] - 2025-04-04

### Changed

* Export `DotNotation` and `GetType` types (thanks @maxfriedmann!)

## [1.5.1] - 2025-04-01

### Fixed

* Add missing scope check for internal signals

## [1.5.0] - 2025-03-26

### Added

* Introduce `validation` event to allow schema validation of items in collections.

## [1.4.0] - 2025-03-19

### Added

* Implemented `{ upsert: true }` option for `updateOne` and `updateMany` methods.
* Implemented `replaceOne` method.

### Changed

* Check for already existing ids in `updateMany`

### Fixed

* Fixed checking for existing ids in `updateOne` and `updateMany`. There was a bug that made it impossible to update the id of an item.

## [1.3.1] - 2025-02-19

### Changed

* Improved index query performance

## [1.3.0] - 2025-02-18

### Added

* Implement exclusion of specific items when querying indices (when a selector contains `$nin` or `$ne`)

### Fixed

* Emit `getItems` event on collections regardless of an index hit

### Removed

* Removed auto-loading of developer tools and moved the loading to the `@signaldb/devtools` package. To load the developer tools, you now need to import `@signaldb/devtools` somewhere in your frontend code. Make sure that it doesn't get imported when running your code in production mode.

## [1.2.4] - 2025-02-17

### Changed

* Improved type checking of selectors

## [1.2.3] - 2025-02-11

### Changed

* Replace EventTarget-based emitter with a native implementation (thanks @Jordan-Mysten)

## [1.2.2] - 2025-02-03

### Fixed

* Fixed check if `@signaldb/devtools` package is available for some environments (addition to [#1359](https://github.com/maxnowack/signaldb/issues/1359))

## [1.2.1] - 2025-02-01

### Fixed

* Fixed a bug where the build environment was complaining about missing `@signaldb/devtools` package ([#1359](https://github.com/maxnowack/signaldb/issues/1359))

### Added

* Enabled type checking in query selectors

## [1.2.0] - 2025-01-13

### Added

* `isReady` method on `Collection` to wait for the collection to be ready

### Changed

* Don't load developer tools automatically in production (thanks @lorof)

## [1.1.0] - 2025-01-10

### Added

* Support for @signaldb/devtools
* Allow specifying a name for a collection
* Added `Collections.onCreation` method to listen for collection creation
* Added `Collections.onDispose` method to listen for collection disposal
* Added `Collections.getCollections` method to get all collections

### Changed
* Switched from native EventEmitter to custom class that is based on EventTarget
* Remove all listeners when disposing a collection

## [1.0.0] - 2024-12-16

### Added

* Added JSDoc comments to all public APIs
* Added method to globally configure field tracking
* Added method for configuring field tracking on a collection
* Allow configuring field tracking in collection options

### Removed

* BREAKING: `createLocalStorageAdapter` was moved to `@signaldb/localstorage`
* BREAKING: `createOPFSAdapter` was moved to `@signaldb/opfs`
* BREAKING: `createFilesystemAdapter` was moved to `@signaldb/fs`
* BREAKING: `PersistentCollection` was removed entirely
* BREAKING: `SyncManager` was moved to `@signaldb/sync`
* BREAKING: `ReplicatedCollection` was removed entirely
* BREAKING: `options` parameter was removed from `combinePersistenceAdapters`
* BREAKING: support for old `IndexProviders` was removed
