import type { ConnectRequest, IpcRendererLike } from './types'
import { CONNECT_CHANNEL, CONNECT_MESSAGE, PORT_CHANNEL, PORT_MESSAGE } from './types'

/**
 * Relays connection requests between the renderer and the main process. A `MessagePort` cannot
 * cross `contextBridge`, so the request reaches the preload script as a window message, and the
 * port the main process answers with is handed to the page the same way.
 * Call it once in the preload script of every window that uses `createElectronDataAdapter`.
 * @param ipcRenderer - Electron's `ipcRenderer`.
 */
export default function setupElectronPreload(ipcRenderer: IpcRendererLike) {
  globalThis.addEventListener('message', (event: MessageEvent) => {
    const message = event.data as (ConnectRequest & { type?: string }) | null
    if (message?.type !== CONNECT_MESSAGE) return
    ipcRenderer.send(CONNECT_CHANNEL, { id: message.id, requestId: message.requestId })
  })
  ipcRenderer.on(PORT_CHANNEL, (event, request) => {
    globalThis.postMessage(
      { type: PORT_MESSAGE, id: request.id, requestId: request.requestId },
      '*',
      [...event.ports],
    )
  })
}
