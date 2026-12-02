export const CONNECT_CHANNEL = 'signaldb:connect'
export const PORT_CHANNEL = 'signaldb:port'
export const CONNECT_MESSAGE = 'signaldb:connect'
export const PORT_MESSAGE = 'signaldb:port'
export const DEFAULT_ID = 'signaldb-electron'

/**
 * What a renderer asks the main process for: a port to the host with the given `id`. The
 * `requestId` routes the answer back to the adapter that asked.
 */
export interface ConnectRequest {
  id: string,
  requestId: string,
}

/**
 * The part of Electron's `MessagePortMain` the host uses.
 */
export interface MessagePortMainLike {
  on(event: 'message', listener: (event: MessageEvent) => void): unknown,
  on(event: 'close', listener: () => void): unknown,
  off(event: 'message', listener: (event: MessageEvent) => void): unknown,
  off(event: 'close', listener: () => void): unknown,
  postMessage(message: unknown): void,
  start(): void,
  close(): void,
}

/**
 * The part of Electron's `MessageChannelMain` constructor the host uses.
 */
export type MessageChannelMainLike = new () => {
  port1: MessagePortMainLike,
  port2: MessagePortMainLike,
}

/**
 * The part of the event of an `ipcMain` listener the host uses.
 */
export interface IpcMainEventLike {
  sender: {
    postMessage(channel: string, message: unknown, transfer: MessagePortMainLike[]): void,
  },
}

/**
 * The part of Electron's `ipcMain` the host uses.
 */
export interface IpcMainLike {
  on(
    channel: string,
    listener: (event: IpcMainEventLike, request: ConnectRequest) => void,
  ): unknown,
  removeListener(
    channel: string,
    listener: (event: IpcMainEventLike, request: ConnectRequest) => void,
  ): unknown,
}

/**
 * The part of Electron's `ipcRenderer` the preload script uses.
 */
export interface IpcRendererLike {
  send(channel: string, request: ConnectRequest): void,
  on(
    channel: string,
    listener: (event: { ports: readonly MessagePort[] }, request: ConnectRequest) => void,
  ): unknown,
}
