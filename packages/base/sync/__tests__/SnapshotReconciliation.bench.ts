import { Collection, DefaultDataAdapter } from '@signaldb/core'
import { describe, test } from 'vitest'
import { SyncManager } from '../src'

describe('full snapshot reconciliation', () => {
  for (const size of [1000, 5000]) {
    test(`${size} unchanged records`, async ({ bench }) => {
      const items = Array.from({ length: size }, (_, index) => ({
        id: `item-${index}`,
        value: index,
      }))
      const collection = new Collection<(typeof items)[number]>('items', new DefaultDataAdapter())
      const manager = new SyncManager({
        autostart: false,
        pull: async () => ({ items }),
        push: async () => {},
      })
      manager.addCollection(collection, { name: 'items' })
      try {
        await manager.sync('items')
        const result = await bench('sync unchanged snapshot', () => manager.sync('items')).run({
          iterations: 5,
          time: 0,
          warmup: false,
        })
        // eslint-disable-next-line no-console -- records synthetic benchmark results for comparison
        console.info({
          records: size,
          meanMs: result.latency.mean,
          samples: result.latency.samplesCount,
        })
      } finally {
        await manager.dispose()
        await collection.dispose()
      }
    })
  }
})
