import { Collection, createStorageAdapter, DefaultDataAdapter } from '@signaldb/core'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SyncManager } from '../src'

interface Item { id: string, value: number }

/**
 * Creates a synced collection on a storage that writes one after the other and records it.
 * @param options The options of the setup
 * @param options.pull Answers a pull
 * @param [options.push] Receives the pushed changes
 * @param [options.transform] The transform of the collection
 * @param [options.beforeWrite] Runs before an item is written, while later writes wait
 * @returns The collection, its sync manager and what reached the storage
 */
function setup({ pull, push = async () => {}, transform, beforeWrite = async () => {} }: {
  pull: () => Item[],
  push?: (changes: { modified: Item[] }) => Promise<void>,
  transform?: (item: Item) => Item,
  beforeWrite?: (item: Item) => Promise<void>,
}) {
  const requested: string[] = []
  const written: string[] = []
  const removed: string[] = []
  const rows = new Map<string, Item>()
  let queue = Promise.resolve()
  const write = (items: Item[]) => {
    requested.push(...items.map(item => item.id))
    const previous = queue
    queue = (async () => {
      await previous
      for (const item of items) {
        await beforeWrite(item)
        written.push(item.id)
        rows.set(item.id, item)
      }
    })()
    return queue
  }
  const storage = createStorageAdapter<Item, string>({
    setup: async () => {},
    teardown: async () => {},
    readAll: async () => rows.values().toArray(),
    readIds: async ids => rows.values().filter(row => ids.includes(row.id)).toArray(),
    createIndex: async () => {},
    dropIndex: async () => {},
    readIndex: async () => new Map(),
    insert: write,
    replace: write,
    remove: async (items) => {
      for (const item of items) {
        removed.push(item.id)
        rows.delete(item.id)
      }
    },
    removeAll: async () => rows.clear(),
  })
  const collection = new Collection<Item, string>(
    'items',
    new DefaultDataAdapter({ storage: () => storage }),
    { transform },
  )
  const manager = new SyncManager<Record<string, unknown>, Item, string>({
    autostart: false,
    debounceTime: 0,
    pull: async () => ({ items: pull().map(item => ({ ...item })) }),
    push: async (_options, { changes }) => push(changes),
  })
  onTestFinished(async () => {
    await manager.dispose()
    await collection.dispose()
  })
  manager.addCollection(collection, { name: 'items' })
  return { collection, manager, requested, written, removed, rows }
}

describe('snapshot reconciliation', () => {
  it.each([
    [{ id: 'one', value: 1 }, { id: 'two', value: 2 }],
    [{ id: 1, value: 1 }, { id: 2, value: 2 }],
    [{ id: { key: 'one' }, value: 1 }, { id: { key: 'two' }, value: 2 }],
  ])('retains the snapshot across a later full pull for ids %j', async (first, second) => {
    const items = [first, second]
    const collection = new Collection<(typeof items)[number]>('items', new DefaultDataAdapter())
    const manager = new SyncManager({
      autostart: false,
      pull: async () => ({ items }),
      push: async () => {},
    })
    onTestFinished(async () => {
      await manager.dispose()
      await collection.dispose()
    })
    manager.addCollection(collection, { name: 'items' })

    await manager.sync('items')
    await manager.sync('items')

    await expect(collection.find({}, { async: true }).fetch()).resolves.toEqual(items)
  })

  it('removes items when the next full snapshot is empty', async () => {
    let items = [{ id: 'one', value: 1 }]
    const collection = new Collection<(typeof items)[number]>('items', new DefaultDataAdapter())
    const manager = new SyncManager({
      autostart: false,
      pull: async () => ({ items }),
      push: async () => {},
    })
    onTestFinished(async () => {
      await manager.dispose()
      await collection.dispose()
    })
    manager.addCollection(collection, { name: 'items' })
    await manager.sync('items')

    items = []
    await manager.sync('items')

    await expect(collection.find({}, { async: true }).fetch()).resolves.toEqual([])
  })

  it('writes nothing when the pulled data is what the collection holds already', async () => {
    const items = [{ id: 'one', value: 1 }, { id: 'two', value: 2 }]
    const { manager, written, removed } = setup({ pull: () => items })
    await manager.sync('items')
    expect(written).toEqual(['one', 'two'])

    await manager.sync('items')

    expect(written).toEqual(['one', 'two'])
    expect(removed).toEqual([])
  })

  it('writes a changed and a removed item once and leaves the others alone', async () => {
    let items = [{ id: 'one', value: 1 }, { id: 'two', value: 2 }, { id: 'three', value: 3 }]
    const { collection, manager, written, removed } = setup({ pull: () => items })
    await manager.sync('items')
    written.length = 0

    items = [{ id: 'one', value: 1 }, { id: 'two', value: 20 }]
    await manager.sync('items')

    expect(written).toEqual(['two'])
    expect(removed).toEqual(['three'])
    await expect(collection.find({}, { async: true }).fetch()).resolves.toEqual(items)
  })

  it('repairs a collection that differs from an unchanged snapshot', async () => {
    const items = [{ id: 'one', value: 1 }, { id: 'two', value: 2 }]
    const { collection, manager } = setup({ pull: () => items })
    await manager.sync('items')
    await manager.removeCollection('items')
    await collection.updateOne({ id: 'one' }, { $set: { value: 10 } })
    await collection.removeOne({ id: 'two' })
    await collection.insert({ id: 'three', value: 3 })
    manager.addCollection(collection, { name: 'items' })

    await manager.sync('items')

    await expect(collection.find({}, { async: true, sort: { id: 1 } }).fetch())
      .resolves.toEqual(items)
  })

  it('repairs a stored item whose difference a transform hides', async () => {
    const items = [{ id: 'one', value: 1 }]
    const { collection, manager, rows } = setup({
      pull: () => items,
      transform: item => ({ ...item, value: 1 }),
    })
    await manager.sync('items')
    await manager.removeCollection('items')
    await collection.updateOne({ id: 'one' }, { $set: { value: 10 } })
    manager.addCollection(collection, { name: 'items' })

    await manager.sync('items')

    expect(rows.get('one')).toEqual({ id: 'one', value: 1 })
  })

  it('pushes a local change whose write is still on its way during a sync', async () => {
    const server = new Map([['one', { id: 'one', value: 1 }]])
    const slow = Promise.withResolvers<void>()
    const pushed: Item[] = []
    const { collection, manager, requested } = setup({
      pull: () => server.values().toArray(),
      push: async ({ modified }) => {
        for (const item of modified) {
          pushed.push(item)
          server.set(item.id, item)
        }
      },
      beforeWrite: async (item) => {
        if (item.value === 2) await slow.promise
      },
    })
    await manager.sync('items')
    requested.length = 0

    const write = collection.updateOne({ id: 'one' }, { $set: { value: 2 } })
    const sync = manager.sync('items')
    await vi.waitFor(() => expect(requested).toHaveLength(2))
    slow.resolve()
    await Promise.all([write, sync])
    await manager.sync('items')

    expect(pushed).toEqual([{ id: 'one', value: 2 }])
    await expect(collection.findOne({ id: 'one' }, { async: true }))
      .resolves.toEqual({ id: 'one', value: 2 })
  })
})
