## Example how to use SignalDB with Electron

The interesting part is in these files:
* [src/main/index.ts](https://github.com/maxnowack/signaldb/blob/main/examples/electron/src/main/index.ts) — Main process: runs the data layer on the filesystem storage adapter
* [src/preload/index.ts](https://github.com/maxnowack/signaldb/blob/main/examples/electron/src/preload/index.ts) — Preload script: hands the window its port to the main process
* [src/renderer/models/Todos.ts](https://github.com/maxnowack/signaldb/blob/main/examples/electron/src/renderer/models/Todos.ts) — Renderer: creates a Collection on the Electron data adapter
