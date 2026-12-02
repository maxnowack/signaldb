import { describe, expect, it, vi } from 'vitest'
import { Collection, DefaultDataAdapter } from '../src'
import type { DataAdapter } from '../src'
import createReactiveScope from './helpers/createReactiveScope'

describe('DefaultDataAdapter batch queries', () => {
  type Item = { id: string, value: number }
  it('keeps eager custom-backend notifications deferred until the collection batch ends', async () => {
    const base = new DefaultDataAdapter()
    let publish = () => {}
    const adapter: DataAdapter = {
      createCollectionBackend(collection, indices) {
        const backend = base.createCollectionBackend(collection, indices)
        const listeners = new Set<() => void>()
        publish = () => listeners.forEach(listener => listener())
        return {
          ...backend,
          onQueryStateChange(selector, options, callback) {
            const notify = () => callback('complete')
            listeners.add(notify)
            const stop = backend.onQueryStateChange(selector, options, callback)
            return () => {
              listeners.delete(notify)
              stop()
            }
          },
        }
      },
    }
    const collection = new Collection<Item>('eager-backend', adapter)
    await collection.ready()
    await collection.insert({ id: 'existing', value: 1 })
    const changed = vi.fn()
    const stop = collection.find().observeChanges({ changed })
    try {
      await collection.batch(async () => {
        await collection.updateOne({ id: 'existing' }, { $set: { value: 2 } })
        publish()
        expect(changed).not.toHaveBeenCalled()
      })
      expect(changed).toHaveBeenCalledTimes(1)
    } finally {
      stop()
      await collection.dispose()
    }
  })

  it('updates live query results once per batch while explicit reads see current writes', async () => {
    const adapter = new DefaultDataAdapter()
    const scope = createReactiveScope()
    const collection = new Collection<Item>('batch-queries', adapter, {
      reactivity: scope.reactivity,
    })
    await collection.ready()
    const cursor = collection.find({}, { sort: { value: 1 } })
    const stop = cursor.observeChanges({ added: () => {}, removed: () => {} })
    const updates = vi.spyOn(adapter as unknown as {
      executeAndCacheQuery: (...args: unknown[]) => void,
    }, 'executeAndCacheQuery')
    const records = Array.from({ length: 64 }, (_, value) => ({ id: `record-${value}`, value }))
    try {
      await collection.batch(async () => {
        await collection.insertMany(records)
        expect(scope.read(() => cursor.fetch())).toEqual(records)
      })
      const current = await collection.find({}, { async: true, sort: { value: 1 } }).fetch()
      expect(current).toEqual(records)
      expect(updates).toHaveBeenCalledTimes(1)
    } finally {
      updates.mockRestore()
      stop()
      await collection.dispose()
    }
  })

  it('publishes the final state after insert, delete and reinsert of the same ID', async () => {
    const collection = new Collection<Item>('batch-final', new DefaultDataAdapter())
    await collection.ready()
    const final = { id: 'retained', value: 3 }
    await collection.insert({ ...final, value: 1 })
    const added = vi.fn()
    const removed = vi.fn()
    const stop = collection.find().observeChanges({ added, removed })
    try {
      await collection.batch(async () => {
        await collection.removeOne({ id: final.id })
        await collection.insert(final)
        const transient = { id: 'transient', value: 2 }
        await collection.insert(transient)
        await collection.removeOne({ id: transient.id })
      })
      expect(await collection.find({}, { async: true }).fetch()).toEqual([final])
      expect(removed).not.toHaveBeenCalled()
      expect(added.mock.calls.map(([item]) => item.id)).toEqual([final.id])
    } finally {
      stop()
      await collection.dispose()
    }
  })
})
