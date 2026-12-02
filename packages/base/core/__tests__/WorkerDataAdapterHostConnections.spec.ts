import { describe, it, expect, vi, afterEach } from 'vitest'
import Collection from '../src/Collection'
import type Cursor from '../src/Collection/Cursor'
import WorkerDataAdapter from '../src/WorkerDataAdapter'
import WorkerDataAdapterHost from '../src/WorkerDataAdapterHost'
import type { WorkerDataAdapterEndpoint } from '../src/WorkerDataAdapter'
import type { WorkerDataAdapterHostEndpoint } from '../src/WorkerDataAdapterHost'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'
import createReactiveScope from './helpers/createReactiveScope'

const scope = createReactiveScope()

interface TestItem {
  id: string,
  name?: string,
}

/**
 * A pair of endpoints that pass messages to each other the way a worker and its owner do:
 * cloned, and asynchronously, so ordering is preserved but nothing is observed synchronously.
 * @returns The two endpoints and the messages the host sent to the client.
 */
function createMessagePair() {
  const hostListeners = new Set<(event: MessageEvent) => void>()
  const clientListeners = new Set<(event: MessageEvent) => void>()
  const toClient: any[] = []

  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value, (key, entry) =>
    (entry instanceof Error ? { message: entry.message } : entry))) as T

  const deliver = (listeners: Set<(event: MessageEvent) => void>, data: unknown) => {
    const payload = clone(data)
    queueMicrotask(() => {
      for (const listener of listeners) listener({ data: payload } as MessageEvent)
    })
  }

  const hostEndpoint: WorkerDataAdapterHostEndpoint = {
    addEventListener: (type, listener) => {
      hostListeners.add(listener as (event: MessageEvent) => void)
    },
    removeEventListener: (type, listener) => {
      hostListeners.delete(listener as (event: MessageEvent) => void)
    },
    postMessage: (message: unknown) => {
      toClient.push(message)
      deliver(clientListeners, message)
    },
  }

  const clientEndpoint: WorkerDataAdapterEndpoint = {
    addEventListener: (type, listener) => {
      clientListeners.add(listener)
    },
    removeEventListener: (type, listener) => {
      clientListeners.delete(listener)
    },
    postMessage: (message: unknown) => {
      deliver(hostListeners, message)
    },
  }

  return { hostEndpoint, clientEndpoint, toClient }
}

