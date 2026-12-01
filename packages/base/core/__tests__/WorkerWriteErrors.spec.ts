import { describe, it, expect } from 'vitest'
import Collection from '../src/Collection'
import WorkerDataAdapter from '../src/WorkerDataAdapter'
import WorkerDataAdapterHost from '../src/WorkerDataAdapterHost'
import type { WorkerDataAdapterEndpoint } from '../src/WorkerDataAdapter'
import type { WorkerDataAdapterHostEndpoint } from '../src/WorkerDataAdapterHost'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'
import createReactiveScope from './helpers/createReactiveScope'

const scope = createReactiveScope()

interface Claim {
  id: string,
  by: string,
}

/**
 * Endpoints that pass messages the way `postMessage` does: structurally cloned, so an `Error` in a
 * result crosses as an `Error`, and asynchronously.
 * @returns The host and client endpoints.
 */
function createStructuredClonePair() {
  const hostListeners: ((event: MessageEvent) => void)[] = []
  const clientListeners: ((event: MessageEvent) => void)[] = []
  const deliver = (listeners: ((event: MessageEvent) => void)[], data: unknown) => {
    const payload = structuredClone(data)
    queueMicrotask(() => {
      for (const listener of listeners) listener({ data: payload } as MessageEvent)
    })
  }
  const hostEndpoint: WorkerDataAdapterHostEndpoint = {
    addEventListener: (type, listener) => {
      if (type === 'message') hostListeners.push(listener as (event: MessageEvent) => void)
    },
    postMessage: (message: unknown) => deliver(clientListeners, message),
  }
  const clientEndpoint: WorkerDataAdapterEndpoint = {
    addEventListener: (type, listener) => {
      if (type === 'message') clientListeners.push(listener)
    },
    removeEventListener: (type, listener) => {
      if (type !== 'message') return
      const index = clientListeners.indexOf(listener)
      if (index !== -1) clientListeners.splice(index, 1)
    },
    postMessage: (message: unknown) => deliver(hostListeners, message),
    terminate: () => {},
  }
  return { hostEndpoint, clientEndpoint }
}

const setup = async () => {
  const pair = createStructuredClonePair()
  const storage = memoryStorageAdapter<Claim>([])
  new WorkerDataAdapterHost(pair.hostEndpoint, { id: 'write-errors', storage: () => storage })
  const adapter = new WorkerDataAdapter(pair.clientEndpoint, { id: 'write-errors' })
  const claims = new Collection<Claim>('claims', adapter, { indices: [], reactivity: scope.reactivity })
  await Promise.resolve(claims.isReady())
  return { claims, storage }
}

const outcome = async (write: Promise<unknown>) => {
  try {
    await write
    return 'inserted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

describe('worker writes the host refuses', () => {
  it('rejects an insert of an id that is already stored', async () => {
    const { claims, storage } = await setup()
    await claims.insert({ id: 'grant-1', by: 'first' })

    await expect(claims.insert({ id: 'grant-1', by: 'second' })).rejects.toThrow('Item with id grant-1 already exists')
    const items = await storage.readAll()
    expect(items).toEqual([{ id: 'grant-1', by: 'first' }])
  })

  it('lets the first of two inserts of one id in the same batch win and refuses the second', async () => {
    const { claims, storage } = await setup()

    const results = await Promise.all([
      outcome(claims.insert({ id: 'grant-1', by: 'first' })),
      outcome(claims.insert({ id: 'grant-1', by: 'second' })),
      outcome(claims.insert({ id: 'grant-2', by: 'unrelated' })),
    ])

    expect(results).toEqual(['inserted', 'Item with id grant-1 already exists', 'inserted'])
    const items = await storage.readAll()
    expect(items).toEqual([{ id: 'grant-1', by: 'first' }, { id: 'grant-2', by: 'unrelated' }])
  })

  it('rejects an update that would move an item onto an id that is taken', async () => {
    const { claims } = await setup()
    await claims.insert({ id: 'a', by: 'first' })
    await claims.insert({ id: 'b', by: 'second' })

    await expect(claims.updateOne({ id: 'b' }, { $set: { id: 'a' } })).rejects.toThrow('Item with id a already exists')
  })
})
