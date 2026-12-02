import { MessageChannel } from 'node:worker_threads'
import type { MessagePort as NodeMessagePort } from 'node:worker_threads'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Collection, createReactivityAdapter } from '@signaldb/core'
import type { StorageAdapter } from '@signaldb/core'
import {
  createElectronDataAdapter,
  createElectronHost,
  setupElectronPreload,
} from '../src'
import type {
  ConnectRequest,
  IpcMainEventLike,
  IpcMainLike,
  IpcRendererLike,
  MessagePortMainLike,
} from '../src'

interface Todo {
  id: string,
  text: string,
}

/**
 * Stands in for Electron's `MessagePortMain` and, once transferred, for the DOM `MessagePort` the
 * renderer receives — both are backed by a real Node `MessagePort`, so every message is
 * structurally cloned and delivered asynchronously, as it is in Electron.
 */
class FakePort implements MessagePortMainLike {
  private nodeListeners = new Map<(event: MessageEvent) => void, (event: Event) => void>()
  public isClosed = false

  /**
   * @param port - The Node port backing this one.
   */
  constructor(private port: NodeMessagePort) {}

  /**
   * @param event - `'message'` or `'close'`.
   * @param listener - The listener.
   * @returns This port.
   */
  on(event: 'message' | 'close', listener: (event: MessageEvent) => void) {
    if (event === 'message') this.addEventListener(event, listener)
    else this.port.on('close', listener)
    return this
  }

  /**
   * @param event - `'message'` or `'close'`.
   * @param listener - The listener.
   * @returns This port.
   */
  off(event: 'message' | 'close', listener: (event: MessageEvent) => void) {
    if (event === 'message') this.removeEventListener(event, listener)
    else this.port.off('close', listener)
    return this
  }

  /**
   * @param type - Always `'message'`.
   * @param listener - The listener.
   */
  addEventListener(type: 'message', listener: (event: MessageEvent) => void) {
    const nodeListener = (event: Event) => listener(event as MessageEvent)
    this.nodeListeners.set(listener, nodeListener)
    this.port.addEventListener(type, nodeListener)
  }

  /**
   * @param type - Always `'message'`.
   * @param listener - The listener.
   */
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void) {
    const nodeListener = this.nodeListeners.get(listener)
    if (nodeListener) this.port.removeEventListener(type, nodeListener)
  }

  /**
   * @param message - The message to send.
   */
  postMessage(message: unknown) {
    this.port.postMessage(message)
  }

  /**
   * Starts delivering messages.
   */
  start() {
    this.port.start()
  }

  /**
   * Closes the port.
   */
  close() {
    this.isClosed = true
    this.port.close()
  }
}

/**
 * Stands in for Electron's `MessageChannelMain`.
 */
class FakeMessageChannelMain {
  static created: FakeMessageChannelMain[] = []
  port1: FakePort
  port2: FakePort

  /**
   * Creates both ends of the channel.
   */
  constructor() {
    const channel = new MessageChannel()
    this.port1 = new FakePort(channel.port1)
    this.port2 = new FakePort(channel.port2)
    FakeMessageChannelMain.created.push(this)
  }
}

/**
 * Creates the window of a renderer, with `ipcMain` and `ipcRenderer` connected to each other the
 * way Electron connects them.
 * @returns The fakes.
 */
function createElectronFakes() {
  const windowTarget = new EventTarget()
  vi.stubGlobal('addEventListener', windowTarget.addEventListener.bind(windowTarget))
  vi.stubGlobal('removeEventListener', windowTarget.removeEventListener.bind(windowTarget))
  vi.stubGlobal('postMessage', (message: unknown, targetOrigin: string, transfer: unknown[] = []) => {
    queueMicrotask(() => {
      const event = new Event('message')
      Object.assign(event, { data: message, ports: transfer })
      windowTarget.dispatchEvent(event)
    })
  })

  type MainListener = (event: IpcMainEventLike, request: ConnectRequest) => void
  type RendererListener = (
    event: { ports: readonly MessagePort[] },
    request: ConnectRequest,
  ) => void
  const mainListeners = new Map<string, Set<MainListener>>()
  const rendererListeners = new Map<string, Set<RendererListener>>()
  const sender: IpcMainEventLike['sender'] = {
    postMessage: (channel, message, transfer) => {
      queueMicrotask(() => {
        const listeners = rendererListeners.get(channel) ?? []
        for (const listener of listeners) {
          listener({ ports: transfer as unknown as MessagePort[] }, message as ConnectRequest)
        }
      })
    },
  }

  const ipcMain: IpcMainLike = {
    on: (channel, listener) => {
      if (!mainListeners.has(channel)) mainListeners.set(channel, new Set())
      mainListeners.get(channel)?.add(listener)
    },
    removeListener: (channel, listener) => {
      mainListeners.get(channel)?.delete(listener)
    },
  }
  const ipcRenderer: IpcRendererLike = {
    send: (channel, request) => {
      queueMicrotask(() => {
        const listeners = mainListeners.get(channel) ?? []
        for (const listener of listeners) listener({ sender }, request)
      })
    },
    on: (channel, listener) => {
      if (!rendererListeners.has(channel)) rendererListeners.set(channel, new Set())
      rendererListeners.get(channel)?.add(listener)
    },
  }

  return { ipcMain, ipcRenderer, mainListeners }
}

