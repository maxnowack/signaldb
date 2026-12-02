import {
  Collection,
  DefaultDataAdapter,
  WorkerDataAdapter,
  WorkerDataAdapterHost,
} from '@signaldb/core'
import type { DataAdapter } from '@signaldb/core'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import memoryStorageAdapter from '../../core/__tests__/helpers/memoryStorageAdapter'
import { SyncManager, createSyncCoordinator } from '../src'
import type { SyncCoordinator } from '../src'
import createLockManager from './helpers/createLockManager'
import createMessagePair from './helpers/createMessagePair'

interface Item {
  id: string,
  name: string,
  note?: string,
}

type Server = Map<string, Item>

beforeAll(() => {
  if (!globalThis.navigator?.locks) vi.stubGlobal('navigator', { locks: createLockManager() })
})

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/**
 * Creates a shared host, as a SharedWorker would hold it, and a function to open instances on it.
 * @param server - The items the fake server holds.
 * @returns The function to open an instance and the server log.
 */
function createApp(server: Server = new Map()) {
  const name = `app-${crypto.randomUUID()}`
  const storages = new Map<string, ReturnType<typeof memoryStorageAdapter>>()
  const host = new WorkerDataAdapterHost<any>(null, {
    id: 'shared',
    storage: (collectionName) => {
      const storage = storages.get(collectionName) ?? memoryStorageAdapter()
      storages.set(collectionName, storage)
      return storage
    },
  })
  const log = {
    pulls: [] as string[],
    pushes: [] as string[],
    listeners: [] as string[],
    remoteChange: new Map<string, () => Promise<void>>(),
  }

  const openInstance = (instance: string, overrides: {
    pull?: () => Promise<{ items: Item[] }>,
    coordinator?: SyncCoordinator,
    changeRecordDelay?: number,
    isListeningFailing?: boolean,
  } = {}) => {
    const pair = createMessagePair((message: { method?: string, args?: unknown[] }) =>
      (message.method === 'insert' && message.args?.[0] === 'default-sync-manager-changes'
        ? overrides.changeRecordDelay ?? 0
        : 0))
    const disconnect = host.connect(pair.hostEndpoint)
    const dataAdapter = new WorkerDataAdapter(pair.clientEndpoint, { id: 'shared' })
    const coordinator = overrides.coordinator ?? createSyncCoordinator(name)
    const collection = new Collection<Item>('items', coordinator.wrap(dataAdapter))
    const errors: Error[] = []
    const manager = new SyncManager<Record<string, any>, Item>({
      dataAdapter,
      coordinator,
      debounceTime: 0,
      onError: (_, error) => {
        errors.push(error)
      },
      pull: async () => {
        log.pulls.push(instance)
        return overrides.pull ? overrides.pull() : { items: server.values().toArray() }
      },
      push: async (_, { changes }) => {
        log.pushes.push(instance)
        for (const item of [...changes.added, ...changes.modified]) server.set(item.id, item)
        for (const item of changes.removed) server.delete(item.id)
      },
      registerRemoteChange: (_, onChange) => {
        if (overrides.isListeningFailing) throw new Error('no connection')
        log.listeners.push(instance)
        log.remoteChange.set(instance, () => onChange())
        return () => {
          log.remoteChange.delete(instance)
        }
      },
    })
    manager.addCollection(collection, { name: 'items' })
    let isClosed = false
    const close = async () => {
      if (isClosed) return
      isClosed = true
      await manager.dispose()
      await collection.dispose()
      await disconnect()
    }
    cleanups.push(close)
    return { manager, collection, errors, close }
  }

  return { openInstance, log, server }
}

const waitFor = (assertion: () => void | Promise<void>) =>
  vi.waitFor(assertion, { timeout: 3000, interval: 5 })

const settle = () => new Promise(resolve => setTimeout(resolve, 50))

