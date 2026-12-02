import { Collection, DefaultDataAdapter } from '@signaldb/core'
import { describe, expect, it, onTestFinished } from 'vitest'
import { SyncManager } from '../src'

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
})
