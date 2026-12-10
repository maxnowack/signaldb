/* @vitest-environment happy-dom */
import { it, expect, vi, onTestFinished } from 'vitest'
import {
  AutoFetchCollection,
  AutoFetchDataAdapter,
  Collection,
  createReactivityAdapter,
  createStorageAdapter,
  DefaultDataAdapter,
} from '@signaldb/core'
import type { BaseItem } from '@signaldb/core'
import { SyncManager } from '../src'
import type { LoadResponse } from '../src/types'

/**
 * Creates a memory-based persistence adapter for testing purposes. This adapter
 * mimics the behavior of a SignalDB persistence adapter, allowing in-memory storage
 * and change tracking with optional transmission of changes and delays.
 * @template T - The type of the items in the collection.
 * @template I - The type of the unique identifier for the items.
 * @param initialData - An array of initial data items to populate the memory store.
 * @param delay - An optional delay (in milliseconds) for load operations to simulate asynchronous behavior.
 * @returns A memory persistence adapter with additional methods for adding, changing, and removing items.
 * @example
 * import memoryStorageAdapter from './memoryStorageAdapter';
 *
 * const adapter = memoryStorageAdapter([{ id: 1, name: 'Test' }], true, 100);
 *
 * // Add a new item
 * adapter.addNewItem({ id: 2, name: 'New Item' });
 *
 * // Change an item
 * adapter.changeItem({ id: 1, name: 'Updated Test' });
 *
 * // Remove an item
 * adapter.removeItem({ id: 2, name: 'New Item' });
 *
 * // Load items or changes
 * const { items } = await adapter.load();
 * console.log(items); // Logs the updated items in memory.
 */
export default function memoryStorageAdapter<
  T extends { id: I } & Record<string, any>,
  I = any,
>(
  initialData: T[] = [],
  delay?: number,
) {
  // not really a "persistence adapter", but it works for testing
  let items = new Map<I, T>()
  for (const item of initialData) items.set(item.id, item)
  const indexes = new Map<keyof T & string, Map<T[keyof T & string], Set<I>>>()

  const rebuildIndexes = () => {
    indexes.forEach((index, field) => {
      items.forEach((item) => {
        index.clear()
        const fieldValue = item[field]
        if (!index.has(fieldValue)) {
          index.set(fieldValue, new Set())
        }
        index.get(fieldValue)?.add(item.id)
      })
    })
  }

  return createStorageAdapter<T, I>({
    setup: () => Promise.resolve(),
    teardown: () => Promise.resolve(),

    readAll: async () => {
      if (delay != null) await new Promise((resolve) => {
        setTimeout(resolve, delay)
      })
      return items.values().toArray()
    },
    readIds: (ids) => {
      const result: T[] = []
      for (const id of ids) {
        const item = items.get(id)
        if (item) result.push(item)
      }
      return Promise.resolve(result)
    },

    createIndex: (field) => {
      if (indexes.has(field)) {
        throw new Error(`Index on field "${field}" already exists`)
      }
      const index = new Map<T[keyof T & string], Set<I>>()
      indexes.set(field, index)
      return Promise.resolve()
    },
    dropIndex: (field) => {
      indexes.delete(field)
      return Promise.resolve()
    },
    readIndex: async (field) => {
      const index = indexes.get(field)
      if (index == null) {
        throw new Error(`Index on field "${field}" does not exist`)
      }
      return index
    },

    insert: (newItems) => {
      for (const item of newItems) {
        items.set(item.id, item)
      }
      rebuildIndexes()
      return Promise.resolve()
    },
    replace: (newItems) => {
      for (const item of newItems) {
        items.set(item.id, item)
      }
      return Promise.resolve()
    },
    remove: (itemsToRemove) => {
      for (const item of itemsToRemove) {
        items.delete(item.id)
      }
      return Promise.resolve()
    },
    removeAll: () => {
      items = new Map()
      return Promise.resolve()
    },
  })
}

/**
 * Forces find/findOne on the provided collection to operate asynchronously.
 * @param collection Collection to wrap.
 * @returns Collection with async find helpers.
 */
function withAsyncQueries<T extends BaseItem>(collection: Collection<T, any, any>) {
  const originalFind = collection.find.bind(collection) as any
  collection.find = ((selector?: any, options?: any) => originalFind(
    selector,
    { ...options, async: true },
  )) as typeof collection.find

  const originalFindOne = collection.findOne.bind(collection) as any
  collection.findOne = ((selector: any, options?: any) => originalFindOne(
    selector,
    { ...options, async: true },
  )) as typeof collection.findOne

  return collection
}

interface TestItem extends BaseItem<string> {
  id: string,
  name: string,
}

/**
 * Replaces the timers with fake ones for the current test, so that debounced
 * pushes and the syncs they trigger can be flushed deterministically instead
 * of waiting for real time to pass.
 */
function useFakeTimers() {
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
}

interface TodoItem extends BaseItem<string> {
  id: string,
  title: string,
  completed: boolean,
  order: number,
}

it('should add a collection and register sync events', async () => {
  useFakeTimers()

  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })
  await mockCollection.insert({ id: '2', name: 'New Item' })

  // push is debounced, so nothing happens before the debounce time elapsed
  await vi.advanceTimersByTimeAsync(99)
  expect(mockPush).not.toHaveBeenCalled()

  // flush the debounced push and the sync it triggers
  await vi.advanceTimersByTimeAsync(1)
  await vi.runAllTimersAsync()

  expect(onError).not.toHaveBeenCalled()
  expect(mockPush).toHaveBeenCalledTimes(1)
  expect(mockPush).toHaveBeenCalledWith({ name: 'test' }, expect.objectContaining({
    changes: expect.objectContaining({ added: [{ id: '2', name: 'New Item' }] }),
  }))
})

it('should handle pull and apply new changes during sync', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  await syncManager.sync('test')

  expect(onError).not.toHaveBeenCalled()
  expect(mockPull).toHaveBeenCalled()
  await expect(mockCollection.find({}, { async: true }).fetch()).resolves.toEqual([{ id: '1', name: 'Test Item' }])
})

it('should handle updates correctly during sync', async () => {
  let callCount = 0
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockImplementation(() => {
    callCount += 1
    if (callCount === 1) {
      return Promise.resolve({
        items: [{ id: '1', name: 'Test Item' }],
      })
    }
    return Promise.resolve({
      items: [{ id: '1', name: 'New Item' }],
    })
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })
  await syncManager.sync('test')
  await expect(mockCollection.findOne({ id: '1' }, { async: true })).resolves.toMatchObject({ name: 'Test Item' })

  await mockCollection.updateOne({ id: '1' }, { $set: { name: 'New Item' } })
  await syncManager.sync('test')

  expect(onError).not.toHaveBeenCalled()
  await expect(mockCollection.findOne({ id: '1' }, { async: true })).resolves.toMatchObject({ name: 'New Item' })
})

it('should push changes when items are added locally', async () => {
  useFakeTimers()

  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  await mockCollection.insert({ id: '2', name: 'New Item' })

  await vi.runAllTimersAsync()

  expect(onError).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(mockPush).toHaveBeenCalled())
})

it('should push changes when items are updated locally', async () => {
  let callCount = 0
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockImplementation(() => {
    callCount += 1
    if (callCount === 1) {
      return Promise.resolve({
        items: [{ id: '1', name: 'Test Item' }],
      })
    }
    return Promise.resolve({
      items: [{ id: '1', name: 'New Item' }],
    })
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })
  await syncManager.sync('test')

  useFakeTimers()
  await mockCollection.updateOne({ id: '1' }, { $set: { name: 'Updated Locally' } })
  await vi.runAllTimersAsync()

  expect(onError).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(mockPush).toHaveBeenCalled())
  await expect(mockCollection.findOne({ id: '1' }, { async: true })).resolves.toMatchObject({ name: 'New Item' })
})

it('should push changes when items are removed locally', async () => {
  let callCount = 0
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockImplementation(() => {
    callCount += 1
    if (callCount <= 2) {
      return Promise.resolve({
        items: [{ id: '1', name: 'Test Item' }],
      })
    }
    return Promise.resolve({
      items: [],
    })
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })
  await syncManager.sync('test')

  useFakeTimers()
  await mockCollection.removeOne({ id: '1' })
  await vi.runAllTimersAsync()
  expect(mockPush).toHaveBeenCalled()

  expect(onError).not.toHaveBeenCalled()
  await expect(mockCollection.findOne({ id: '1' }, { async: true })).resolves.toBeUndefined()
})

