import { AsyncDataAdapter, Collection } from '@signaldb/core'
import { describe, test } from 'vitest'
import memoryStorageAdapter from '../../core/__tests__/helpers/memoryStorageAdapter'
import { SyncManager } from '../src'

describe('async remote change tracking', () => {
  for (const size of [1000, 5000]) {
    test(`${size} remote records`, async ({ bench }) => {
      const items = Array.from({ length: size }, (_, index) => ({
        id: String(index),
        value: index,
      }))
      const adapter = new AsyncDataAdapter({ storage: () => memoryStorageAdapter() })
      const collection = new Collection<(typeof items)[number]>('items', adapter)
      const manager = new SyncManager({
        autostart: false,
        pull: async () => ({ items }),
        push: async () => {},
      })
      manager.addCollection(collection, { name: 'items' })
      try {
        const result = await bench('sync async snapshot', () => manager.sync('items')).run({
          iterations: 5,
          time: 0,
          warmup: false,
        })
        // eslint-disable-next-line no-console -- records synthetic benchmark results for comparison
        console.info({ records: size, meanMs: result.latency.mean })
      } finally {
        await manager.dispose()
        await collection.dispose()
      }
    })
  }
})
