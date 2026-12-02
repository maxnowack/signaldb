import { describe, test } from 'vitest'
import { Collection, WorkerDataAdapter, WorkerDataAdapterHost } from '../src'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'

describe('worker imports with an observed projection', () => {
  for (const [size, queryCount] of [[1000, 1], [4000, 1], [4000, 10]]) {
    test(`${size} records, ${queryCount} observed queries`, async ({ bench }) => {
      const items = Array.from({ length: size }, (_, index) => ({
        id: String(index),
        status: 'open',
        rank: index,
      }))
      const result = await bench('import projected records in a collection batch', async () => {
        const { port1, port2 } = new MessageChannel()
        port1.start()
        port2.start()
        new WorkerDataAdapterHost(port1, { storage: () => memoryStorageAdapter([]) })
        const collection = new Collection('items', new WorkerDataAdapter(port2, {}))
        try {
          await collection.ready()
          const stops = Array.from({ length: queryCount }, (_, index) => {
            const selector = queryCount === 1
              ? { status: 'open' }
              : { status: 'open', rank: { $gte: index } }
            return collection.find(selector, { fields: { rank: 1 } }).observeChanges({})
          })
          try {
            await collection.find({ status: 'open' }, {
              async: true,
              fields: { rank: 1 },
            }).fetch()
            await collection.batch(async () => {
              await Promise.all(items.map(item => collection.insert(item)))
            })
          } finally {
            for (const stop of stops) stop()
          }
        } finally {
          await collection.dispose()
          port1.close()
          port2.close()
        }
      }).run({ iterations: 5, time: 0, warmup: false })
      // eslint-disable-next-line no-console -- records synthetic benchmark results for comparison
      console.info({ records: size, queries: queryCount, meanMs: result.latency.mean })
    })
  }
})