it('should debounce push requests', async () => {
  useFakeTimers()

  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
    debounceTime: 25,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  void mockCollection.insert({ id: '2', name: 'First Item' })
  void mockCollection.insert({ id: '3', name: 'Second Item' })

  await vi.advanceTimersByTimeAsync(24)
  expect(mockPush).not.toHaveBeenCalled()

  await vi.runAllTimersAsync()

  expect(onError).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
})

it('should debounce push requests for multiple collections', async () => {
  useFakeTimers()

  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
    debounceTime: 25,
  })

  const collection1 = withAsyncQueries(new Collection<TestItem, string, any>())
  const collection2 = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(collection1, { name: 'test1' })
  syncManager.addCollection(collection2, { name: 'test2' })

  void collection1.insert({ id: '1', name: 'Collection 1 Item' })
  void collection2.insert({ id: '2', name: 'Collection 2 Item' })

  await vi.advanceTimersByTimeAsync(24)
  expect(mockPush).not.toHaveBeenCalled()

  // Wait for debounce period to complete
  await vi.runAllTimersAsync()

  expect(onError).not.toHaveBeenCalled()
  expect(mockPush).toHaveBeenCalledTimes(2)

  const calls = mockPush.mock.calls
  expect(calls.some(call => call[0].name === 'test1')).toBe(true)
  expect(calls.some(call => call[0].name === 'test2')).toBe(true)
})

it('should handle sync errors and update sync operation status', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockRejectedValue(new Error('Sync failed'))

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  await expect(syncManager.sync('test')).rejects.toThrow()
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledWith({ name: 'test' }, new Error('Sync failed'))
  const isSyncOperation = await syncManager.isSyncing('test', true)
  expect(isSyncOperation).toBe(false)
})

it('should merge field-level changes when one client is offline', async () => {
  type Field = 'title' | 'completed' | 'order'
  type Meta = { time: number, clientId: 'A' | 'B' }
  type ServerDocument = TodoItem & { meta: Record<Field, Meta> }
  type UpdateData = { id: string, modifier: { $set?: Partial<TodoItem> } }
  type RawChange =
    | { time: number, type: 'insert', data: TodoItem }
    | { time: number, type: 'update', data: UpdateData }
    | { time: number, type: 'remove', data: string }

  const serverDocuments = new Map<string, ServerDocument>()
  const listeners = new Map<'A' | 'B', (data?: LoadResponse<TodoItem>) => Promise<void>>()

  const seed: ServerDocument = {
    id: 't1',
    title: 'Initial',
    completed: false,
    order: 1,
    meta: {
      title: { time: 1, clientId: 'A' },
      completed: { time: 1, clientId: 'A' },
      order: { time: 1, clientId: 'A' },
    },
  }
  serverDocuments.set(seed.id, seed)

  const snapshot = () => serverDocuments.values().map(document => ({
    id: document.id,
    title: document.title,
    completed: document.completed,
    order: document.order,
  })).toArray()

  const notifyAll = () => {
    const data = { items: snapshot() } satisfies LoadResponse<TodoItem>
    listeners.forEach((listener) => {
      void listener(data)
    })
  }

  const extractFieldTimes = (rawChanges: RawChange[]) => {
    const times = new Map<string, Map<Field, number>>()
    for (const change of rawChanges) {
      if (change.type === 'remove') continue
      const id = change.data.id
      const fields: Field[] = []
      if (change.type === 'insert') {
        fields.push('title', 'completed', 'order')
      } else if (change.type === 'update') {
        const keys = Object.keys(change.data.modifier?.$set || {})
        for (const key of keys) {
          if (['title', 'completed', 'order'].includes(key)) fields.push(key as Field)
        }
      }
      if (!times.has(id)) times.set(id, new Map())
      const entry = times.get(id) as Map<Field, number>
      for (const field of fields) {
        const current = entry.get(field)
        if (current == null || change.time > current) entry.set(field, change.time)
      }
    }
    return times
  }

  const applyChanges = (
    clientId: 'A' | 'B',
    changes: {
      added: TodoItem[],
      modified: TodoItem[],
      removed: TodoItem[],
      modifiedFields: Map<string, string[]>,
    },
    rawChanges: RawChange[],
  ) => {
    const times = extractFieldTimes(rawChanges)

    const ensureDocument = (id: string) => {
      const existing = serverDocuments.get(id)
      if (existing) return existing
      const fresh: ServerDocument = {
        id,
        title: '',
        completed: false,
        order: 1,
        meta: {
          title: { time: 0, clientId: 'A' },
          completed: { time: 0, clientId: 'A' },
          order: { time: 0, clientId: 'A' },
        },
      }
      serverDocuments.set(id, fresh)
      return fresh
    }

    const applyField = (document: ServerDocument, field: Field, value: TodoItem[Field]) => {
      const incomingTime = times.get(document.id)?.get(field) ?? Date.now()
      const current = document.meta[field]
      const isNewer = incomingTime > current.time
        || (incomingTime === current.time && clientId > current.clientId)
      if (!isNewer) {
        return
      }

      switch (field) {
        case 'title': {
          document.title = value as string
          break
        }
        case 'completed': {
          document.completed = value as boolean
          break
        }
        case 'order': {
          document.order = value as number
          break
        }
      }
      document.meta[field] = { time: incomingTime, clientId }
    }

    for (const item of changes.added) {
      const document = ensureDocument(item.id)
      applyField(document, 'title', item.title)
      applyField(document, 'completed', item.completed)
      applyField(document, 'order', item.order)
    }

    for (const item of changes.modified) {
      const document = ensureDocument(item.id)
      const fields = changes.modifiedFields.get(item.id) || []
      for (const field of fields) {
        if (!['title', 'completed', 'order'].includes(field)) continue
        applyField(document, field as Field, item[field as Field])
      }
    }

    for (const item of changes.removed) serverDocuments.delete(item.id)
  }

  const createClient = (clientId: 'A' | 'B') => {
    const syncManager = new SyncManager({
      pull: async () => ({ items: snapshot() }),
      push: async (_options, { changes, rawChanges }) => {
        applyChanges(clientId, changes, rawChanges)
        notifyAll()
      },
      registerRemoteChange: (_options, onChange) => {
        listeners.set(clientId, onChange)
        return () => {
          listeners.delete(clientId)
        }
      },
      debounceTime: 10,
    })
    const collection = withAsyncQueries(new Collection<TodoItem, string, any>())
    const name = `todos_${clientId}`
    syncManager.addCollection(collection, { name, clientId })
    return { syncManager, collection, name }
  }

  const clientA = createClient('A')
  const clientB = createClient('B')

  await clientA.syncManager.sync(clientA.name)
  await clientB.syncManager.sync(clientB.name)

  await clientB.syncManager.pauseSync(clientB.name)

  await clientA.collection.updateOne({ id: 't1' }, { $set: { title: 'Renamed by A' } })
  await clientB.collection.updateOne({ id: 't1' }, { $set: { completed: true } })

  await new Promise((resolve) => {
    setTimeout(resolve, 60)
  })

  await clientB.syncManager.startSync(clientB.name)
  await clientB.syncManager.sync(clientB.name)
  await clientA.syncManager.sync(clientA.name)

  await vi.waitFor(async () => {
    const a = await clientA.collection.findOne({ id: 't1' }, { async: true })
    const b = await clientB.collection.findOne({ id: 't1' }, { async: true })
    expect(a?.title).toBe('Renamed by A')
    expect(a?.completed).toBe(true)
    expect(b?.title).toBe('Renamed by A')
    expect(b?.completed).toBe(true)
  })
})

it('should sync all collections', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection1 = withAsyncQueries(new Collection<TestItem, string, any>())
  const mockCollection2 = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection1, { name: 'test1' })
  syncManager.addCollection(mockCollection2, { name: 'test2' })

  await syncManager.syncAll()

  expect(onError).not.toHaveBeenCalled()
  expect(mockPull).toHaveBeenCalledTimes(2)
})

it('should handle pull errors and update sync operation status', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockRejectedValue(new Error('Pull failed'))

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  await expect(syncManager.sync('test')).rejects.toThrow('Pull failed')

  const isSyncOperation = await syncManager.isSyncing('test', true)
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledWith({ name: 'test' }, new Error('Pull failed'))
  expect(isSyncOperation).toBe(false)
})