describe('WorkerDataAdapterHost with several connections', () => {
  const openObservations: (() => void)[] = []
  const collections: Collection<TestItem>[] = []

  afterEach(async () => {
    for (const stop of openObservations.splice(0)) stop()
    await Promise.all(collections.splice(0).map(async (collection) => {
      try {
        await collection.dispose()
      } catch {
        // the collection may already be gone
      }
    }))
  })

  const createClient = (host: WorkerDataAdapterHost<TestItem>) => {
    const pair = createMessagePair()
    const disconnect = host.connect(pair.hostEndpoint)
    const adapter = new WorkerDataAdapter(pair.clientEndpoint, { id: 'shared' })
    const collection = new Collection<TestItem>('items', adapter, {
      reactivity: scope.reactivity,
    })
    collections.push(collection)
    return { collection, disconnect, pair }
  }

  const observe = (cursor: Cursor<TestItem, TestItem, false>) => {
    openObservations.push(cursor.observeChanges({
      added: () => {},
      changed: () => {},
      removed: () => {},
    }))
    return async (isExpected: (items: TestItem[]) => boolean) => {
      await vi.waitFor(() => {
        expect(isExpected(scope.read(() => cursor.fetch()))).toBe(true)
      }, { timeout: 2000, interval: 5 })
    }
  }

  it('publishes a write through one connection to the live queries of another', async () => {
    const storage = memoryStorageAdapter<TestItem>([{ id: '1', name: 'first' }])
    const setup = vi.spyOn(storage, 'setup')
    const host = new WorkerDataAdapterHost<TestItem>(null, { id: 'shared', storage: () => storage })
    const first = createClient(host)
    const second = createClient(host)
    await first.collection.ready()
    await second.collection.ready()
    expect(setup).toHaveBeenCalledTimes(1)

    const until = observe(second.collection.find({}))
    await until(items => items.length === 1)

    await first.collection.insert({ id: '2', name: 'second' })
    await until(items => items.map(item => item.id).join(',') === '1,2')

    await first.collection.updateOne({ id: '1' }, { $set: { name: 'renamed' } })
    await until(items => items[0]?.name === 'renamed')
  })

  it('keeps serving the other connections when one of them disposes its collection', async () => {
    const storage = memoryStorageAdapter<TestItem>([])
    const host = new WorkerDataAdapterHost<TestItem>(null, { id: 'shared', storage: () => storage })
    const first = createClient(host)
    const second = createClient(host)
    await first.collection.ready()
    await second.collection.ready()

    const firstUntil = observe(first.collection.find({}))
    const secondUntil = observe(second.collection.find({}))
    await firstUntil(items => items.length === 0)
    await secondUntil(items => items.length === 0)

    openObservations.shift()?.()
    await first.collection.dispose()

    await second.collection.insert({ id: '1' })
    await secondUntil(items => items.length === 1)
    await expect(second.collection.find({}, { async: true }).count()).resolves.toBe(1)
  })

  it('sends query updates only to the connections holding the query', async () => {
    const storage = memoryStorageAdapter<TestItem>([])
    const host = new WorkerDataAdapterHost<TestItem>(null, { id: 'shared', storage: () => storage })
    const first = createClient(host)
    const second = createClient(host)
    await first.collection.ready()
    await second.collection.ready()

    const until = observe(second.collection.find({ name: 'x' }))
    await until(items => items.length === 0)
    const sentToFirst = first.pair.toClient.length

    await second.collection.insert({ id: '1', name: 'x' })
    await until(items => items.length === 1)
    expect(first.pair.toClient.slice(sentToFirst)).toEqual([])
  })

  it('releases the collections and queries of a connection that disconnects', async () => {
    const storage = memoryStorageAdapter<TestItem>([])
    const setup = vi.spyOn(storage, 'setup')
    const host = new WorkerDataAdapterHost<TestItem>(null, { id: 'shared', storage: () => storage })
    const first = createClient(host)
    const second = createClient(host)
    await first.collection.ready()
    await second.collection.ready()

    const firstUntil = observe(first.collection.find({}))
    await firstUntil(items => items.length === 0)

    await first.disconnect()
    await first.disconnect()
    const sentToFirst = first.pair.toClient.length
    const secondUntil = observe(second.collection.find({}))
    await second.collection.insert({ id: '1' })
    await secondUntil(items => items.length === 1)
    expect(first.pair.toClient.length).toBe(sentToFirst)

    await second.disconnect()
    // A disconnected adapter never hears back from the host, so disposing it would wait forever.
    collections.length = 0
    const third = createClient(host)
    const thirdUntil = observe(third.collection.find({}))
    await thirdUntil(items => items.length === 1)
    expect(setup).toHaveBeenCalledTimes(2)
  })

  it('announces itself to a connection added later, once per endpoint', () => {
    const host = new WorkerDataAdapterHost<TestItem>(null, {
      id: 'shared',
      storage: () => memoryStorageAdapter<TestItem>([]),
    })
    const pair = createMessagePair()
    const disconnect = host.connect(pair.hostEndpoint)
    expect(host.connect(pair.hostEndpoint)).toBeInstanceOf(Function)
    expect(pair.toClient).toEqual([
      { id: 'ready', workerId: 'shared', type: 'ready', data: null, error: null },
    ])
    return disconnect()
  })

  it('ignores requests of an endpoint that is not connected', async () => {
    const storage = memoryStorageAdapter<TestItem>([])
    const setup = vi.spyOn(storage, 'setup')
    const host = new WorkerDataAdapterHost<TestItem>(null, { id: 'shared', storage: () => storage })
    const pair = createMessagePair()

    await (host as any).handleMessage('shared', 'a', 'registerCollection', ['items', []])
    await (host as any).handleMessage(
      'shared',
      'b',
      'registerCollection',
      ['items', []],
      pair.hostEndpoint,
    )
    expect(setup).not.toHaveBeenCalled()
    expect(pair.toClient).toEqual([
      expect.objectContaining({ id: 'b', type: 'response', error: null }),
    ])

    const disconnect = host.connect(pair.hostEndpoint)
    await (host as any).handleMessage('shared', 'c', 'registerCollection', ['items', []], pair.hostEndpoint)
    const stranger = createMessagePair()
    await (host as any).handleMessage(
      'shared',
      'd',
      'registerQuery',
      ['items', {}, {}],
      stranger.hostEndpoint,
    )
    expect(stranger.toClient).toEqual([
      expect.objectContaining({ id: 'd', type: 'response', error: null }),
    ])
    await (host as any).handleMessage(
      'shared',
      'e',
      'unregisterQuery',
      ['items', { name: 'unknown' }, {}],
      pair.hostEndpoint,
    )
    expect(pair.toClient.at(-1)).toEqual(expect.objectContaining({ id: 'e', error: null }))
    await disconnect()
  })

  it('keeps a collection registered again while its release waits for the setup', async () => {
    const storage = memoryStorageAdapter<TestItem>([])
    const pendingSetup = Promise.withResolvers<void>()
    const setup = vi.spyOn(storage, 'setup').mockImplementationOnce(() => pendingSetup.promise)
    const host = new WorkerDataAdapterHost<TestItem>(null, { id: 'shared', storage: () => storage })
    const first = createMessagePair()
    const second = createMessagePair()
    host.connect(first.hostEndpoint)
    host.connect(second.hostEndpoint)

    const call = (
      endpoint: WorkerDataAdapterHostEndpoint,
      id: string,
      method: string,
      args: unknown[],
    ) => (host as any).handleMessage('shared', id, method, args, endpoint) as Promise<void>

    const registered = call(first.hostEndpoint, 'register-first', 'registerCollection', ['items', []])
    const released = call(first.hostEndpoint, 'release-first', 'unregisterCollection', ['items'])
    await Promise.resolve()
    const registeredAgain = call(second.hostEndpoint, 'register-second', 'registerCollection', ['items', []])
    pendingSetup.resolve()
    await Promise.all([registered, released, registeredAgain])
    expect(setup).toHaveBeenCalledTimes(2)

    await call(second.hostEndpoint, 'insert', 'insert', ['items', [[{ id: '1' }]]])
    expect(second.toClient.at(-1)).toEqual(expect.objectContaining({ id: 'insert', error: null }))
  })

  it('drops the update of a query unregistered while it was being answered', async () => {
    const storage = memoryStorageAdapter<TestItem>([])
    const host = new WorkerDataAdapterHost<TestItem>(null, { id: 'shared', storage: () => storage })
    const pair = createMessagePair()
    host.connect(pair.hostEndpoint)
    const call = (id: string, method: string, args: unknown[]) =>
      (host as any).handleMessage('shared', id, method, args, pair.hostEndpoint) as Promise<void>
    await call('register', 'registerCollection', ['items', []])

    const registered = call('query', 'registerQuery', ['items', {}, {}])
    const unregistered = call('unquery', 'unregisterQuery', ['items', {}, {}])
    await Promise.all([registered, unregistered])
    expect(pair.toClient.filter(message => message.type === 'queryUpdate')).toEqual([])
  })

  it('ignores a request when it was created without an endpoint', async () => {
    const host = new WorkerDataAdapterHost<TestItem>(null, {
      id: 'shared',
      storage: () => memoryStorageAdapter<TestItem>([]),
    })
    await expect((host as any).handleMessage('shared', 'a', 'isReady', ['items']))
      .resolves.toBeUndefined()
  })
})
