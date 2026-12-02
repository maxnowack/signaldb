import { AsyncDataAdapter, Collection, DefaultDataAdapter } from '@signaldb/core'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import memoryStorageAdapter from '../../core/__tests__/helpers/memoryStorageAdapter'
import { SyncManager } from '../src'

describe('remote change tracking', () => {
  it('does not repeatedly filter the pending remote writes for a full async snapshot', async () => {
    const items = Array.from({ length: 1000 }, (_, index) => ({ id: String(index), value: index }))
    const collection = new Collection<(typeof items)[number]>('items', new AsyncDataAdapter({
      storage: () => memoryStorageAdapter(),
    }))
    const manager = new SyncManager({
      autostart: false,
      pull: async () => ({ items }),
      push: vi.fn(),
    })
    manager.addCollection(collection, { name: 'items' })
    onTestFinished(async () => {
      await manager.dispose()
      await collection.dispose()
    })
    await collection.ready()
    let filteredItems = 0
    const filter = Array.prototype.filter
    const spy = vi.spyOn(Array.prototype, 'filter').mockImplementation(function (
      this: unknown[],
      callback,
      thisArgument,
    ) {
      filteredItems += this.length
      return filter.call(this, callback, thisArgument)
    })
    try {
      await manager.sync('items')
    } finally {
      spy.mockRestore()
    }
    expect(filteredItems).toBeLessThan(items.length * 100)
    await expect(collection.find({}, { async: true }).count()).resolves.toBe(items.length)
  })

  it('keeps remote changes scoped by collection and records later local changes', async () => {
    const collections = ['one', 'two'].map(name => new Collection<{ id: string, value: number }>(
      name,
      new DefaultDataAdapter(),
    ))
    const push = vi.fn()
    const manager = new SyncManager({
      autostart: false,
      pull: async () => ({ items: [{ id: 'shared', value: 1 }] }),
      push,
    })
    onTestFinished(async () => {
      await manager.dispose()
      await Promise.all(collections.map(collection => collection.dispose()))
    })
    for (const collection of collections) {
      manager.addCollection(collection, { name: collection.name })
    }
    await Promise.all(collections.map(collection => manager.sync(collection.name)))
    expect(push).not.toHaveBeenCalled()
    await collections[0].updateOne({ id: 'shared' }, { $set: { value: 2 } })
    await manager.sync(collections[0].name)
    expect(push).toHaveBeenCalledOnce()
    await expect(collections[1].findOne({ id: 'shared' }, { async: true }))
      .resolves.toEqual({ id: 'shared', value: 1 })
  })

  it.each(['shared', 7])('records a local deletion after remotely deleting and recreating %s', async (id) => {
    const item = { id, value: 1 }
    let isRemoved = false
    const push = vi.fn()
    const changes = memoryStorageAdapter()
    const insertChange = vi.spyOn(changes, 'insert')
    const collection = new Collection<typeof item>('items', new DefaultDataAdapter())
    const manager = new SyncManager({
      autostart: false,
      dataAdapter: new DefaultDataAdapter({
        storage: name => name.endsWith('-changes') ? changes : undefined,
      }),
      pull: async () => isRemoved
        ? { changes: { added: [], modified: [], removed: [item] } }
        : { items: [item] },
      push,
    })
    manager.addCollection(collection, { name: 'items' })
    onTestFinished(async () => {
      await manager.dispose()
      await collection.dispose()
    })
    await manager.sync('items')
    insertChange.mockClear()
    isRemoved = true
    await manager.sync('items')
    await manager.sync('items')
    expect(push).not.toHaveBeenCalled()
    expect(insertChange).not.toHaveBeenCalled()
    await collection.insert(item)
    await collection.removeOne({ id })
    expect(insertChange).toHaveBeenCalledTimes(2)
    await expect(collection.find({}, { async: true }).count()).resolves.toBe(0)
  })

  it('does not record the items a sync removes to match the snapshot as local changes', async () => {
    const changes = memoryStorageAdapter()
    const insertChange = vi.spyOn(changes, 'insert')
    const collection = new Collection<{ id: string, value: number }>('items', new DefaultDataAdapter())
    await collection.insert({ id: 'stale', value: 1 })
    const push = vi.fn()
    const manager = new SyncManager({
      autostart: false,
      dataAdapter: new DefaultDataAdapter({
        storage: name => name.endsWith('-changes') ? changes : undefined,
      }),
      pull: async () => ({ items: [{ id: 'remote', value: 1 }] }),
      push,
    })
    manager.addCollection(collection, { name: 'items' })
    onTestFinished(async () => {
      await manager.dispose()
      await collection.dispose()
    })
    await manager.sync('items')
    await manager.sync('items')
    expect(insertChange).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    await expect(collection.find({}, { async: true }).fetch())
      .resolves.toEqual([{ id: 'remote', value: 1 }])
  })
})