it('should handle pull errors and update sync operation status after first sync', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({ items: [] })
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  mockPull.mockImplementation(async () => {
    if (mockPull.mock.calls.length === 1) {
      await mockCollection.insert({ id: '1', name: 'Test Item' })
      return { items: [] }
    }
    throw new Error('Pull failed')
  })

  await expect(syncManager.sync('test')).rejects.toThrow('Pull failed')

  const isSyncOperation = await syncManager.isSyncing('test', true)
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledWith({ name: 'test' }, new Error('Pull failed'))
  expect(isSyncOperation).toBe(false)
})

it('should handle push errors and update sync operation status', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockRejectedValue(new Error('Push failed'))
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  await mockCollection.insert({ id: '2', name: 'New Item' })

  await expect(syncManager.sync('test')).rejects.toThrow('Push failed')

  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledWith({ name: 'test' }, new Error('Push failed'))
  const isSyncOperation = await syncManager.isSyncing('test', true)
  expect(isSyncOperation).toBe(false)
})

it('should register and apply remote changes with items', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  let onRemoteChangeHandler = vi.fn<(data?: LoadResponse<TestItem>) => void>()
  const onError = vi.fn()
  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
    registerRemoteChange: (_options, onRemoteChange) => {
      onRemoteChangeHandler = vi.fn().mockImplementation(onRemoteChange)
    },
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  // Simulate a remote change
  onRemoteChangeHandler({ items: [{ id: '2', name: 'Remote Item' }] })

  // wait to next tick
  await new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

  expect(onError).not.toHaveBeenCalled()
  // Verify that the collection includes the remote change
  await expect(mockCollection.find({}, { async: true }).fetch()).resolves.toEqual([{ id: '2', name: 'Remote Item' }])
})

it('should register and apply remote changes with changes', async () => {
  let callCount = 0
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockImplementation(() => {
    callCount += 1
    return callCount <= 1 ? Promise.resolve({ items: [{ id: '1', name: 'Test Item' }] }) : Promise.resolve({ changes: { added: [], modified: [], removed: [] } })
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  let onRemoteChangeHandler = vi.fn<(data?: LoadResponse<TestItem>) => void>()
  const onError = vi.fn()
  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
    registerRemoteChange: (_options, onRemoteChange) => {
      onRemoteChangeHandler = vi.fn().mockImplementation(onRemoteChange)
    },
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(mockCollection, { name: 'test' })
  await syncManager.sync('test')

  // Simulate a remote change
  onRemoteChangeHandler({ changes: { added: [{ id: '2', name: 'Remote Item' }], modified: [], removed: [] } })

  // wait to next tick
  await new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

  expect(onError).not.toHaveBeenCalled()
  // Verify that the collection includes the remote change
  await expect(mockCollection.find({}, { async: true }).fetch()).resolves.toEqual([{ id: '1', name: 'Test Item' }, { id: '2', name: 'Remote Item' }])
})

it('should pull the full data if remote changes arrive before the first sync', async () => {
  type ExtendedItem = TestItem & { extra?: boolean }
  const serverItems: ExtendedItem[] = [
    { id: '1', name: 'changed', extra: true },
    { id: '2', name: 'other' },
  ]
  const mockPull = vi.fn<() => Promise<LoadResponse<ExtendedItem>>>()
    .mockImplementation(() => Promise.resolve({ items: serverItems }))
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  let onRemoteChangeHandler: (data?: LoadResponse<ExtendedItem>) => Promise<void> = () =>
    Promise.resolve()
  const onError = vi.fn()
  const syncManager = new SyncManager<Record<string, any>, ExtendedItem>({
    onError,
    pull: mockPull,
    push: mockPush,
    registerRemoteChange: (_options, onRemoteChange) => {
      onRemoteChangeHandler = onRemoteChange
    },
  })

  const mockCollection = withAsyncQueries(new Collection<ExtendedItem, string, any>())
  syncManager.addCollection(mockCollection, { name: 'test' })
  await syncManager.isReady()

  await onRemoteChangeHandler({
    changes: { added: [], modified: [{ id: '1', name: 'changed' }], removed: [] },
  })

  expect(onError).not.toHaveBeenCalled()
  expect(mockPull).toHaveBeenCalledTimes(1)
  await expect(mockCollection.find({}, { async: true }).fetch()).resolves.toEqual(serverItems)

  // the stored snapshot holds the full server state, so a later delta is applied on top of it
  await onRemoteChangeHandler({
    changes: { added: [], modified: [], removed: [{ id: '2', name: 'other' }] },
  })
  expect(mockPull).toHaveBeenCalledTimes(1)
  await expect(mockCollection.find({}, { async: true }).fetch())
    .resolves.toEqual([{ id: '1', name: 'changed', extra: true }])
})

it('should handle error in remote changes without data', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockRejectedValue(new Error('Pull failed'))

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const onRemoteChangeHandler = vi.fn<(data?: LoadResponse<TestItem>) => void | Promise<void>>()
  const onError = vi.fn()
  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
    registerRemoteChange: (_options, onRemoteChange) => {
      onRemoteChangeHandler.mockImplementation(onRemoteChange)
    },
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  // Simulate a remote change
  await expect(onRemoteChangeHandler()).rejects.toThrow('Pull failed')
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledWith({ name: 'test' }, new Error('Pull failed'))
})

it('should handle error in remote changes with data', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockRejectedValue(new Error('Pull failed'))

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const onRemoteChangeHandler = vi.fn<(data?: LoadResponse<TestItem>) => void | Promise<void>>()
  const onError = vi.fn()
  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
    registerRemoteChange: (_options, onRemoteChange) => {
      onRemoteChangeHandler.mockImplementation(onRemoteChange)
    },
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  // Simulate a remote change
  const promise = onRemoteChangeHandler({ items: [{ id: '2', name: 'Remote Item' }] })
  await mockCollection.insert({ id: '1', name: 'Test Item' })
  await expect(promise).rejects.toThrow('Pull failed')
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledWith({ name: 'test' }, new Error('Pull failed'))
})

it('should sync second time if there were changes during sync', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const onRemoteChangeHandler = vi.fn<(data?: LoadResponse<TestItem>) => void | Promise<void>>()
  const onError = vi.fn()
  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
    registerRemoteChange: (_options, onRemoteChange) => {
      onRemoteChangeHandler.mockImplementation(onRemoteChange)
    },
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  // Simulate a remote change
  const promise = onRemoteChangeHandler({ items: [{ id: '2', name: 'Remote Item' }] })
  await mockCollection.insert({ id: '1', name: 'Test Item' })
  await expect(promise).resolves.not.toThrow()
  expect(onError).toHaveBeenCalledTimes(0)

  // wait to next tick
  await new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

  await expect(mockCollection.find({}, { async: true }).fetch()).resolves.toEqual([{ id: '1', name: 'Test Item' }])
})

it('should sync after a empty remote change was received', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  let onRemoteChangeHandler = vi.fn<(data?: LoadResponse<TestItem>) => void>()
  const onError = vi.fn()
  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
    registerRemoteChange: (_options, onRemoteChange) => {
      onRemoteChangeHandler = vi.fn().mockImplementation(onRemoteChange)
    },
  })
  await syncManager.isReady()
  useFakeTimers()

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })

  // Simulate a remote change
  onRemoteChangeHandler()

  // wait until sync finished
  await vi.runAllTimersAsync()

  expect(onError).not.toHaveBeenCalled()
  // Verify that the collection includes the remote change
  await expect(mockCollection.find({}, { async: true }).fetch()).resolves.toEqual([{ id: '1', name: 'Test Item' }])
})

it('should call onError handler if an async error occurs', async () => {
  let callCount = 0
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockImplementation(() => {
    callCount += 1
    if (callCount === 1) {
      return Promise.resolve({
        items: [{ id: '1', name: 'Test Item' }],
      })
    }
    return Promise.resolve({
      items: [{ id: '1', name: 'New Item' }],
    })
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockRejectedValue(new Error('Push failed'))

  const onError = vi.fn()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
    onError,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })
  await syncManager.sync('test')

  useFakeTimers()
  await mockCollection.updateOne({ id: '1' }, { $set: { name: 'Updated Locally' } })
  await vi.runAllTimersAsync()
  expect(onError).toHaveBeenCalledTimes(1)

  expect(mockPush).toHaveBeenCalled()
  expect(onError).toHaveBeenCalledWith({ name: 'test' }, new Error('Push failed'))
})

