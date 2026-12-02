import { describe, expect, it, vi } from 'vitest'
import { Collection, WorkerDataAdapter, WorkerDataAdapterHost } from '../src'
import * as matching from '../src/utils/match'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'

describe('worker query matcher compilation', () => {
  it('reuses live query matchers across optimistic writes and their acknowledgments', async () => {
    const { port1, port2 } = new MessageChannel()
    port1.start()
    port2.start()
    new WorkerDataAdapterHost(port1, { storage: () => memoryStorageAdapter([]) })
    const collection = new Collection<{ id: string, status: string }>(
      'items',
      new WorkerDataAdapter(port2, {}),
    )
    const cursor = collection.find({ status: 'open' })
    const stop = cursor.observeChanges({})
    try {
      await collection.ready()
      await collection.find({ status: 'open' }, { async: true }).fetch()
      const compile = vi.spyOn(matching, 'createMatcher')
      try {
        await collection.batch(async () => {
          await Promise.all(Array.from({ length: 100 }, (_, index) => collection.insert({
            id: String(index),
            status: index % 2 === 0 ? 'open' : 'closed',
          })))
        })
        const matchingCompilations = compile.mock.calls.filter(([selector]) =>
          selector?.status === 'open').length
        expect(matchingCompilations).toBeLessThan(20)
      } finally {
        compile.mockRestore()
      }
      await expect(collection.find({ status: 'open' }, { async: true }).count()).resolves.toBe(50)
      await collection.updateOne({ id: '1' }, { $set: { status: 'open' } })
      await collection.updateOne({ id: '0' }, { $set: { status: 'closed' } })
      await expect(collection.find({ status: 'open' }, { async: true }).count()).resolves.toBe(50)
      await expect(collection.find({ status: 'open' }, { async: true }).map(item => item.id))
        .resolves.toContain('1')
    } finally {
      stop()
      await collection.dispose()
      port1.close()
      port2.close()
    }
  })
})
