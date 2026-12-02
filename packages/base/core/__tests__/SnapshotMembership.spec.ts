import { describe, expect, it } from 'vitest'
import { Collection, DefaultDataAdapter } from '../src'

describe('snapshot membership queries', () => {
  it('builds exclusion membership once instead of once per record', async () => {
    const items = Array.from({ length: 1000 }, (_, index) => ({ id: `item-${index}` }))
    const collection = new Collection('items', new DefaultDataAdapter())
    try {
      await collection.insertMany([...items, { id: 'keep' }])
      let writes = 0
      const originalSet = Map.prototype.set
      /**
       * Counts map writes without the allocations of a spy on this hot path.
       * @template Key
       * @template Value
       * @param key - The map key.
       * @param value - The map value.
       * @returns The map instance.
       */
      Map.prototype.set = function<Key, Value>(this: Map<Key, Value>, key: Key, value: Value) {
        writes += 1
        originalSet.call(this, key, value)
        return this
      }
      let result: { id: string }[]
      try {
        result = await collection.find({ id: { $nin: items.map(item => item.id) } }, {
          async: true,
        }).fetch()
      } finally {
        Map.prototype.set = originalSet
      }
      expect(result).toEqual([{ id: 'keep' }])
      expect(writes).toBeLessThanOrEqual(items.length * 20)
    } finally {
      await collection.dispose()
    }
  })
})
