import { describe, test } from 'vitest'
import { Collection, DefaultDataAdapter } from '../src'

describe('128 writes with a live sorted query', () => {
  for (const isBatched of [false, true]) {
    test(isBatched ? 'one batch' : 'individual writes', async ({ bench }) => {
      const collection = new Collection<{ id: string, value: number }>(
        `batch-benchmark-${isBatched}`,
        new DefaultDataAdapter(),
      )
      await collection.ready()
      const stop = collection.find({}, { sort: { value: 1 } }).observeChanges({
        added: () => {},
        changed: () => {},
        removed: () => {},
      })
      const items = Array.from({ length: 128 }, (_, value) => ({ id: `item-${value}`, value }))
      await collection.insertMany(items)
      let round = 0
      try {
        await bench('replace all records', async () => {
          round += 1
          const write = async () => {
            await Promise.all(items.map(item =>
              collection.replaceOne({ id: item.id }, { ...item, value: item.value + round })))
          }
          if (isBatched) await collection.batch(write)
          else await write()
        }).run()
      } finally {
        stop()
        await collection.dispose()
      }
    })
  }
})
