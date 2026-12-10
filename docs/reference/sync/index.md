---
title: 'SyncManager: Sync Collections with Any Backend'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/reference/sync/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/reference/sync/
- - meta
  - property: og:title
    content: 'SyncManager: Sync Collections with Any Backend | SignalDB'
- - meta
  - property: og:description
    content: Explore the `SyncManager` class in SignalDB with all the details you need to efficiently manage data synchronization between local storage and remote sources.
- - meta
  - name: description
    content: Explore the `SyncManager` class in SignalDB with all the details you need to efficiently manage data synchronization between local storage and remote sources.
- - meta
  - name: keywords
    content: SyncManager, SignalDB, data synchronization, local storage, remote source, JavaScript, error handling, debouncing, collection management, sync process, reactivity adapter
---
# SyncManager

```ts
import { SyncManager } from '@signaldb/sync'

const syncManager = new SyncManager({
  pull: async () => {
    // your pull logic
  },
  push: async () => {
    // your push logic
  },
})

syncManager.addCollection(someCollection, {
  name: 'someCollection',
})
```

The `SyncManager` class in SignalDB is designed to handle the synchronization of collections between your local storage and a remote source. It manages both pushing local changes to the server and pulling updates from the server, ensuring that your data remains consistent and up-to-date.

## Constructor

### `new SyncManager(options)`

Creates a new instance of `SyncManager`.

#### Parameters