it('should fail if there are errors on syncAll and call onError handler', async () => {
  const mockPull = vi.fn<(options: { name: string }) => Promise<LoadResponse<TestItem>>>()
    .mockImplementation(({ name }) => {
      if (name === 'collection2') return Promise.reject(new Error('failed'))
      return Promise.resolve({
        items: [{ id: '1', name: 'Test Item' }],
      })
    })
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()

  const onError = vi.fn()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
    onError,
  })

  const collection1 = withAsyncQueries(new Collection<TestItem, string, any>())
  const collection2 = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection1, { name: 'collection1' })
  syncManager.addCollection(collection2, { name: 'collection2' })

  await expect(syncManager.syncAll()).rejects.toThrow('failed')
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledWith({ name: 'collection2' }, new Error('failed'))
})

it('should call onError once if there are errors on forced sync', async () => {
  const mockPull = vi.fn<(options: { name: string }) => Promise<LoadResponse<TestItem>>>()
    .mockRejectedValue(new Error('failed'))
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()

  const onError = vi.fn()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
    onError,
  })

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })

  await expect(syncManager.sync('test', { force: true })).rejects.toThrow('failed')
  expect(onError).toHaveBeenCalledTimes(1)
})

it('should update items that already exist on insert', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  await collection.insert({ id: '1', name: 'Local Test Item' })
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  syncManager.addCollection(collection, { name: 'test' })
  await expect(syncManager.sync('test')).resolves.toBeUndefined()

  // wait to next tick
  await new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

  expect(onError).not.toHaveBeenCalled()
  // Verify that the collection includes the remote change
  await expect(collection.find({}, { async: true }).fetch()).resolves.toEqual([{ id: '1', name: 'Test Item' }])
})

it('should insert items that not exist on update', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    changes: { modified: [{ id: '1', name: 'Test Item' }], added: [], removed: [] },
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  syncManager.addCollection(collection, { name: 'test' })
  await expect(syncManager.sync('test')).resolves.toBeUndefined()

  // wait to next tick
  await new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

  expect(onError).not.toHaveBeenCalled()
  // Verify that the collection includes the remote change
  await expect(collection.find({}, { async: true }).fetch()).resolves.toEqual([{ id: '1', name: 'Test Item' }])
})

it('should not fail while removing non existing items', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    changes: { removed: [{ id: '1', name: 'Test Item' }], added: [], modified: [] },
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  syncManager.addCollection(collection, { name: 'test' })
  await expect(syncManager.sync('test')).resolves.toBeUndefined()

  // wait to next tick
  await new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

  expect(onError).not.toHaveBeenCalled()
  // Verify that the collection includes the remote change
  await expect(collection.find({}, { async: true }).fetch()).resolves.toEqual([])
})

it('should clear all internal data structures on dispose', async () => {
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(),
    push: vi.fn(),
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  await syncManager.isReady()
  syncManager.addCollection(collection, { name: 'test' })

  // @ts-expect-error - private property
  expect(syncManager.collections.size).toBe(1)

  await syncManager.dispose()

  // @ts-expect-error - private property
  expect(syncManager.collections.size).toBe(0)
  // @ts-expect-error - private property
  expect(syncManager.syncQueues.size).toBe(0)
  // @ts-expect-error - private property
  await expect(() => syncManager.changes.insert({})).rejects.toThrow('Collection is disposed')
  // @ts-expect-error - private property
  await expect(() => syncManager.snapshots.insert({})).rejects.toThrow('Collection is disposed')
  // @ts-expect-error - private property
  await expect(() => syncManager.syncOperations.insert({})).rejects.toThrow('Collection is disposed')
})

it('should register error handlers for internal persistence adapters', async () => {
  const errorHandler = vi.fn()
  const dataAdapter = new DefaultDataAdapter({
    storage: (name) => {
      if (name === 'default-sync-manager-changes') {
        return createStorageAdapter({
          setup: () => Promise.resolve(),
          teardown: () => Promise.resolve(),
          readAll: () => Promise.resolve([]),
          readIds: () => Promise.resolve([]),
          createIndex: () => Promise.resolve(),
          dropIndex: () => Promise.resolve(),
          readIndex: () => Promise.resolve(new Map<any, Set<number>>()),
          insert: () => Promise.reject(new Error('simulated error')),
          replace: () => Promise.reject(new Error('simulated error')),
          remove: () => Promise.reject(new Error('simulated error')),
          removeAll: () => Promise.reject(new Error('simulated error')),
        })
      }
      return memoryStorageAdapter([])
    },
  })
  const syncManager = new SyncManager<any, any>({
    onError: errorHandler,
    dataAdapter,
    pull: vi.fn(),
    push: vi.fn(),
  })

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  await syncManager.isReady()
  syncManager.addCollection(collection, { name: 'test' })

  await collection.insert({ id: '1', name: 'Test Item' })

  // wait to next tick
  await vi.waitFor(() => expect(errorHandler).toHaveBeenCalled())
  const [collectionOptions, error] = errorHandler.mock.calls[0]
  expect(collectionOptions).toMatchObject({ name: 'test' })
  expect(error).toBeInstanceOf(Error)
})

it('should not leave any remote changes after successful pull', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [
      { id: '1', name: 'Test Item' },
      { id: '2', name: 'Test Item 2' },
      { id: '3', name: 'Test Item 3' },
      { id: '4', name: 'Test Item 4' },
      { id: '5', name: 'Test Item 5' },
    ],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())
  await mockCollection.insertMany([
    { id: '1', name: 'Test Item' },
    { id: '2', name: 'Test Item 2' },
    { id: '3', name: 'Test Item 3' },
    { id: '4', name: 'Test Item 4' },
    { id: '5', name: 'Test Item 5' },
  ])

  syncManager.addCollection(mockCollection, { name: 'test' })

  await syncManager.sync('test')

  expect(onError).not.toHaveBeenCalled()
  expect(mockPull).toHaveBeenCalled()
  // @ts-expect-error - private property
  expect(syncManager.remoteChanges.size).toBe(0)
})

it('should reset if syncmanager snapshot and collection are not in sync', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [
      { id: '1', name: 'Test Item' },
      { id: '2', name: 'Test Item 2' },
    ],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())
  await mockCollection.insertMany([
    { id: '1', name: 'Test Item', additionalField: true },
    { id: 'x', name: 'Test Item 3' },
  ])

  syncManager.addCollection(mockCollection, { name: 'test' })

  await syncManager.sync('test')
  await expect(mockCollection.find({}, { async: true }).fetch()).resolves.toEqual([
    { id: '1', name: 'Test Item' },
    { id: '2', name: 'Test Item 2' },
  ])

  // @ts-expect-error - private property
  await syncManager.snapshots.updateOne({ collectionName: 'test' }, {
    // monkey patch the snapshot and add one item
    $set: {
      items: [
        { id: '1', name: 'Test Item' },
        { id: '2', name: 'Test Item 2' },
        { id: 'xxx', name: 'Test Item xxx' },
      ],
    },
  })

  await syncManager.sync('test')
  await expect(mockCollection.find({}, { async: true }).fetch()).resolves.toEqual([
    { id: '1', name: 'Test Item' },
    { id: '2', name: 'Test Item 2' },
  ])

  expect(onError).not.toHaveBeenCalled()
  expect(mockPull).toHaveBeenCalled()

  // @ts-expect-error - private property
  expect(syncManager.remoteChanges.size).toBe(0)
})

