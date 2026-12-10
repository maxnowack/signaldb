---
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/reference/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/reference/
- - meta
  - property: og:title
    content: Reference | SignalDB
- - meta
  - property: og:description
    content: Explore the comprehensive reference for SignalDB, including core components, integrations, persistence adapters, and reactivity adapters to enhance your projects.
- - meta
  - name: description
    content: Explore the comprehensive reference for SignalDB, including core components, integrations, persistence adapters, and reactivity adapters to enhance your projects.
- - meta
  - name: keywords
    content: SignalDB, API reference, core components, integrations, persistence adapters, reactivity adapters, data management, JavaScript, TypeScript, SyncManager, collections, reactivity
---
# Reference

SignalDB consists of several packages of which each has indiviudal exports.

## Base

### `@signaldb/core`

* [`Collection`](/reference/core/collection/)
* [`Cursor`](/reference/core/cursor/)
* [`AutoFetchCollection`](/reference/core/autofetchcollection/)
* [`reactiveTransaction`](/reference/core/reactivetransaction/)
* [`withPlugins`](/reference/core/withplugins/)
* [`DataAdapter`](/reference/core/dataadapter/)
* [`DefaultDataAdapter`](/reference/core/defaultdataadapter/)
* [`AsyncDataAdapter`](/reference/core/asyncdataadapter/)
* [`WorkerDataAdapter`](/reference/core/workerdataadapter/)
* [`AutoFetchDataAdapter`](/reference/core/autofetchdataadapter/)
* [`createStorageAdapter`](/reference/core/createstorageadapter/)
* [`createReactivityAdapter`](/reference/core/createreactivityadapter/)
* [Utilities](/reference/core/utilities/) — `serializeValue`, `get`, `isEqual`, `modify`, `randomId`, `EventEmitter`, `reactiveOrAsync`, `unwrap`

### `@signaldb/sync`
* [`SyncManager`](/reference/sync/)

### `@signaldb/search`
* [`search`, `createSearchAdapter`](/reference/search/)

## Integrations

### `@signaldb/react`
* [`createUseReactivityHook`](/reference/react/)

## Storage Adapters

### `@signaldb/fs`
* [`createFileSystemAdapter`](/reference/fs/)

### `@signaldb/generic-fs`
* [`createGenericFSAdapter`](/reference/generic-fs/)

### `@signaldb/indexeddb`
* [`createIndexedDBAdapter`](/reference/indexeddb/)

### `@signaldb/localstorage`
* [`createLocalStorageAdapter`](/reference/localstorage/)

### `@signaldb/opfs`
* [`createOPFSAdapter`](/reference/opfs/)

### `@signaldb/sqlite`
* [`createSQLiteAdapter`](/reference/sqlite/)

## Reactivity Adapters

### `@signaldb/angular`
* [`angularReactivityAdapter`](/reference/angular/)

### `@signaldb/maverickjs`
* [`maverickjsReactivityAdapter`](/reference/maverickjs/)

### `@signaldb/meteor`
* [`meteorReactivityAdapter`](/reference/meteor/)

### `@signaldb/mobx`
* [`mobxReactivityAdapter`](/reference/mobx/)

### `@signaldb/oby`
* [`obyReactivityAdapter`](/reference/oby/)

### `@signaldb/preact`
* [`preactReactivityAdapter`](/reference/preact/)

### `@signaldb/reactively`
* [`reactivelyReactivityAdapter`](/reference/reactively/)

### `@signaldb/sinuous`
* [`sinuousReactivityAdapter`](/reference/sinuous/)

### `@signaldb/sjs`
* [`sjsReactivityAdapter`](/reference/sjs/)

### `@signaldb/solid`
* [`solidReactivityAdapter`](/reference/solid/)

### `@signaldb/usignal`
* [`usignalReactivityAdapter`](/reference/usignal/)

### `@signaldb/vue`
* [`vueReactivityAdapter`](/reference/vue/)
