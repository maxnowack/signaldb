import type { WorkerDataAdapterEndpoint } from '@signaldb/core'
import { WorkerDataAdapter, randomId } from '@signaldb/core'
import type { ConnectRequest } from './types'
import { CONNECT_MESSAGE, DEFAULT_ID, PORT_MESSAGE } from './types'

export interface ElectronDataAdapterOptions {
  /**
   * Must match the `id` of `createElectronHost` in the main process (default:
   * `'signaldb-electron'`).
   */
  id?: string,
  /**
  Receives a log line for every response, query update and failed request.
   */
  log?: (message: string, ...args: any[]) => void,
}

/**
 * Creates the data adapter for collections in an Electron renderer. Their data lives in the main
 * process (see `createElectronHost`); queries and writes go there through a `MessagePort`, writes
 * are shown optimistically, and changes made by the main process or another window reach the
 * live queries here. Requires `setupElectronPreload` in the window's preload script; without it
 * no port arrives and the adapter fails with `WorkerDataAdapter initialization timed out`.
 * @param options - Configuration of the adapter.
 * @returns The data adapter to construct collections with.
 */
export default function createElectronDataAdapter(options: ElectronDataAdapterOptions = {}) {
  const id = options.id ?? DEFAULT_ID
  const requestId = randomId()
  const listeners = new Set<(event: MessageEvent) => void>()
  let port: MessagePort | undefined
  let isTerminated = false

  const onWindowMessage = (event: MessageEvent) => {
    const message = event.data as (ConnectRequest & { type?: string }) | null
    const [receivedPort] = event.ports
    if (!receivedPort || message?.type !== PORT_MESSAGE || message.requestId !== requestId) return
    globalThis.removeEventListener('message', onWindowMessage)
    if (isTerminated) {
      receivedPort.close()
      return
    }
    port = receivedPort
    for (const listener of listeners) port.addEventListener('message', listener)
    port.start()
  }
  globalThis.addEventListener('message', onWindowMessage)
  globalThis.postMessage({ type: CONNECT_MESSAGE, id, requestId }, '*')

  const endpoint: WorkerDataAdapterEndpoint = {
    addEventListener: (type, listener) => {
      listeners.add(listener)
      port?.addEventListener(type, listener)
    },
    removeEventListener: (type, listener) => {
      listeners.delete(listener)
      port?.removeEventListener(type, listener)
    },
    // The adapter sends nothing before the host announced itself, which only happens through the
    // port, so there is always one by the time this is called.
    postMessage: (message) => {
      port?.postMessage(message)
    },
    // Keeps waiting for a port still on its way: closing it on arrival is what tells the main
    // process to release the connection.
    terminate: () => {
      isTerminated = true
      port?.close()
    },
  }

  return new WorkerDataAdapter(endpoint, { id, log: options.log })
}
