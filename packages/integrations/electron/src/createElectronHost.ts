import type { StorageAdapter, WorkerDataAdapterHostEndpoint } from '@signaldb/core'
import { WorkerDataAdapter, WorkerDataAdapterHost } from '@signaldb/core'
import type {
  ConnectRequest,
  IpcMainEventLike,
  IpcMainLike,
  MessageChannelMainLike,
  MessagePortMainLike,
} from './types'
import { CONNECT_CHANNEL, DEFAULT_ID, PORT_CHANNEL } from './types'

export interface ElectronHostOptions {
  /**
  Electron's `ipcMain`, on which renderers ask for a connection.
   */
  ipcMain: IpcMainLike,
  /**
  Electron's `MessageChannelMain`; every connection gets a channel of its own.
   */
  MessageChannelMain: MessageChannelMainLike,
  /**
  Returns the storage adapter that holds a collection's items, by collection name.
   */
  storage: (name: string) => StorageAdapter<any, any>,
  /**
   * Identifies this host; must match the `id` of `createElectronDataAdapter` in the renderer
   * (default: `'signaldb-electron'`). Only needed when an app runs more than one host.
   */
  id?: string,
  /**
   * Called with errors that cannot be answered to a renderer as a failed request. Defaults to
   * `console.error`.
   */
  onError?: (error: Error) => void,
  /**
  Receives a log line for every message the host handles.
   */
  log?: (message: string, ...args: any[]) => void,
}

export interface ElectronHost {
  /**
   * The data adapter for collections in the main process itself. They share their data with
   * every renderer: a write on either side reaches the live queries of all others.
   */
  dataAdapter: WorkerDataAdapter,
  /**
   * Stops accepting connections, disconnects every renderer and closes their ports. Collections
   * still using `dataAdapter` should be disposed before.
   * @returns A promise resolving once every connection has been released.
   */
  dispose(): Promise<void>,
}

/**
 * Wraps a `MessagePortMain` into the endpoint shape the host and the adapter expect.
 * @param port - The port to wrap.
 * @returns The endpoint.
 */
function toEndpoint(port: MessagePortMainLike) {
  return {
    addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => {
      port.on(type, listener)
    },
    removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => {
      port.off(type, listener)
    },
    postMessage: (message: unknown) => {
      port.postMessage(message)
    },
    terminate: () => {
      port.close()
    },
  }
}

/**
 * Runs the SignalDB data layer in the Electron main process. The main process owns the storage;
 * every renderer that calls `createElectronDataAdapter` gets a `MessagePort` of its own to it,
 * and the main process uses the same data through `dataAdapter`.
 * @param options - Configuration of the host.
 * @returns The data adapter for the main process and a function to dispose the host.
 */
export default function createElectronHost(options: ElectronHostOptions): ElectronHost {
  const id = options.id ?? DEFAULT_ID
  const host = new WorkerDataAdapterHost(null, {
    id,
    storage: options.storage,
    onError: options.onError,
    log: options.log,
  })
  const connections = new Map<MessagePortMainLike, () => Promise<void>>()

  const connect = (port: MessagePortMainLike) => {
    const endpoint: WorkerDataAdapterHostEndpoint = toEndpoint(port)
    const disconnect = host.connect(endpoint)
    const release = async () => {
      if (!connections.has(port)) return
      connections.delete(port)
      port.close()
      await disconnect()
    }
    connections.set(port, release)
    port.on('close', () => {
      void release()
    })
    port.start()
  }

  const onConnect = (event: IpcMainEventLike, request: ConnectRequest) => {
    if (request?.id !== id) return
    const { port1, port2 } = new options.MessageChannelMain()
    connect(port1)
    event.sender.postMessage(PORT_CHANNEL, { id, requestId: request.requestId }, [port2])
  }
  options.ipcMain.on(CONNECT_CHANNEL, onConnect)

  const { port1, port2 } = new options.MessageChannelMain()
  connect(port1)
  port2.start()
  const dataAdapter = new WorkerDataAdapter(toEndpoint(port2), { id, log: options.log })

  return {
    dataAdapter,
    async dispose() {
      options.ipcMain.removeListener(CONNECT_CHANNEL, onConnect)
      await Promise.all([...connections.values()].map(release => release()))
    },
  }
}