- `options` (`Options`): Configuration options for the sync manager.

  - `pull`: Function to fetch data from the remote source. The function gets the collection options as the first parameter. The second parameter is an object containing the following properties:
    - `lastFinishedSyncStart`: The start time of the last finished sync (if available).
    - `lastFinishedSyncEnd`: The end time of the last finished sync (if available).

    It must return a promise resolving to either `{ items }` — **all** items of the collection on the server, which the sync manager compares against its last snapshot — or `{ changes: { added, modified, removed } }` — only what changed since the last sync. Every item in `changes.added` and `changes.modified` must be the complete item, because the sync manager replaces the item in its snapshot with the one delivered; a partial item (only the changed fields) loses all other fields. Return `{ items }` when `lastFinishedSyncStart` is missing, since there is no previous sync to compute changes from. See [implementing the `pull` method](/sync/#implementing-the-pull-method).
  - `push`: Function to send changes to the remote source. The function gets the collection options as the first parameter. The second parameter is an object that contains the following properties:
    - `changes`:
      - `added`: An array of added items.
      - `modified`: An array of updated items.
      - `modifiedFields`: A map with the modified fields per item id.
      - `removed`: An array of removed items.
    - `rawChanges`: An array of the raw change operations.

  - `registerRemoteChange`: Optional function to register a callback for remote changes. The callback can also return a cleanup function to remove the listener. Call `onChange()` without arguments to trigger a sync, or pass the data in the same shape `pull` returns. Changes passed before the collection's first sync has finished are discarded in favor of a full `pull`, because there is no snapshot yet to apply them to.
  - `id`: Optional unique identifier for the sync manager.
  - `dataAdapter`: Optional [data adapter](/data-adapters/) for the sync manager's own collections — the ones holding its changes, snapshots and sync operations. Pass the same one your collections use so that everything lives in one place. Defaults to a `DefaultDataAdapter`, which keeps that bookkeeping in memory only, so it does not survive a reload.
  - `reactivity`: Optional reactivity adapter for handling reactivity.
  - `onError`: Optional function to handle errors.
  - `autostart`: Optional flag to start syncing automatically after adding collections (default: `true`).
  - `debounceTime`: Optional time in milliseconds to debounce pushing changes (default: `100`).
  - `coordinator`: Optional coordinator from [`createSyncCoordinator`](/reference/sync/createsynccoordinator/) for an app that runs in several instances on shared data. Only the elected instance pulls, pushes and calls `registerRemoteChange`; every instance records its own changes. Requires a `dataAdapter` that all instances share — the constructor throws without one. See [Multiple Tabs](/sync/multiple-tabs/).


## Methods

All methods that start, pause or perform work — `removeCollection`, `syncAll`,
`sync`, `startSync`, `pauseSync`, `startAll`, `pauseAll`, `pushChanges` and
`dispose` — return a promise. Await it, or handle its rejection: a failed sync
rejects the promise of the call that started it.

### `addCollection(collection, options)`

Adds a collection to the sync manager.

#### Parameters

- `collection` (`Collection`): The collection to add.
- `options` (`SyncOptions`): Configuration options for the collection.

Adding a collection registers `added`, `changed` and `removed` listeners on it. Calling `addCollection` again with the same `name` replaces the previous registration instead of adding a second set of listeners.

A collection can only be synced by one registration at a time. `addCollection` throws if the collection is already registered under another name, or in another `SyncManager` that hasn't been disposed. Call [`removeCollection`](#removecollection-name) or [`dispose`](#dispose) on the previous registration first.

An [`AutoFetchCollection`](/reference/core/autofetchcollection/) cannot be synced, and `addCollection` throws for it. Its adapter stores what it fetched and purges it again, while the sync engine assumes it owns the collection's data. Use a collection backed by a `DefaultDataAdapter` or an `AsyncDataAdapter` for synced data. A plain `Collection` backed by an [`AutoFetchDataAdapter`](/reference/core/autofetchdataadapter/) is still accepted for compatibility, but has the same conflict.

### `removeCollection(name)`

Removes a collection from the sync manager. This pauses the sync process for the collection and detaches all event listeners the sync manager attached to it. The collection itself isn't disposed and stays usable afterwards. Listeners registered by your application are left untouched.

#### Parameters

- `name` (`string`): The name of the collection.

### `getCollection(name)` (deprecated)

Retrieves a collection and its options by name, as a tuple `[collection, options]`. Use [`getCollectionProperties`](#getcollectionproperties-name) instead.

### `getCollectionProperties(name)`

Retrieves a registered collection and its options by name. Throws if no collection with that name was added.

#### Parameters

- `name` (`string`): The name of the collection.

#### Returns

- An object with the properties `collection` (the `Collection`), `options` (the `SyncOptions` passed to `addCollection`), `readyPromise` (resolves when the collection is ready) and `syncPaused` (`boolean`).

### `syncAll()`

Starts the sync process for all collections managed by the sync manager. The returned promise rejects with one combined error if syncing any of the collections failed.

### `isSyncing(name?, async?)`

⚡️ this function is reactive!

Checks if a specific collection or any collection is currently being synced. Called in a reactive scope of the `reactivity` adapter passed to the sync manager, it reruns when that changes.

#### Parameters

- `name` (`string`, optional): The name of the collection. If omitted, checks all collections.
- `async` (`boolean`, optional): If `true`, the active sync operations are read through an `{ async: true }` query and a promise is returned. Use this when the sync manager's `dataAdapter` cannot answer a query on the spot — an `AsyncDataAdapter` or a `WorkerDataAdapter` — or when several instances of the application share its storage.

#### Returns

- `boolean`: `true` if syncing, `false` otherwise.
- `Promise<boolean>` if `async` is `true`.

### `isLeader()`

⚡️ this function is reactive!

Checks whether this sync manager is the one that pulls, pushes and listens for remote changes. Without a `coordinator` it always is. With one, it is `true` in the elected instance and `false` in all others, and it changes when the elected instance closes and this one takes over.

#### Returns

- `boolean`: `true` if this sync manager talks to the server.

### `isReady()`

Returns a promise that resolves once the sync manager's own collections — changes, snapshots and sync operations — are ready. `sync` and `syncAll` wait for it themselves; you only need it to wait for the sync manager before calling anything else.

### `sync(name, options)`

Starts the sync process for a specific collection.

#### Parameters

- `name` (`string`): The name of the collection.
- `options` (`object`, optional): Sync options.
  - `force` (`boolean`, optional): If `true`, forces the sync process even if no changes are detected.
  - `onlyWithChanges` (`boolean`, optional): If `true`, syncs only if there are changes.

In an instance that is not elected (see [`isLeader`](#isleader)), `sync` asks the elected instance to sync the collection and resolves once it has, or rejects with its error. `syncAll` and `pushChanges` do the same for each collection.

### `startSync(name)`

Setup a collection to be synced with remote changes and enable automatic pushing changes to the remote source.

In an instance that is not elected, the collection's changes are still recorded, but the elected instance pushes them and listens for remote changes. If this instance is elected later, it starts listening then.

#### Parameters

- `name` (`string`): The name of the collection.

### `pauseSync(name)`

Pauses the sync process for a collection. This means that the collection will not be synced with remote changes and changes will not automatically be pushed to the remote source.

#### Parameters

- `name` (`string`): The name of the collection.

### `startAll()`

Setup all collections to be synced with remote changes and enable automatic pushing changes to the remote source.

### `pauseAll()`

Pauses the sync process for all collections. This means that the collections will not be synced with remote changes and changes will not automatically be pushed to the remote source.

### `pushChanges(name)`

Initiates the push process for a collection, syncing only if there are changes.

#### Parameters

- `name` (`string`): The name of the collection.

### `dispose()`

Disposes all internal collections and other data structures. It also detaches the event listeners that the sync manager attached to the registered collections, so those collections can be reused with a new `SyncManager` afterwards (for example on a logout/login cycle).
