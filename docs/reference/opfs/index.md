---
title: 'OPFS Adapter: Store Data in the Origin Private File System'
head:
- - link
  - rel: canonical
    href: https://signaldb.js.org/reference/opfs/
- - meta
  - property: og:type
    content: article
- - meta
  - property: og:url
    content: https://signaldb.js.org/reference/opfs/
- - meta
  - property: og:title
    content: 'OPFS Adapter: Store Data in the Origin Private File System | SignalDB'
- - meta
  - property: og:description
    content: 'OPFS (Origin Private File System) explained: browser support in Chrome, Firefox and Safari, and how to persist SignalDB collections with @signaldb/opfs.'
- - meta
  - name: description
    content: 'OPFS (Origin Private File System) explained: browser support in Chrome, Firefox and Safari, and how to persist SignalDB collections with @signaldb/opfs.'
- - meta
  - name: keywords
    content: OPFS, OPFS Adapter, OPFS Firefox, OPFS Safari, OPFS browser support, createSyncAccessHandle, SignalDB, Origin Private File System API, data persistence, browser storage, Filesystem Adapter, JavaScript, TypeScript
---
# @signaldb/opfs

**What is OPFS?** The [Origin Private File System](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) (OPFS) is a private file system that browsers provide to each website (origin). Pages can create, read and write files in it without any permission prompt, and the files are invisible to the user and to other sites. OPFS is part of the File System API and is supported in all current major browsers (Chrome, Edge, Firefox and Safari, see [Browser Support](#browser-support)).

Compared to other browser storage (see [IndexedDB vs localStorage vs OPFS](/browser-storage/) for details):

| | localStorage | IndexedDB | OPFS |
|---|---|---|---|
| Data model | string key/value | object store with indexes | files and directories |
| API | synchronous | asynchronous (event-based) | asynchronous; fast synchronous access in Web Workers |
| Capacity | 5 MiB per origin | large (quota-based) | large (quota-based) |
| Typical use | small settings | structured app data | large files, databases, binary data |

`@signaldb/opfs` stores the documents of a SignalDB collection as a folder in OPFS, with one file per document and one file per indexed value. This gives you persistent local storage for your data with a single line of configuration, which is useful for [offline-first](/offline-first/) apps.

## createOPFSAdapter (`default`)

```js
import { Collection, DefaultDataAdapter } from '@signaldb/core'
import createOPFSAdapter from '@signaldb/opfs'

const dataAdapter = new DefaultDataAdapter({
  storage: name => createOPFSAdapter(name),
})

const Posts = new Collection('posts', dataAdapter)
```

Function to create a OPFS adapter for use with a collection.
The OPFS Adapter is another way to store data in a browser environment.
This adapter is based on the [Origin Private File System API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system). It is a simple and straightforward way to store data in the browser's filesystem.

A data adapter asks its `storage` function for one adapter per collection and
passes the collection's name, which is why the function above uses that name as
the folder.

### Parameters

- `folderName` - The folder this collection lives in, relative to the origin private file system root.
- `options` - (Optional) Configuration object with the following properties:
  - `serialize` - (Optional) Turns a stored value into a string. Default is `JSON.stringify`.
  - `deserialize` - (Optional) Reads that string back. Default is `JSON.parse`.

Like the [Filesystem Adapter](/reference/fs/), the adapter is given a **folder**
rather than a file: `items/` holds one file per document, `index/` one file per
indexed value.

### Requirements

The adapter needs `navigator.storage.getDirectory()` and
`FileSystemFileHandle#createWritable()` for reading and writing files, and the
[Web Locks API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API)
(`navigator.locks`): every read and write of a file runs under an exclusive
lock named after its path, so tabs and workers of the same origin never
interleave a read with a write to the same file. All of these are only
available in secure contexts (HTTPS or `localhost`); without them the adapter
cannot access its files.

## Browser Support

OPFS itself and the APIs around it arrived in browsers at different times. First
supported versions, according to [MDN's browser compatibility data](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system#browser_compatibility):

| API | Chrome / Edge | Firefox | Safari (macOS and iOS) |
|---|---|---|---|
| OPFS (`navigator.storage.getDirectory()`) | 86 (Android: 109) | 111 | 15.2 |
| `createSyncAccessHandle()` (dedicated workers only) | 102 (Android: 109) | 111 | 15.2, fully synchronous methods since 16.4 |
| `createWritable()` | 86 (Android: 109) | 111 | 26 |
| Web Locks (`navigator.locks`) | 69 | 96 | 15.4 |

Firefox supports OPFS, including synchronous access handles in workers, since
version 111 on desktop and Android.

`@signaldb/opfs` reads files with `getFile()` and writes them with
`createWritable()`, under a Web Lock. It does not use `createSyncAccessHandle()`,
so it works on the main thread as well as in workers. Its minimum versions are
therefore Chrome and Edge 86 (Chrome on Android 109), Firefox 111, and Safari 26
on macOS and iOS. On older Safari versions, OPFS exists but the adapter cannot
write; use the [IndexedDB adapter](/reference/indexeddb/) there.

The OPFS Adapter is an alternative to the [Filesystem Adapter](https://signaldb.js.org/reference/fs/). The OPFS Adapter can only be used in a browser environment, while the Filesystem Adapter can only be used in a Node.js environment.

*Credits to [jamesgibson14](https://github.com/jamesgibson14)*
