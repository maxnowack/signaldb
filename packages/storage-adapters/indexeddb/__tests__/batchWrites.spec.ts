import { IDBDatabase, IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { StorageAdapter } from '@signaldb/core'
import createStorage from '../src'

type Item = { id: string, value: unknown }
const adapters: StorageAdapter<Item, string>[] = []

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
})
afterEach(async () => {
  await Promise.all(adapters.splice(0).map(adapter => adapter.teardown()))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('IndexedDB write batches', () => {
  const prepare = createStorage
  /**
   * Opens a clean adapter for one write-ordering test.
   * @returns The ready storage adapter.
   */
  const createAdapter = async () => {
    const adapter = prepare({ databaseName: 'write-batches', version: 1, schema: { records: [] } })<Item, string>('records')
    adapters.push(adapter)
    await adapter.setup()
    return adapter
  }

  test('persists concurrent single-record writes in one committed transaction', async () => {
    const adapter = await createAdapter()
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')
    const records = Array.from({ length: 128 }, (_, id) => ({ id: `record-${id}`, value: id }))
    const writes = Promise.all(records.map(record => adapter.replace([record])))
    const stored = adapter.readAll()
    await writes
    expect(transaction.mock.calls.filter(([, mode]) => mode === 'readwrite')).toHaveLength(1)
    expect(await stored).toEqual(records.toSorted((a, b) => a.id.localeCompare(b.id)))
  })

  test('rejects every write when the transaction aborts after request success', async () => {
    const adapter = await createAdapter()
    const original = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      const request = original.apply(this, args)
      request.addEventListener('success', () => this.transaction.abort())
      return request
    })
    const results = await Promise.allSettled([
      adapter.insert([{ id: 'first', value: 'first' }]),
      adapter.replace([{ id: 'second', value: 'second' }]),
    ])
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(await adapter.readAll()).toEqual([])
  })

  test('rolls back a batch containing an uncloneable value and accepts later writes', async () => {
    const adapter = await createAdapter()
    const results = await Promise.allSettled([
      adapter.insert([{ id: 'valid', value: 'rolled back' }]),
      adapter.insert([{ id: 'invalid', value: () => 'not cloneable' }]),
    ])
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(await adapter.readAll()).toEqual([])
    const record = { id: 'recovery', value: 'persisted' }
    await adapter.insert([record])
    expect(await adapter.readAll()).toEqual([record])
  })

  test('preserves insert, replace, delete and clear order within a burst', async () => {
    const adapter = await createAdapter()
    const survivor = { id: 'survivor', value: 'last write' }
    await Promise.all([
      adapter.insert([{ id: 'before-clear', value: 'removed' }]),
      adapter.removeAll(),
      adapter.insert([{ id: 'deleted', value: 'removed' }]),
      adapter.remove([{ id: 'deleted', value: 'removed' }]),
      adapter.insert([{ ...survivor, value: 'replaced' }]),
      adapter.replace([survivor]),
    ])
    expect(await adapter.readAll()).toEqual([survivor])
  })

  test('uses readonly transactions for ID lookups', async () => {
    const adapter = await createAdapter()
    const record = { id: 'existing', value: 'saved' }
    await adapter.insert([record])
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')
    expect(await adapter.readIds([record.id])).toEqual([record])
    expect(transaction.mock.calls.map(([, mode]) => mode)).toEqual(['readonly'])
  })
})