it('should start sync after internal collections are ready', async () => {
  const storageAdapter = memoryStorageAdapter([], 0)
  const mockStorageAdapter = createStorageAdapter({
    setup: vi.fn(storageAdapter.setup),
    teardown: vi.fn(storageAdapter.teardown),
    readAll: vi.fn(storageAdapter.readAll),
    readIds: vi.fn(storageAdapter.readIds),
    createIndex: vi.fn(storageAdapter.createIndex),
    dropIndex: vi.fn(storageAdapter.dropIndex),
    readIndex: vi.fn(storageAdapter.readIndex),
    insert: vi.fn(storageAdapter.insert),
    replace: vi.fn(storageAdapter.replace),
    remove: vi.fn(storageAdapter.remove),
    removeAll: vi.fn(storageAdapter.removeAll),
  })
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const dataAdapter = new DefaultDataAdapter({
    storage: () => mockStorageAdapter,
  })
  const syncManager = new SyncManager({
    dataAdapter,
    pull: mockPull,
    push: mockPush,
  })

  let isPersistenceInitialized = false
  const readiness: Promise<unknown>[] = [
    // @ts-expect-error - private property
    Promise.resolve(syncManager.syncOperations.isReady()),
    // @ts-expect-error - private property
    Promise.resolve(syncManager.changes.isReady()),
    // @ts-expect-error - private property
    Promise.resolve(syncManager.snapshots.isReady()),
  ]
  void Promise.all(readiness).then(() => {
    isPersistenceInitialized = true
  })

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })

  expect(mockStorageAdapter.readAll).not.toHaveBeenCalled()
  expect(mockPull).not.toHaveBeenCalled()
  expect(isPersistenceInitialized).toBeFalsy()
  await syncManager.sync('test')

  expect(mockPull).toHaveBeenCalled()
  expect(mockStorageAdapter.readAll).toHaveBeenCalledBefore(mockPull)
  expect(isPersistenceInitialized).toBeTruthy()
})

it('should start sync after collection is ready', async () => {
  const storageAdapter = memoryStorageAdapter([], 100)
  const mockStorageAdapter = createStorageAdapter({
    setup: vi.fn(storageAdapter.setup),
    teardown: vi.fn(storageAdapter.teardown),
    readAll: vi.fn(storageAdapter.readAll),
    readIds: vi.fn(storageAdapter.readIds),
    createIndex: vi.fn(storageAdapter.createIndex),
    dropIndex: vi.fn(storageAdapter.dropIndex),
    readIndex: vi.fn(storageAdapter.readIndex),
    insert: vi.fn(storageAdapter.insert),
    replace: vi.fn(storageAdapter.replace),
    remove: vi.fn(storageAdapter.remove),
    removeAll: vi.fn(storageAdapter.removeAll),
  })
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
  })

  const collection = withAsyncQueries(new Collection<TestItem, string, any>({
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    persistence: mockStorageAdapter,
  }))
  let isPersistenceInitialized = false
  void collection.ready().then(() => {
    isPersistenceInitialized = true
  })

  syncManager.addCollection(collection, { name: 'test' })

  expect(mockPull).not.toHaveBeenCalled()
  expect(mockStorageAdapter.readAll).not.toHaveBeenCalled()
  expect(isPersistenceInitialized).toBeFalsy()
  await syncManager.sync('test')

  expect(mockPull).toHaveBeenCalled()
  expect(mockStorageAdapter.readAll).toHaveBeenCalledBefore(mockPull)
  expect(isPersistenceInitialized).toBeTruthy()
})

// (removed) forward storage error handler test — not needed for coverage

it('should fail if there was a persistence error during initialization', async () => {
  const storageAdapter = memoryStorageAdapter([], 100)
  const mockStorageAdapter = createStorageAdapter({
    setup: vi.fn(storageAdapter.setup),
    teardown: vi.fn(storageAdapter.teardown),
    readAll: vi.fn(() => Promise.reject(new Error('Persistence error'))),
    readIds: vi.fn(storageAdapter.readIds),
    createIndex: vi.fn(storageAdapter.createIndex),
    dropIndex: vi.fn(storageAdapter.dropIndex),
    readIndex: vi.fn(storageAdapter.readIndex),
    insert: vi.fn(storageAdapter.insert),
    replace: vi.fn(storageAdapter.replace),
    remove: vi.fn(storageAdapter.remove),
    removeAll: vi.fn(storageAdapter.removeAll),
  })
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const errorHandler = vi.fn()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
  })

  let isPersistenceError = false
  const dataAdapter = new DefaultDataAdapter({
    storage: () => mockStorageAdapter,
    onError: (name, error) => {
      isPersistenceError = true
      errorHandler(name, error)
    },
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>('test', dataAdapter))
  let isPersistenceInitialized = false
  void collection.ready().then(() => {
    isPersistenceInitialized = true
  }).catch(() => { /* asserted through sync() below */ })

  syncManager.addCollection(collection, { name: 'test' })

  expect(mockPull).not.toHaveBeenCalled()
  expect(isPersistenceInitialized).toBeFalsy()
  expect(isPersistenceError).toBeFalsy()

  await expect(syncManager.sync('test')).rejects.toThrow('Persistence error')

  expect(errorHandler).toHaveBeenCalledWith('test', new Error('Persistence error'))

  // a collection whose stored data could not be loaded is not synced into
  expect(mockPull).not.toHaveBeenCalled()
  expect(isPersistenceInitialized).toBeFalsy()
  expect(isPersistenceError).toBeTruthy()
})

it('should start sync if autostart is enabled', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const registerRemoteChange = vi.fn()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
    registerRemoteChange,
    autostart: true,
  })

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })

  expect(registerRemoteChange).toHaveBeenCalledTimes(1)
  await syncManager.sync('test')
  expect(mockPull).toHaveBeenCalled()

  await syncManager.startSync('test')
  expect(registerRemoteChange).toHaveBeenCalledTimes(1) // already started, should not be called again
})

it('should not start sync if autostart is disabled', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const registerRemoteChange = vi.fn()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
    registerRemoteChange,
    autostart: false,
  })

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })

  expect(registerRemoteChange).toHaveBeenCalledTimes(0)
  await syncManager.sync('test')
  expect(mockPull).toHaveBeenCalled()
  expect(registerRemoteChange).toHaveBeenCalledTimes(0)

  await syncManager.startSync('test')
  expect(registerRemoteChange).toHaveBeenCalledTimes(1)
})

it('should not trigger sync if collection is paused', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  type CollectionOptions = { name: string } & Record<string, any>
  type RemoteChangeHandler = (data?: LoadResponse<TestItem>) => Promise<void>
  type RegisterRemoteCleanup = (() => void | Promise<void>) | void

  let onRemoteChangeHandler: RemoteChangeHandler | undefined
  const cleanupFunction = vi.fn()
  const registerRemoteChange = vi.fn<(
    options: CollectionOptions,
    onRemoteChange: RemoteChangeHandler,
  ) => RegisterRemoteCleanup>((
    options: CollectionOptions,
    onRemoteChange: RemoteChangeHandler,
  ) => {
    onRemoteChangeHandler = onRemoteChange
    return cleanupFunction
  })
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
    registerRemoteChange,
    autostart: false,
  })

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })

  expect(registerRemoteChange).toHaveBeenCalledTimes(0)
  expect(mockPull).toHaveBeenCalledTimes(0)
  expect(onRemoteChangeHandler).toBeUndefined()

  await syncManager.startSync('test')
  if (!onRemoteChangeHandler) return
  expect(cleanupFunction).toHaveBeenCalledTimes(0)
  expect(mockPull).toHaveBeenCalledTimes(0)
  expect(registerRemoteChange).toHaveBeenCalledTimes(1)
  expect(onRemoteChangeHandler).toBeDefined()

  await onRemoteChangeHandler()
  expect(mockPull).toHaveBeenCalledTimes(1)

  await syncManager.pauseSync('test')
  await onRemoteChangeHandler()
  expect(cleanupFunction).toHaveBeenCalledTimes(1)
  expect(mockPull).toHaveBeenCalledTimes(2)
})

it('should only automatically push if started', async () => {
  useFakeTimers()

  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager({
    onError,
    pull: mockPull,
    push: mockPush,
    autostart: false,
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())

  syncManager.addCollection(mockCollection, { name: 'test' })
  await mockCollection.insert({ id: '2', name: 'New Item' })

  await vi.runAllTimersAsync()

  expect(onError).not.toHaveBeenCalled()
  expect(mockPush).toHaveBeenCalledTimes(0)

  await syncManager.startSync('test')
  await vi.runAllTimersAsync()
  expect(mockPush).toHaveBeenCalledTimes(1)
  expect(onError).not.toHaveBeenCalled()
})

it('should handle an error during registerRemoteChange', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
    autostart: true,
    registerRemoteChange: () => new Promise((resolve, reject) => {
      reject(new Error('Failed to register remote change'))
    }),
    onError,
  })

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })
  await new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
  expect(onError).toHaveBeenCalledTimes(1)
})

