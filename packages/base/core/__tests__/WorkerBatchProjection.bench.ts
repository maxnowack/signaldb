import { describe, test } from 'vitest'
import { Collection, WorkerDataAdapter, WorkerDataAdapterHost } from '../src'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'

describe('worker imports with an observed projection', () => {
  for (const size of [1000, 4000]) {
    test(`${size} records`, async ({ bench }) => {
      const items = Array.from({ length: size }, (_, index) => ({
        id: String(index), status: 'open', rank: index,
      }))
      const result = await bench('import projected records in a collection batch', async () => {
        const { port1, port2 } = new MessageChannel()
        port1.start()
        port2.start()
        new WorkerDataAdapterHost(port1, { storage: () => memoryStorageAdapter([]) })
        const collection = new Collection('items', new WorkerDataAdapter(port2, {}))
        try {
          await collection.ready()
          const cursor = collection.find({ status: 'open' }, { fields: { rank: 1 } })
          const stop = cursor.observeChanges({})
          try {
            await collection.find({ status: 'open' }, {
              async: true, fields: { rank: 1 },
            }).fetch()
            await collection.batch(async () => {
              await Promise.all(items.map(item => collection.insert(item)))
            })
          } finally {
            stop()
          }
        } finally {
          await collection.dispose()
          port1.close()
          port2.close()
        }
      }).run({ iterations: 5, time: 0, warmup: false })
      // eslint-disable-next-line no-console -- records synthetic benchmark results for comparison
      console.info({ records: size, meanMs: result.latency.mean })
    })
  }
})
