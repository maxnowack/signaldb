import { IDBFactory } from 'fake-indexeddb'
import { describe, test, vi } from 'vitest'
import prepareIndexedDB from '../src'

describe('128 IndexedDB record writes', () => {
  for (const isConcurrent of [false, true]) {
    test(isConcurrent ? 'one concurrent burst' : 'sequential commits', async ({ bench }) => {
      vi.stubGlobal('indexedDB', new IDBFactory())
      const adapter = prepareIndexedDB({
        databaseName: 'batch-benchmark',
        version: 1,
        schema: { items: [] },
      })<{ id: string, value: number }, string>('items')
      await adapter.setup()
      const items = Array.from({ length: 128 }, (_, value) => ({ id: `item-${value}`, value }))
      try {
        await bench('replace all records', async () => {
          if (isConcurrent) await Promise.all(items.map(item => adapter.replace([item])))
          else for (const item of items) await adapter.replace([item])
        }).run()
      } finally {
        await adapter.teardown()
        vi.unstubAllGlobals()
      }
    })
  }
})