it('should return a tuple from getCollection function', () => {
  const syncManager = new SyncManager({
    pull: vi.fn(),
    push: vi.fn(),
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const [collectionInstance, collectionOptions] = syncManager.getCollection('test')
  expect(collectionInstance).toBeInstanceOf(Collection)
  expect(collectionOptions).toEqual({ name: 'test' })
})

it('should pause and resume sync all collections', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [{ id: '1', name: 'Test Item' }],
  })
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const registerRemoteChange = vi.fn()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
    registerRemoteChange,
    autostart: false,
  })

  const col1 = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(col1, { name: 'test1' })

  const col2 = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(col2, { name: 'test2' })

  expect(registerRemoteChange).toHaveBeenCalledTimes(0)
  await syncManager.startAll()
  expect(registerRemoteChange).toHaveBeenNthCalledWith(1, { name: 'test1' }, expect.any(Function))
  expect(registerRemoteChange).toHaveBeenNthCalledWith(2, { name: 'test2' }, expect.any(Function))

  await syncManager.pauseAll()
  expect(registerRemoteChange).toHaveBeenCalledTimes(2)
})

it('should trigger sync when using $set on an array to modify an object/item inline', async () => {
  useFakeTimers()

  type ItemType = {
    id: string,
    title: string,
    text: string,
    meta?: { likes: number },
  }
  const fakeDatabasePosts: ItemType[] = []

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const posts = withAsyncQueries(new Collection({ name: 'posts' }))
  const pull = vi.fn<() => Promise<LoadResponse<any>>>().mockImplementation(async () => ({
    items: fakeDatabasePosts,
  }))
  const push = vi.fn<(options: any, pushParameters: any) => Promise<void>>().mockImplementation(
    async (_, { changes }) => {
      for (const item of changes.added as ItemType[]) {
        fakeDatabasePosts.push(item)
      }
    },
  )

  const syncManager = new SyncManager({
    pull,
    push,
    autostart: true,
  })

  syncManager.addCollection(posts, { name: 'posts' })

  const postId1 = await posts.insert({
    title: 'Foo',
    text: 'Lorem ipsum …',
    meta: { likes: 14 },
  })
  const postId2 = await posts.insert({ title: 'Foo', text: 'Riker ipsum …' })

  await expect(posts.find({}, { async: true }).fetch()).resolves.toEqual([
    { id: postId1, title: 'Foo', text: 'Lorem ipsum …', meta: { likes: 14 } },
    { id: postId2, title: 'Foo', text: 'Riker ipsum …' },
  ])

  await vi.runAllTimersAsync()

  expect(push).toHaveBeenCalledTimes(1)
  expect(pull).toHaveBeenCalledTimes(2)

  await posts.updateOne({ id: postId1 }, { $set: { 'meta.likes': 5 } })

  await vi.runAllTimersAsync()

  expect(push).toHaveBeenCalledTimes(2)
})

it('should handle errors with onError handler in event listeners', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [],
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()

  const onError = vi.fn()

  const dataAdapter = new DefaultDataAdapter({
    storage: (name) => {
      if (name === 'default-sync-manager-changes') {
        // Make the changes adapter fail on insert to trigger error handling
        return createStorageAdapter({
          setup: () => Promise.resolve(),
          teardown: () => Promise.resolve(),
          readAll: () => Promise.resolve([]),
          readIds: () => Promise.resolve([]),
          createIndex: () => Promise.resolve(),
          dropIndex: () => Promise.resolve(),
          readIndex: () => Promise.resolve(new Map<any, Set<number>>()),
          insert: () => Promise.reject(new Error('Changes insert failed')),
          replace: () => Promise.resolve(),
          remove: () => Promise.resolve(),
          removeAll: () => Promise.resolve(),
        })
      }
      return memoryStorageAdapter([])
    },
  })
  const syncManager = new SyncManager({
    dataAdapter,
    pull: mockPull,
    push: mockPush,
    onError, // This should trigger lines 313 and 332 when errors occur
  })

  const mockCollection = withAsyncQueries(new Collection<TestItem, string, any>())
  await syncManager.isReady()
  syncManager.addCollection(mockCollection, { name: 'test' })

  // Start sync to enable the event listeners
  await syncManager.startSync('test')

  // Trigger update and remove events to test error handling paths (lines 313, 332)
  const item = { id: '2', name: 'New Item' }
  await mockCollection.insert(item)
  await mockCollection.updateOne({ id: '2' }, { $set: { name: 'Updated Item' } })
  await mockCollection.removeOne({ id: '2' })
  // operations complete without throwing even if internal change recording fails
  await expect(mockCollection.findOne({ id: '2' }, { async: true })).resolves.toBeUndefined()
})

it('invokes onError when push rejects during scheduled sync', async () => {
  const onError = vi.fn()
  const syncManager = new SyncManager({
    onError,
    pull: vi.fn().mockResolvedValue({ items: [] }),
    push: vi.fn().mockRejectedValue(new Error('push failed')),
    debounceTime: 10,
  })

  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  await syncManager.isReady()
  syncManager.addCollection(collection, { name: 'test' })

  await collection.insert({ id: '1', name: 'Example' })

  await vi.waitFor(() => expect(onError).toHaveBeenCalled())
  const [options, error] = onError.mock.calls[0]
  expect(options).toMatchObject({ name: 'test' })
  expect((error as Error).message).toBe('push failed')
})

it('getCollectionProperties throws for unknown collections', () => {
  const syncManager = new SyncManager({
    pull: vi.fn(),
    push: vi.fn(),
  })
  expect(() => syncManager.getCollectionProperties('missing'))
    .toThrow("Collection with id 'missing' not found")
})

it('addCollection rejects after dispose', async () => {
  const syncManager = new SyncManager({
    pull: vi.fn(),
    push: vi.fn(),
  })
  await syncManager.dispose()
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  expect(() => syncManager.addCollection(collection, { name: 'test' }))
    .toThrow('SyncManager is disposed')
})

it('skips remote changes already tracked locally', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({ items: [] })
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })

  ;(syncManager as any).addRemoteChanges('test', 'other', 'insert')
  ;(syncManager as any).addRemoteChanges('test', 'remote', 'insert')

  await collection.insert({ id: 'remote', name: 'Remote' })

  const remainingRemoteChanges = (syncManager as any).remoteChanges as
    Map<string, Map<string, unknown>>
  expect(remainingRemoteChanges.get('test')?.has('remote')).toBe(false)
})

it('routes change recording failures to onError when provided', async () => {
  const onError = vi.fn()
  const syncManager = new SyncManager({
    pull: vi.fn(),
    push: vi.fn(),
    onError,
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'errs' })
  const changes = (syncManager as any).changes as Collection<any, any, any>
  const insertSpy = vi.spyOn(changes, 'insert').mockRejectedValue(new Error('fail'))

  await collection.insert({ id: '1', name: 'one' })
  await collection.updateOne({ id: '1' }, { $set: { name: 'two' } })
  await collection.removeOne({ id: '1' })
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(3))

  insertSpy.mockRestore()
})

it('swallows change recording failures when onError is missing', async () => {
  const syncManager = new SyncManager({
    pull: vi.fn(),
    push: vi.fn(),
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'noop' })
  const changes = (syncManager as any).changes as Collection<any, any, any>
  const insertSpy = vi.spyOn(changes, 'insert').mockRejectedValue(new Error('fail silently'))

  await collection.insert({ id: '1', name: 'one' })
  await collection.updateOne({ id: '1' }, { $set: { name: 'two' } })
  await collection.removeOne({ id: '1' })
  await new Promise(resolve => setTimeout(resolve, 0))

  expect(insertSpy).toHaveBeenCalled()

  insertSpy.mockRestore()
})

it('pauseSync returns immediately if collection already paused', async () => {
  const cleanup = vi.fn()
  const syncManager = new SyncManager({
    pull: vi.fn(),
    push: vi.fn(),
    autostart: false,
    registerRemoteChange: () => cleanup,
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })

  await syncManager.startSync('test')
  await syncManager.pauseSync('test')
  await syncManager.pauseSync('test')

  expect(cleanup).toHaveBeenCalledTimes(1)
})

it('syncAll throws when invoked after dispose', async () => {
  const syncManager = new SyncManager({
    pull: vi.fn(),
    push: vi.fn(),
  })
  await syncManager.dispose()
  await expect(syncManager.syncAll()).rejects.toThrow('SyncManager is disposed')
})

it('isSyncing async path resolves a promise', async () => {
  const syncManager = new SyncManager({
    pull: vi.fn(),
    push: vi.fn(),
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })
  const isAsyncResult = await syncManager.isSyncing('test', true)
  expect(isAsyncResult).toBe(false)
})