/**
 * Creates an in-memory storage adapter.
 * @param initialItems - The items to start with.
 * @returns The storage adapter and the items it holds.
 */
function memoryStorage(initialItems: Todo[] = []) {
  const items = new Map(initialItems.map(item => [item.id, item]))
  const storage: StorageAdapter<Todo, string> = {
    setup: async () => {},
    teardown: async () => {},
    readAll: async () => items.values().toArray(),
    readIds: async ids => ids.flatMap((id) => {
      const item = items.get(id)
      return item ? [item] : []
    }),
    createIndex: async () => {},
    dropIndex: async () => {},
    readIndex: async () => new Map(),
    insert: async (newItems) => {
      for (const item of newItems) items.set(item.id, item)
    },
    replace: async (newItems) => {
      for (const item of newItems) items.set(item.id, item)
    },
    remove: async (removedItems) => {
      for (const item of removedItems) items.delete(item.id)
    },
    removeAll: async () => {
      items.clear()
    },
  }
  return { storage, items }
}

const scope: { disposers?: (() => void)[] } = {}
const reactivity = createReactivityAdapter({
  create: () => ({ depend: () => {}, notify: () => {} }),
  isInScope: () => scope.disposers !== undefined,
  onDispose: (dispose) => {
    scope.disposers?.push(dispose)
  },
})

/**
 * Reads a live query the way a component does, inside a reactive scope that ends with the read.
 * @param read - The read.
 * @returns What the read returned.
 */
function inScope<T>(read: () => T): T {
  const disposers: (() => void)[] = []
  scope.disposers = disposers
  try {
    return read()
  } finally {
    scope.disposers = undefined
    for (const dispose of disposers) dispose()
  }
}

