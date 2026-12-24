# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.1] - 2026-12-24

### Fixed

* A sync only writes the items that differ from what the collection holds. Before, it replaced every item after every sync, changed or not, and each replacement was a write of its own: a collection of 3,000 unchanged items meant 3,000 storage writes after each app start, and a local change waited behind them before a query showed it. Syncing 5,000 unchanged items in memory went from 108 ms to 10 ms (five samples); with a persistent storage the saving is one write per unchanged item. Collections with a `transform` or `transformAll` are still written completely, because a transform can hide a difference from the sync manager.
* A local change of an item is no longer lost when a sync writes the same item before the storage has confirmed the local write. The sync used to recognize its own writes by the item's id, so it took the local change for the one it had just made and never pushed it. With a storage that writes one after the other, such as SQLite, this could hit any change made while a sync was applying its data, typically right after the app started.
* `dispose()` now runs the cleanup function that `registerRemoteChange` returned for each collection, as `pauseSync`, `pauseAll` and `removeCollection` already did. Before, a WebSocket subscription or polling interval registered there kept running after `dispose()`; you no longer need to call `pauseAll()` first. A cleanup that throws is reported to `onError` and doesn't keep the other cleanups from running.

## [2.1.0] - 2026-12-02

### Added

* Multi-tab support: a `SyncManager` created with the new `coordinator` option (from `createSyncCoordinator(name)`) syncs once per browser instead of once per tab. Every instance — tab, window or worker — still records its own writes, but only one elected instance pulls, pushes and calls `registerRemoteChange`, so a WebSocket notification causes one pull, not one per open tab. The pending changes, snapshots and sync operations are shared through the `dataAdapter`, which therefore has to be one that all instances share, such as a `WorkerDataAdapter` on a `SharedWorker`; the constructor throws without one. Create the synced collections with `coordinator.wrap(dataAdapter)`: their writes then wait while the elected instance applies pulled data, so pulled data never overwrites a write of another instance, not even for a moment. When the elected instance goes away, another instance takes over, pushes what is pending and pulls once to catch up. Without the option, nothing changes.
* `isLeader()` tells whether this `SyncManager` is the one that talks to the server. It is reactive, and always `true` without a `coordinator`.
* `sync()`, `syncAll()` and `pushChanges()` on an instance that is not elected ask the elected instance to sync and resolve once it has, or reject with its error.

### Fixed

* `addCollection` throws when the collection is already synced under another name or by another `SyncManager` that hasn't been disposed. Both registrations used to treat each other's pulled data as local changes, so `pull` and `push` ran in an endless loop — typically after hot module replacement or a component re-creating its `SyncManager`. If you create a `SyncManager` dynamically, call `dispose()` on the old one (or `removeCollection(name)`) before adding the same collection again.
* `addCollection` throws for an `AutoFetchCollection`. Its adapter stores what it fetched and purges it again without writes on the collection, so the sync engine never sees those items and can later lose the ones it pulled. Sync such data through a collection backed by a `DefaultDataAdapter` or an `AsyncDataAdapter`. A plain `Collection` on an `AutoFetchDataAdapter` is still accepted, so existing setups keep working, but it has the same conflict and is not recommended.
* Applying a large remote snapshot no longer repeatedly scans and copies all pending remote changes on the main thread. Remote notification bookkeeping now scales with the number of changed records, including with asynchronous and worker adapters. A synthetic 5,000-record async sync benchmark improved from 313 ms to 31 ms (five samples).
* Remote changes passed to the `registerRemoteChange` callback as `{ changes }` before the collection's first sync has finished no longer replace the collection with just those changed items. Without a snapshot there is nothing to apply a delta to, so the sync manager now discards it and calls `pull` for the full data set instead (with no `lastFinishedSyncStart`, so return `{ items }` in that case). This happened right after every app start when the sync manager's own collections are kept in memory. Every item in `changes.added` and `changes.modified` must still be the complete item; a partial item (e.g. ElectricSQL sending only the changed columns) loses its other fields.
* A later local deletion is no longer silently suppressed after the same ID was previously deleted remotely and recreated locally. Remote deletion markers are now consumed when their notification arrives.
* Items that a sync removes because they are missing from the pulled data are no longer recorded as local deletions. Before this fix, such a removal was stored as a pending change and scheduled a push for an item the server never had. If another writer had just created the item and its own change was not stored yet, that push could delete it on the server.