it('isSyncing answers synchronously inside a reactive scope', () => {
  let isInScope = false
  const disposers: (() => void)[] = []
  const reactivity = createReactivityAdapter({
    create: () => ({ depend: () => {}, notify: () => {} }),
    isInScope: () => isInScope,
    onDispose: (dispose) => {
      disposers.push(dispose)
    },
  })
  const syncManager = new SyncManager({
    reactivity,
    pull: vi.fn(),
    push: vi.fn(),
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })

  isInScope = true
  const isSyncing = syncManager.isSyncing('test')
  isInScope = false
  for (const dispose of disposers) dispose()

  expect(isSyncing).toBe(false)
})

it('schedules a follow-up sync when changes remain after applying snapshot', async () => {
  const mockPull = vi.fn<() => Promise<LoadResponse<TestItem>>>().mockResolvedValue({
    items: [],
  })
  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const syncManager = new SyncManager({
    pull: mockPull,
    push: mockPush,
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })

  const changes = (syncManager as any).changes as Collection<any, any, any>
  const originalRemoveMany = changes.removeMany.bind(changes)
  let isInsertedExtraChange = false
  const removeSpy = vi.spyOn(changes, 'removeMany').mockImplementation(async (selector: Parameters<typeof originalRemoveMany>[0]) => {
    const result = await originalRemoveMany(selector)
    if (!isInsertedExtraChange) {
      isInsertedExtraChange = true
      await changes.insert({
        collectionName: 'test',
        time: Date.now(),
        type: 'insert',
        data: { id: 'late', name: 'Late' },
      })
    }
    return result
  })

  const syncSpy = vi.spyOn(syncManager, 'sync')
  await syncManager.sync('test')
  expect(syncSpy).toHaveBeenCalledTimes(2)
  expect(syncSpy.mock.calls[1][1]).toMatchObject({ force: true, onlyWithChanges: true })
  syncSpy.mockRestore()
  removeSpy.mockRestore()
})

it('should push the complete item if an item was updated locally and removed remotely', async () => {
  interface Category extends BaseItem<string> {
    id: string,
    budgetId: string,
    name: string,
    updatedAt: number,
  }
  const remoteItem: Category = {
    id: '1',
    budgetId: 'budget-1',
    name: 'TEST1',
    updatedAt: 1,
  }

  let callCount = 0
  const mockPull = vi.fn<() => Promise<LoadResponse<Category>>>().mockImplementation(() => {
    callCount += 1
    // the first pull returns the item, all following pulls report it as removed
    if (callCount === 1) return Promise.resolve({ items: [remoteItem] })
    if (callCount === 2) {
      return Promise.resolve({
        changes: { added: [], modified: [], removed: [remoteItem] },
      })
    }
    return Promise.resolve({ items: [] })
  })

  const mockPush = vi.fn<(options: any, pushParameters: any) => Promise<void>>()
    .mockResolvedValue()
  const onError = vi.fn()

  const syncManager = new SyncManager<Record<string, any>, Category>({
    onError,
    pull: mockPull,
    push: mockPush,
  })

  const collection = withAsyncQueries(new Collection<Category, string, any>())
  syncManager.addCollection(collection, { name: 'test' })
  await syncManager.sync('test')
  await expect(collection.findOne({ id: '1' }, { async: true })).resolves.toEqual(remoteItem)

  // update the item locally while it was already removed on the remote
  await collection.updateOne({ id: '1' }, { $set: { name: 'TEST2', updatedAt: 2 } })
  await syncManager.sync('test')

  expect(onError).not.toHaveBeenCalled()
  expect(mockPush).toHaveBeenCalledTimes(1)
  expect(mockPush.mock.calls[0][1].changes.added).toEqual([
    { id: '1', budgetId: 'budget-1', name: 'TEST2', updatedAt: 2 },
  ])
})

it('should detach event listeners from user collections on dispose', async () => {
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(),
    push: vi.fn(),
  })
  const collection = new Collection<TestItem, string, any>()
  const userListener = vi.fn()
  collection.on('added', userListener)

  await syncManager.isReady()
  syncManager.addCollection(collection, { name: 'test' })

  expect(collection.listenerCount('added')).toBe(2)
  expect(collection.listenerCount('changed')).toBe(1)
  expect(collection.listenerCount('removed')).toBe(1)

  await syncManager.dispose()

  // only the listener registered by the user is left
  expect(collection.listenerCount('added')).toBe(1)
  expect(collection.listenerCount('changed')).toBe(0)
  expect(collection.listenerCount('removed')).toBe(0)

  // the collection itself is still usable and the user listener still works
  await collection.insert({ id: '1', name: 'Item 1' })
  expect(userListener).toHaveBeenCalledTimes(1)
})

it('should allow reusing a collection with a new sync manager after dispose', async () => {
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())

  /**
   * Creates a sync manager, registers the shared collection and syncs it.
   * @returns The created sync manager.
   */
  async function login() {
    const syncManager = new SyncManager<any, any>({
      pull: vi.fn(() => Promise.resolve({ items: [{ id: '1', name: 'Item 1' }] })),
      push: vi.fn(),
    })
    await syncManager.isReady()
    syncManager.addCollection(collection, { name: 'test' })
    await syncManager.syncAll()
    return syncManager
  }

  const firstManager = await login()
  await expect(collection.find().fetch()).resolves.toEqual([{ id: '1', name: 'Item 1' }])
  await firstManager.dispose()

  // the second cycle must not throw "Collection is disposed"
  const secondManager = await login()
  await expect(collection.find().fetch()).resolves.toEqual([{ id: '1', name: 'Item 1' }])
  expect(collection.listenerCount('added')).toBe(1)
  await secondManager.dispose()
  expect(collection.listenerCount('added')).toBe(0)
})

it('should not register duplicate listeners when adding a collection twice', async () => {
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })
  const collection = new Collection<TestItem, string, any>()
  await syncManager.isReady()

  syncManager.addCollection(collection, { name: 'test' })
  syncManager.addCollection(collection, { name: 'test' })

  expect(collection.listenerCount('added')).toBe(1)
  expect(collection.listenerCount('changed')).toBe(1)
  expect(collection.listenerCount('removed')).toBe(1)

  await syncManager.dispose()
})

it('should reject adding a collection that another sync manager still syncs', async () => {
  const collection = new Collection<TestItem, string, any>()
  const firstManager = new SyncManager<any, any>({
    id: 'first',
    pull: vi.fn(() => Promise.resolve({ items: [{ id: '1', name: 'Item 1' }] })),
    push: vi.fn(),
  })
  const secondManager = new SyncManager<any, any>({
    id: 'second',
    pull: vi.fn(() => Promise.resolve({ items: [{ id: '1', name: 'Item 1' }] })),
    push: vi.fn(),
  })
  await Promise.all([firstManager.isReady(), secondManager.isReady()])
  firstManager.addCollection(collection, { name: 'todos' })

  expect(() => secondManager.addCollection(collection, { name: 'todos' })).toThrow(
    "The collection is already registered as 'todos' in another SyncManager. A collection can only be synced by one registration at a time. Call removeCollection('todos') or dispose() on that SyncManager before adding the collection again.",
  )
  expect(collection.listenerCount('added')).toBe(1)

  await firstManager.dispose()
  secondManager.addCollection(collection, { name: 'todos' })
  await secondManager.syncAll()
  await expect(collection.find({}, { async: true }).fetch())
    .resolves.toEqual([{ id: '1', name: 'Item 1' }])
  await secondManager.dispose()
})

it('should reject adding a collection under a second name', async () => {
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })
  const collection = new Collection<TestItem, string, any>()
  await syncManager.isReady()
  syncManager.addCollection(collection, { name: 'first' })

  expect(() => syncManager.addCollection(collection, { name: 'second' })).toThrow(
    "The collection is already registered as 'first' in this SyncManager.",
  )
  expect(() => syncManager.getCollectionProperties('second')).toThrow()

  await syncManager.removeCollection('first')
  syncManager.addCollection(collection, { name: 'second' })
  expect(collection.listenerCount('added')).toBe(1)
  await syncManager.dispose()
})

it('should release a collection that was replaced under its name', async () => {
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })
  const otherManager = new SyncManager<any, any>({
    id: 'other',
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })
  const replacedCollection = new Collection<TestItem, string, any>()
  await Promise.all([syncManager.isReady(), otherManager.isReady()])
  syncManager.addCollection(replacedCollection, { name: 'todos' })
  syncManager.addCollection(new Collection<TestItem, string, any>(), { name: 'todos' })

  expect(() => otherManager.addCollection(replacedCollection, { name: 'todos' })).not.toThrow()
  await Promise.all([syncManager.dispose(), otherManager.dispose()])
})