describe('@signaldb/electron', () => {
  const cleanups: (() => void | Promise<void>)[] = []

  beforeEach(() => {
    FakeMessageChannelMain.created = []
  })

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
    vi.unstubAllGlobals()
  })

  const observe = (collection: Collection<Todo>) => {
    const cursor = collection.find({}, { sort: { id: 1 } })
    cleanups.push(cursor.observeChanges({ added: () => {}, changed: () => {}, removed: () => {} }))
    return async (expected: string[]) => {
      await vi.waitFor(() => {
        expect(inScope(() => cursor.fetch()).map(item => item.text)).toEqual(expected)
      }, { timeout: 2000, interval: 5 })
    }
  }

  const setup = (initialItems: Todo[] = []) => {
    const fakes = createElectronFakes()
    const { storage, items } = memoryStorage(initialItems)
    setupElectronPreload(fakes.ipcRenderer)
    const host = createElectronHost({
      ipcMain: fakes.ipcMain,
      MessageChannelMain: FakeMessageChannelMain,
      storage: () => storage,
    })
    const mainTodos = new Collection<Todo>('todos', host.dataAdapter, { reactivity })
    const rendererTodos = new Collection<Todo>('todos', createElectronDataAdapter(), { reactivity })
    const disposeCollections = async () => {
      await Promise.allSettled([mainTodos.dispose(), rendererTodos.dispose()])
    }
    cleanups.push(() => host.dispose(), disposeCollections)
    return { ...fakes, host, items, mainTodos, rendererTodos, disposeCollections }
  }

  it('shares one data layer between the main process and a window', async () => {
    const { mainTodos, rendererTodos, items } = setup([{ id: '1', text: 'stored' }])
    const inMain = observe(mainTodos)
    const inRenderer = observe(rendererTodos)
    await inMain(['stored'])
    await inRenderer(['stored'])

    await rendererTodos.insert({ id: '2', text: 'from the window' })
    await inMain(['stored', 'from the window'])

    await mainTodos.updateOne({ id: '1' }, { $set: { text: 'changed in main' } })
    await inRenderer(['changed in main', 'from the window'])

    await rendererTodos.removeOne({ id: '2' })
    await inMain(['changed in main'])
    expect(items.values().toArray()).toEqual([{ id: '1', text: 'changed in main' }])
  })

  it('rejects a write the main process refuses', async () => {
    const { rendererTodos } = setup([{ id: '1', text: 'stored' }])
    await expect(rendererTodos.insert({ id: '1', text: 'duplicate' }))
      .rejects.toThrow('Item with id 1 already exists')
  })

  it('releases the connection of a window that goes away', async () => {
    const { mainTodos, rendererTodos } = setup()
    await rendererTodos.ready()
    const rendererChannel = FakeMessageChannelMain.created[1]
    await rendererTodos.dispose()
    await vi.waitFor(() => expect(rendererChannel?.port1.isClosed).toBe(true))

    const inMain = observe(mainTodos)
    await mainTodos.insert({ id: '1', text: 'still working' })
    await inMain(['still working'])
  })

  it('stops accepting windows once disposed', async () => {
    const { host, mainListeners, rendererTodos, disposeCollections } = setup()
    await rendererTodos.ready()
    await disposeCollections()
    await host.dispose()
    expect(mainListeners.get('signaldb:connect')?.size).toBe(0)
    expect(FakeMessageChannelMain.created.every(channel => channel.port1.isClosed)).toBe(true)
  })

  it('connects only to the host with the same id', async () => {
    const fakes = createElectronFakes()
    setupElectronPreload(fakes.ipcRenderer)
    const { storage } = memoryStorage([{ id: '1', text: 'second host' }])
    const first = createElectronHost({
      ipcMain: fakes.ipcMain,
      MessageChannelMain: FakeMessageChannelMain,
      storage: () => memoryStorage().storage,
    })
    const second = createElectronHost({
      ipcMain: fakes.ipcMain,
      MessageChannelMain: FakeMessageChannelMain,
      storage: () => storage,
      id: 'second',
    })
    const todos = new Collection<Todo>('todos', createElectronDataAdapter({ id: 'second' }), { reactivity })
    cleanups.push(() => first.dispose(), () => second.dispose(), () => todos.dispose())
    await expect(todos.find({}, { async: true }).fetch())
      .resolves.toEqual([{ id: '1', text: 'second host' }])
    // The main process' own adapter of each host plus the one window, connected to `second` only.
    expect(FakeMessageChannelMain.created).toHaveLength(3)
  })

  it('ignores window messages that are not its port', async () => {
    const { rendererTodos } = setup()
    globalThis.postMessage({ type: 'signaldb:port', requestId: 'someone-else' }, '*', [])
    globalThis.postMessage({ type: 'signaldb:port' }, '*')
    globalThis.postMessage(null, '*')
    await expect(rendererTodos.find({}, { async: true }).fetch()).resolves.toEqual([])
  })

  it('closes a port that arrives after the adapter was terminated', async () => {
    const fakes = createElectronFakes()
    setupElectronPreload(fakes.ipcRenderer)
    const host = createElectronHost({
      ipcMain: fakes.ipcMain,
      MessageChannelMain: FakeMessageChannelMain,
      storage: () => memoryStorage().storage,
    })
    cleanups.push(() => host.dispose())
    const adapter = createElectronDataAdapter()
    ;(adapter as unknown as { worker: { terminate: () => void } }).worker.terminate()
    await vi.waitFor(() => expect(FakeMessageChannelMain.created).toHaveLength(2))
    await vi.waitFor(() => expect(FakeMessageChannelMain.created[1]?.port2.isClosed).toBe(true))
  })

  it('stops delivering messages to a listener that is removed', async () => {
    const { rendererTodos } = setup()
    await rendererTodos.ready()

    const adapter = createElectronDataAdapter()
    const endpoint = (adapter as unknown as {
      worker: {
        addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void,
        removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void,
      },
    }).worker
    const removedBeforePort = vi.fn()
    endpoint.addEventListener('message', removedBeforePort)
    endpoint.removeEventListener('message', removedBeforePort)
    const removedAfterPort = vi.fn()
    endpoint.addEventListener('message', removedAfterPort)
    const collection = new Collection<Todo>('todos', adapter, { reactivity })
    cleanups.push(() => collection.dispose())
    await collection.ready()
    endpoint.removeEventListener('message', removedAfterPort)
    const received = removedAfterPort.mock.calls.length
    await collection.insert({ id: '1', text: 'after removal' })
    expect(removedBeforePort).not.toHaveBeenCalled()
    expect(removedAfterPort.mock.calls.length).toBe(received)
  })
})