## [2.0.1] - 2026-12-01

### Fixed

* A local change made while a sync was running is no longer overwritten by that sync's pulled data. When the server returned an item with any other field changed, the item briefly showed its old values until the next sync pushed the change; the change now stays applied on top of the pulled data.

## [2.0.0] - 2026-10-27

### BREAKING CHANGES

* Removed compatibility with `@signaldb/core` versions below `2.0.0`
* Removed `persistenceAdapter` option from `SyncManager` constructor options. Use `dataAdapter` option instead.
* Without an `id`, the sync manager's own collections are now named `default-sync-manager-changes`, `default-sync-manager-snapshots` and `default-sync-manager-sync-operations`. They used to be named `undefined-changes` and so on, because the names were built from the `id` option rather than from its default. If you persisted the sync manager's data without setting `id`, the changes not yet pushed and the snapshots under the old names are no longer read: either set `id: 'undefined'` to keep the old names, or let the next sync rebuild the snapshots. With `@signaldb/indexeddb`, rename the stores in your `schema` accordingly.

### Added

* `isSyncing(name, true)` returns a `Promise<boolean>` and reads the active sync operations through an `{ async: true }` query. Use it when the sync manager's `dataAdapter` cannot answer a query on the spot, such as an `AsyncDataAdapter` or a `WorkerDataAdapter`. `isSyncing(name)` stays synchronous and reactive.

### Changed

* `addCollection` is generic over the item type of the collection passed to it, so a collection whose item type extends the sync manager's item type can be added without a cast.

### Fixed

* `sync()` rejects for a collection whose stored data could not be loaded, and `isReady()` rejects when the sync manager's own collections could not be loaded. Both used to proceed as if the data had been loaded, so a sync could compute its changes against an empty collection.
* `isReady()` resolves only once the sync manager's own collections are ready. It resolved immediately, so a sync could start before the stored changes and snapshots had been loaded.
* Remote changes delivered with data through `registerRemoteChange` are applied in the collection's sync queue. They could previously run at the same time as a sync of the same collection and interleave with it.

## [1.3.1] - 2025-04-29

### Fixed

* Fix `computeChanges` method to work with items that have null values

## [1.3.0] - 2025-04-24

### Added

* Added `rawChanges` array to `push` function parameters to make all changes available during push.
* Added `modifiedFields` to `changes` object on `push` to allow patch updates

## [1.2.2] - 2025-03-20

### Fixed

* Fix version for `@signaldb/core` dependency

## [1.2.1] - 2025-03-19

### Changed

* Use upserts in `updateOne` internally instead of searching for the document first

### Fixed

* Use `replaceOne` internally to replace documents in collections instead of just updating them with `updateOne`

## [1.2.0] - 2025-03-10

### Added

* Allow configuration of debounce time for pushing changes (thanks @augustpemberton!)

### Fixed

* Don't skip debounces when pushing multiple collections (#1470, thanks @augustpemberton!)

## [1.1.3] - 2025-02-19

### Changed

* Improved sync performance by reducing overhead in internal `applyChanges` method
* Improved sync performance by updating only changed documents when applying snapshots

## [1.1.2] - 2025-02-18

### Changed

* Add indices to internal collections to improve performance

## [1.1.1] - 2025-01-21

### Fixed

* Explicitly turn of reactivity for internal queries

## [1.1.0] - 2025-01-13

### Fixed

* Wait until collections persistence was initialized before starting sync

### Added

* Allow sync to be paused and resumed with `syncManager.startSync(name)` and `syncManager.pauseSync(name)` (thanks @obedm503)
* Added `syncManager.startAll()` and `syncManasger.pauseAll()` to start and pause all collections

## [1.0.1] - 2025-01-10

### Changed

* Define names for internal collections
* Dispose temporary collections in applyChanges function

## [1.0.0] - 2024-12-16

### Changed

* BREAKING: `SyncManager` does now default to **no persistence** instead of `localStorage`