describe('SyncManager with a coordinator', () => {
  it('elects exactly one leading instance that listens for remote changes', async () => {
    const { openInstance, log } = createApp()
    const first = openInstance('first')
    await waitFor(() => expect(first.manager.isLeader()).toBe(true))
    const second = openInstance('second')
    await settle()
    expect(second.manager.isLeader()).toBe(false)
    expect(log.listeners).toEqual(['first'])
  })

  it('pulls once per remote change, however many instances are open', async () => {
    const server: Server = new Map([['1', { id: '1', name: 'one' }]])
    const { openInstance, log } = createApp(server)
    const first = openInstance('first')
    await waitFor(() => expect(first.manager.isLeader()).toBe(true))
    const second = openInstance('second')
    openInstance('third')
    await settle()

    server.set('2', { id: '2', name: 'two' })
    await log.remoteChange.get('first')?.()
    expect(log.pulls).toEqual(['first'])
    await waitFor(async () => {
      await expect(second.collection.find({}, { async: true }).count()).resolves.toBe(2)
    })
  })

  it('pushes a write of a following instance exactly once, from the leading instance', async () => {
    const { openInstance, log, server } = createApp()
    const first = openInstance('first')
    await waitFor(() => expect(first.manager.isLeader()).toBe(true))
    const second = openInstance('second')
    await settle()

    await second.collection.insert({ id: 'x', name: 'from the second instance' })
    await waitFor(() => expect(server.get('x')).toEqual({ id: 'x', name: 'from the second instance' }))
    await settle()
    expect(log.pushes).toEqual(['first'])
  })

  it('never lets pulled data replace a write that is not recorded yet', async () => {
    const server: Server = new Map([['a', { id: 'a', name: 'old' }]])
    let pullGate: Promise<void> | undefined
    const { openInstance } = createApp(server)
    const first = openInstance('first', {
      pull: async () => {
        const items = structuredClone(server.values().toArray())
        if (pullGate) await pullGate
        return { items }
      },
    })
    await waitFor(() => expect(first.manager.isLeader()).toBe(true))
    await first.manager.sync('items')
    // the second instance is slow to record its changes
    const second = openInstance('second', { changeRecordDelay: 100 })
    await settle()

    const seen: string[] = []
    const stop = second.collection.find({}).observeChanges({
      added: (item) => {
        seen.push(`added ${item.id}:${item.name}`)
      },
      changed: (item) => {
        seen.push(`changed ${item.id}:${item.name}`)
      },
      removed: (item) => {
        seen.push(`removed ${item.id}`)
      },
    })
    cleanups.push(stop)
    await waitFor(() => expect(seen).toEqual(['added a:old']))

    // meanwhile, someone else changed another field of the item on the server
    server.set('a', { id: 'a', name: 'old', note: 'remote' })
    const pull = Promise.withResolvers<void>()
    pullGate = pull.promise
    const syncing = first.manager.sync('items')
    await settle()
    // the pulled data, from before the writes, arrives right after the first write
    second.collection.once('changed', () => {
      pullGate = undefined
      pull.resolve()
    })
    await second.collection.updateOne({ id: 'a' }, { $set: { name: 'new' } })
    await second.collection.insert({ id: 'b', name: 'new' })
    await syncing

    await waitFor(() => expect(server.get('b')).toEqual({ id: 'b', name: 'new' }))
    await waitFor(() => expect(server.get('a')).toEqual({ id: 'a', name: 'new', note: 'remote' }))
    await settle()
    expect(seen).toContain('changed a:new')
    expect(seen).toContain('added b:new')
    expect(seen.filter(entry => entry === 'changed a:old' || entry.startsWith('removed')))
      .toEqual([])
    await expect(second.collection.findOne({ id: 'a' }, { async: true }))
      .resolves.toEqual({ id: 'a', name: 'new', note: 'remote' })
  })

  it('hands over to a following instance, which pushes what is pending and catches up', async () => {
    const server: Server = new Map()
    const { openInstance, log } = createApp(server)
    const first = openInstance('first')
    await waitFor(() => expect(first.manager.isLeader()).toBe(true))
    const second = openInstance('second')
    await settle()

    await first.close()
    await waitFor(() => expect(second.manager.isLeader()).toBe(true))
    await waitFor(() => expect(log.listeners).toEqual(['first', 'second']))
    await waitFor(() => expect(log.pulls).toContain('second'))

    await second.collection.insert({ id: 'y', name: 'after the hand-over' })
    await waitFor(() => expect(server.has('y')).toBe(true))
    await waitFor(async () => {
      await expect(second.manager.isSyncing('items', true)).resolves.toBe(false)
    })
  })

  it('lets a following instance request a sync from the leading instance and wait for it', async () => {
    const server: Server = new Map([['1', { id: '1', name: 'one' }]])
    const { openInstance, log } = createApp(server)
    const first = openInstance('first')
    await waitFor(() => expect(first.manager.isLeader()).toBe(true))
    const second = openInstance('second')
    await settle()

    await second.manager.sync('items')
    expect(log.pulls).toEqual(['first'])
    await expect(second.collection.find({}, { async: true }).count()).resolves.toBe(1)
    await second.manager.pushChanges('items')
    expect(log.pulls).toEqual(['first'])
  })

  it('rejects a requested sync with the error of the leading instance', async () => {
    const { openInstance } = createApp()
    const first = openInstance('first', {
      pull: () => Promise.reject(new Error('offline')),
    })
    await waitFor(() => expect(first.manager.isLeader()).toBe(true))
    const second = openInstance('second')
    await settle()

    await expect(second.manager.sync('items')).rejects.toThrow('offline')
  })

  it('rejects a requested sync when the waiting sync manager is disposed', async () => {
    const coordinator: SyncCoordinator = {
      ...createSyncCoordinator('never-leads'),
      elect: (onChange) => {
        onChange(false)
        return () => { /* nothing to give up */ }
      },
    }
    const { openInstance } = createApp()
    const instance = openInstance('instance', { coordinator })
    const syncing = instance.manager.sync('items')
    await settle()
    await instance.close()
    await expect(syncing).rejects.toThrow('SyncManager is disposed')
  })

  it('stops listening when another instance is elected', async () => {
    let report: ((isLeader: boolean) => void) | undefined
    const coordinator: SyncCoordinator = {
      ...createSyncCoordinator('switching'),
      elect: (onChange) => {
        report = onChange
        onChange(true)
        return () => { /* nothing to give up */ }
      },
    }
    const { openInstance, log } = createApp()
    const instance = openInstance('instance', { coordinator })
    await waitFor(() => expect(log.remoteChange.has('instance')).toBe(true))
    report?.(false)
    await waitFor(() => expect(log.remoteChange.has('instance')).toBe(false))
    expect(instance.manager.isLeader()).toBe(false)
    report?.(false)
    expect(instance.manager.isLeader()).toBe(false)
  })

  it('reports a failure to take over the lead to onError', async () => {
    const coordinator: SyncCoordinator = {
      ...createSyncCoordinator('failing'),
      elect: (onChange) => {
        onChange(false)
        setTimeout(() => onChange(true), 20)
        return () => { /* nothing to give up */ }
      },
    }
    const { openInstance } = createApp()
    const instance = openInstance('instance', { coordinator, isListeningFailing: true })
    await waitFor(() => expect(instance.errors.map(error => error.message)).toEqual(['no connection']))
  })

  it('reports a failed catch-up sync after a take-over once', async () => {
    const coordinator: SyncCoordinator = {
      ...createSyncCoordinator('failing-catch-up'),
      elect: (onChange) => {
        onChange(false)
        setTimeout(() => onChange(true), 20)
        return () => { /* nothing to give up */ }
      },
    }
    const { openInstance } = createApp()
    const instance = openInstance('instance', {
      coordinator,
      pull: () => Promise.reject(new Error('offline')),
    })
    await waitFor(() => expect(instance.errors.map(error => error.message)).toEqual(['offline']))
    await settle()
    expect(instance.errors).toHaveLength(1)
  })

  it('stops listening again when the collection is paused while registering', async () => {
    const registration = Promise.withResolvers<void>()
    let isRegistering = false
    const cleanup = vi.fn()
    const manager = new SyncManager<Record<string, any>, Item>({
      pull: async () => ({ items: [] }),
      push: async () => { /* not called */ },
      registerRemoteChange: async () => {
        isRegistering = true
        await registration.promise
        return cleanup
      },
    })
    const collection = new Collection<Item>('paused', new DefaultDataAdapter())
    cleanups.push(() => collection.dispose(), () => manager.dispose())
    manager.addCollection(collection, { name: 'paused' })
    await waitFor(() => expect(isRegistering).toBe(true))
    await manager.pauseSync('paused')
    registration.resolve()
    await waitFor(() => expect(cleanup).toHaveBeenCalledOnce())
  })

  it('needs a data adapter for its pending changes', () => {
    expect(() => new SyncManager({
      coordinator: createSyncCoordinator('without-adapter'),
      pull: async () => ({ items: [] }),
      push: async () => { /* not called */ },
    })).toThrow('needs a dataAdapter that all instances share')
  })

  it('notifies reactive readers of isLeader', async () => {
    const notify = vi.fn()
    const depend = vi.fn()
    let isInScope = false
    let report: ((isLeader: boolean) => void) | undefined
    const coordinator: SyncCoordinator = {
      ...createSyncCoordinator('reactive'),
      elect: (onChange) => {
        report = onChange
        return () => { /* nothing to give up */ }
      },
    }
    const manager = new SyncManager({
      coordinator,
      dataAdapter: new DefaultDataAdapter(),
      reactivity: { create: () => ({ depend, notify }), isInScope: () => isInScope },
      pull: async () => ({ items: [] }),
      push: async () => { /* not called */ },
    })
    cleanups.push(() => manager.dispose())
    expect(manager.isLeader()).toBe(false)
    expect(depend).not.toHaveBeenCalled()
    isInScope = true
    expect(manager.isLeader()).toBe(false)
    expect(depend).toHaveBeenCalledOnce()
    report?.(true)
    expect(manager.isLeader()).toBe(true)
    expect(notify).toHaveBeenCalledOnce()
  })
})