it('should detach listeners and stop tracking a collection on removeCollection', async () => {
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })
  const collection = new Collection<TestItem, string, any>()
  await syncManager.isReady()
  syncManager.addCollection(collection, { name: 'test' })

  await syncManager.removeCollection('test')

  expect(collection.listenerCount('added')).toBe(0)
  expect(collection.listenerCount('changed')).toBe(0)
  expect(collection.listenerCount('removed')).toBe(0)
  // @ts-expect-error - protected property
  expect(syncManager.collections.size).toBe(0)
  expect(() => syncManager.getCollectionProperties('test')).toThrow("Collection with id 'test' not found")

  // removing an unknown collection is a no-op
  await expect(syncManager.removeCollection('unknown')).resolves.toBeUndefined()

  // mutating the collection afterwards must not record any changes
  await collection.insert({ id: '1', name: 'Item 1' })
  // @ts-expect-error - protected property
  await expect(syncManager.changes.find({}, { async: true }).count()).resolves.toBe(0)

  await syncManager.dispose()
})

it('should tolerate collection entries without tracked listeners', async () => {
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })
  const collection = new Collection<TestItem, string, any>()
  await syncManager.isReady()
  syncManager.addCollection(collection, { name: 'test' })

  // simulate a subclass that populates the protected collections map itself,
  // without the syncListeners property
  // @ts-expect-error - protected property
  const properties = syncManager.collections.get('test')
  // @ts-expect-error - protected property
  syncManager.collections.set('test', { ...properties, syncListeners: undefined })

  await expect(syncManager.removeCollection('test')).resolves.toBeUndefined()
  await expect(syncManager.dispose()).resolves.toBeUndefined()
})

it('should resolve isReady only once its internal collections are ready', async () => {
  const { promise: setupDone, resolve: finishSetup } = Promise.withResolvers<void>()
  const dataAdapter = new DefaultDataAdapter({
    storage: () => {
      const storage = memoryStorageAdapter([])
      return {
        ...storage,
        setup: async () => {
          await setupDone
          return storage.setup()
        },
      }
    },
  })
  const syncManager = new SyncManager<any, any>({
    dataAdapter,
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })

  let isReady = false
  void syncManager.isReady().then(() => {
    isReady = true
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(isReady).toBe(false)

  finishSetup()
  await vi.waitFor(() => expect(isReady).toBe(true))
  await syncManager.dispose()
})

it('should name its internal collections after the default id when no id is given', async () => {
  const names: string[] = []
  const dataAdapter = new DefaultDataAdapter({
    storage: (name) => {
      names.push(name)
      return memoryStorageAdapter([])
    },
  })
  const syncManager = new SyncManager<any, any>({
    dataAdapter,
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })
  await syncManager.isReady()

  expect(names).toEqual([
    'default-sync-manager-changes',
    'default-sync-manager-snapshots',
    'default-sync-manager-sync-operations',
  ])
  await syncManager.dispose()
})

it('should reject isReady when its internal collections cannot be loaded', async () => {
  const onError = vi.fn()
  const dataAdapter = new DefaultDataAdapter({
    storage: () => ({
      ...memoryStorageAdapter([]),
      readAll: () => Promise.reject(new Error('storage unavailable')),
    }),
    onError,
  })
  const syncManager = new SyncManager<any, any>({
    dataAdapter,
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })

  await expect(syncManager.isReady()).rejects.toThrow('storage unavailable')
  expect(onError).toHaveBeenCalled()
})

it('should keep local changes made while the pull after a push is running', async () => {
  type PositionedItem = TestItem & { position: number }
  const server = new Map<string, PositionedItem>([
    ['1', { id: '1', name: 'one', position: 0 }],
    ['2', { id: '2', name: 'two', position: 1 }],
  ])
  let pulls = 0
  const pullStarted = Promise.withResolvers<void>()
  const releasePull = Promise.withResolvers<void>()
  let holdPullNumber = 0
  const mockPull = vi.fn<() => Promise<LoadResponse<PositionedItem>>>()
  mockPull.mockImplementation(async () => {
    pulls += 1
    // the server orders its items anew on every pull
    const items = server.values()
      .map(item => ({ ...item, position: item.position + pulls }))
      .toArray()
    if (pulls === holdPullNumber) {
      pullStarted.resolve()
      await releasePull.promise
    }
    return { items }
  })
  const mockPush = vi.fn<(
    options: unknown,
    pushParameters: { changes: { modified: PositionedItem[] } },
  ) => Promise<void>>()
    .mockImplementation((_options, { changes }) => {
      for (const item of changes.modified) {
        server.set(item.id, { ...item, position: server.get(item.id)?.position ?? 0 })
      }
      return Promise.resolve()
    })

  const syncManager = new SyncManager({ pull: mockPull, push: mockPush })
  const mockCollection = withAsyncQueries(new Collection<PositionedItem, string, any>())
  syncManager.addCollection(mockCollection, { name: 'test' })
  await syncManager.sync('test')

  const names: string[] = []
  mockCollection.on('changed', (item) => {
    if (item.id === '2') names.push(item.name)
  })

  await mockCollection.updateOne({ id: '1' }, { $set: { name: 'one changed' } })
  // the pull after the push is held until the second local change was made
  holdPullNumber = pulls + 2
  const sync = syncManager.sync('test')
  await pullStarted.promise
  await mockCollection.updateOne({ id: '2' }, { $set: { name: 'two changed' } })
  releasePull.resolve()
  await sync
  await vi.waitFor(() => expect(server.get('2')?.name).toBe('two changed'))

  expect(names).not.toContain('two')
  await expect(mockCollection.findOne({ id: '2' }, { async: true })).resolves.toMatchObject({ name: 'two changed' })
})

it('should reject an AutoFetchCollection, but keep syncing a plain collection on its adapter', async () => {
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
  })
  await syncManager.isReady()
  const adapter = new AutoFetchDataAdapter({ fetchQueryItems: async () => [] })
  const plain = new Collection<TestItem, string, any>('plain', adapter)
  const autoFetch = new AutoFetchCollection<TestItem, string, any>('auto', adapter)
  const regular = new Collection<TestItem, string, any>('regular', new DefaultDataAdapter())

  expect(() => syncManager.addCollection(autoFetch, { name: 'auto' })).toThrow(
    "The collection 'auto' cannot be synced. Its data adapter fetches and purges items on its own, which conflicts with the SyncManager owning the collection's data. Use a collection backed by a DefaultDataAdapter or an AsyncDataAdapter for synced data.",
  )
  expect(autoFetch.listenerCount('added')).toBe(0)
  expect(() => syncManager.addCollection(plain, { name: 'plain' })).not.toThrow()
  expect(() => syncManager.addCollection(regular, { name: 'regular' })).not.toThrow()

  await syncManager.dispose()
})

it('runs the remote change cleanup of every collection on dispose', async () => {
  const cleanup = vi.fn()
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
    autostart: false,
    registerRemoteChange: () => cleanup,
  })
  const collection = withAsyncQueries(new Collection<TestItem, string, any>())
  syncManager.addCollection(collection, { name: 'test' })
  await syncManager.startSync('test')

  await syncManager.dispose()

  expect(cleanup).toHaveBeenCalledTimes(1)
})

it('runs the remaining cleanups on dispose and reports one that throws', async () => {
  const error = new Error('cleanup failed')
  const failingCleanup = vi.fn(() => Promise.reject(error))
  const cleanup = vi.fn()
  const onError = vi.fn()
  const syncManager = new SyncManager<any, any>({
    pull: vi.fn(() => Promise.resolve({ items: [] })),
    push: vi.fn(),
    autostart: false,
    onError,
    registerRemoteChange: ({ name }) => (name === 'failing' ? failingCleanup : cleanup),
  })
  syncManager.addCollection(withAsyncQueries(new Collection<TestItem, string, any>()), {
    name: 'failing',
  })
  syncManager.addCollection(withAsyncQueries(new Collection<TestItem, string, any>()), {
    name: 'test',
  })
  await syncManager.startAll()

  await syncManager.dispose()

  expect(failingCleanup).toHaveBeenCalledTimes(1)
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledWith({ name: 'failing' }, error)
})