describe('createSyncCoordinator', () => {
  it('lets every instance lead and coordinates nothing without Web Locks', async () => {
    vi.stubGlobal('navigator', undefined)
    cleanups.push(() => {
      vi.unstubAllGlobals()
      if (!globalThis.navigator?.locks) vi.stubGlobal('navigator', { locks: createLockManager() })
    })
    const coordinator = createSyncCoordinator('no-locks')
    const onChange = vi.fn()
    coordinator.elect(onChange)()
    expect(onChange).toHaveBeenCalledWith(true)
    coordinator.hold()()
    await expect(coordinator.exclusive(async () => 'ran')).resolves.toBe('ran')
  })

  it('keeps writes of other instances waiting while one instance runs exclusively', async () => {
    const leader = createSyncCoordinator('gate')
    const follower = createSyncCoordinator('gate')
    const order: string[] = []
    const backend = new DefaultDataAdapter()
    const collection = new Collection<Item>('gated', follower.wrap(backend))
    cleanups.push(() => collection.dispose())

    const finish = Promise.withResolvers<void>()
    const exclusive = leader.exclusive(async () => {
      order.push('exclusive start')
      await finish.promise
      order.push('exclusive end')
    })
    await waitFor(() => expect(order).toEqual(['exclusive start']))
    const write = (async () => {
      await collection.insert({ id: '1', name: 'one' })
      order.push('write')
    })()
    await settle()
    expect(order).toEqual(['exclusive start'])
    finish.resolve()
    await Promise.all([exclusive, write])
    expect(order).toEqual(['exclusive start', 'exclusive end', 'write'])
  })

  it('waits with an exclusive run until every hold of other instances is released', async () => {
    const leader = createSyncCoordinator('holds')
    const follower = createSyncCoordinator('holds')
    const order: string[] = []
    const release = follower.hold()
    await settle()
    const exclusive = leader.exclusive(async () => {
      order.push('exclusive')
    })
    await settle()
    expect(order).toEqual([])
    release()
    release()
    await exclusive
    expect(order).toEqual(['exclusive'])
  })

  it('releases a hold that ended before the lock was granted', async () => {
    const leader = createSyncCoordinator('early-release')
    const follower = createSyncCoordinator('early-release')
    const finish = Promise.withResolvers<void>()
    let isRunning = false
    const exclusive = leader.exclusive(async () => {
      isRunning = true
      await finish.promise
    })
    await waitFor(() => expect(isRunning).toBe(true))
    follower.hold()()
    finish.resolve()
    await exclusive
    await settle()
    await expect(leader.exclusive(async () => 'free')).resolves.toBe('free')
  })

  it('lets writes of the instance that runs exclusively through', async () => {
    const coordinator = createSyncCoordinator('own-writes')
    const backend = new DefaultDataAdapter()
    const collection = new Collection<Item>('own', coordinator.wrap(backend))
    cleanups.push(() => collection.dispose())
    await coordinator.exclusive(async () => {
      await collection.insert({ id: '1', name: 'one' })
      await collection.updateMany({}, { $set: { name: 'many' } })
      await collection.replaceOne({ id: '1' }, { name: 'replaced' })
      await collection.removeMany({ id: 'none' })
    })
    await expect(collection.findOne({ id: '1' }, { async: true }))
      .resolves.toEqual({ id: '1', name: 'replaced' })
  })

  it('forwards every method to the wrapped backend', async () => {
    const coordinator = createSyncCoordinator('forwarding')
    const methods = [
      'insert',
      'updateOne',
      'updateMany',
      'replaceOne',
      'removeOne',
      'removeMany',
      'registerQuery',
      'unregisterQuery',
      'getQueryState',
      'getQueryError',
      'getQueryResult',
      'executeQuery',
      'onQueryStateChange',
      'dispose',
      'isReady',
    ] as const
    const backend = Object.fromEntries(methods.map(method => [method, vi.fn(async () => method)]))
    const wrapped = coordinator.wrap({
      createCollectionBackend: () => backend,
    } as unknown as DataAdapter).createCollectionBackend({} as never, []) as unknown as Record<
      string,
      (...parameters: unknown[]) => Promise<string>
    >
    for (const method of methods) {
      await expect(wrapped[method]('first', 'second', 'third')).resolves.toBe(method)
      expect(backend[method]).toHaveBeenCalledOnce()
    }
  })

  it('passes retryQuery through only when the wrapped backend has it', () => {
    const coordinator = createSyncCoordinator('retry')
    const retryQuery = vi.fn()
    const backend = {
      createCollectionBackend: () => ({ retryQuery }),
    } as unknown as DataAdapter
    const plain = { createCollectionBackend: () => ({}) } as unknown as DataAdapter
    const wrapped = coordinator.wrap(backend).createCollectionBackend({} as never, [])
    wrapped.retryQuery?.({}, {})
    expect(retryQuery).toHaveBeenCalledOnce()
    expect(coordinator.wrap(plain).createCollectionBackend({} as never, []).retryQuery)
      .toBeUndefined()
  })

  it('gives up waiting for the lead when it leaves the election', async () => {
    const first = createSyncCoordinator('leaving')
    const second = createSyncCoordinator('leaving')
    const firstChanges: boolean[] = []
    const secondChanges: boolean[] = []
    const leaveFirst = first.elect((isLeader) => {
      firstChanges.push(isLeader)
    })
    await waitFor(() => expect(firstChanges).toEqual([true]))
    const leaveSecond = second.elect((isLeader) => {
      secondChanges.push(isLeader)
    })
    await waitFor(() => expect(secondChanges).toEqual([false]))
    leaveSecond()
    leaveFirst()
    await settle()
    expect(secondChanges).toEqual([false])
  })
})
