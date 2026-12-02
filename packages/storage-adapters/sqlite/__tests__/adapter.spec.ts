import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import createSQLiteAdapter from '../src'
import type { SQLiteDriver } from '../src'
import createNodeDriver from './createNodeDriver'

const cleanupPaths: string[] = []

afterEach(async () => {
  await Promise.all(
    cleanupPaths.splice(0).map(directory => rm(directory, { recursive: true, force: true })),
  )
})

/**
 * Creates an adapter over a fresh in-memory database and runs its setup.
 * @param tableName - The table to store the collection in.
 * @param driver - The driver to use; a new in-memory one by default.
 * @returns The adapter and its driver.
 */
async function withAdapter(tableName = 'items', driver: SQLiteDriver = createNodeDriver().driver) {
  type Item = { id: string, name?: string, count?: number, done?: boolean, meta?: { tag: string } }
  const adapter = createSQLiteAdapter<Item>(driver, tableName)
  await adapter.setup()
  return { adapter, driver }
}

describe('SQLite storage adapter', () => {
  it('starts empty and reads back what was inserted', async () => {
    const { adapter } = await withAdapter()
    expect(await adapter.readAll()).toEqual([])

    await adapter.insert([{ id: '1', name: 'Ada' }, { id: '2', name: 'Bob' }])

    expect(await adapter.readAll()).toEqual([{ id: '1', name: 'Ada' }, { id: '2', name: 'Bob' }])
    expect(await adapter.readIds(['2', 'missing'])).toEqual([{ id: '2', name: 'Bob' }])
    await adapter.teardown()
  })

  it('reads more ids than fit into one statement', async () => {
    const { adapter } = await withAdapter()
    const items = Array.from({ length: 1200 }, (_, index) => ({ id: String(index), count: index }))
    await adapter.insert(items)

    const read = await adapter.readIds(items.map(item => item.id))

    expect(read).toHaveLength(1200)
  })

  it('replaces and removes items', async () => {
    const { adapter } = await withAdapter()
    await adapter.insert([{ id: '1', name: 'Ada' }, { id: '2', name: 'Bob' }])

    await adapter.replace([{ id: '1', name: 'Grace' }])
    await adapter.remove([{ id: '2' }])

    expect(await adapter.readAll()).toEqual([{ id: '1', name: 'Grace' }])

    await adapter.removeAll()
    expect(await adapter.readAll()).toEqual([])
  })

  it('keeps numeric ids as numbers', async () => {
    const driver = createNodeDriver().driver
    const adapter = createSQLiteAdapter<{ id: number, name: string }, number>(driver, 'numbers')
    await adapter.setup()
    await adapter.createIndex('name')
    await adapter.insert([{ id: 3, name: 'three' }])

    expect(await adapter.readIds([3])).toEqual([{ id: 3, name: 'three' }])
    const index74 = await adapter.readIndex('name')
    expect(index74.get('three')).toEqual(new Set([3]))
  })

  it('rejects a duplicate insert and rolls back the whole batch', async () => {
    const { adapter } = await withAdapter()
    await adapter.createIndex('name')
    await adapter.insert([{ id: '1', name: 'Ada' }])

    await expect(adapter.insert([{ id: '2', name: 'Bob' }, { id: '1', name: 'Again' }]))
      .rejects.toThrow()

    expect(await adapter.readAll()).toEqual([{ id: '1', name: 'Ada' }])
    const index86 = await adapter.readIndex('name')
    expect(index86.keys().toArray()).toEqual(['Ada'])

    // the queue keeps going after a failed write
    await adapter.insert([{ id: '2', name: 'Bob' }])
    expect(await adapter.readIds(['2'])).toEqual([{ id: '2', name: 'Bob' }])
  })

  it('quotes table names that are not plain identifiers', async () => {
    const driver = createNodeDriver().driver
    const first = await withAdapter('sync-1-changes', driver)
    const second = await withAdapter('odd "name"', driver)

    await first.adapter.insert([{ id: '1', name: 'first' }])
    await second.adapter.insert([{ id: '1', name: 'second' }])

    expect(await first.adapter.readAll()).toEqual([{ id: '1', name: 'first' }])
    expect(await second.adapter.readAll()).toEqual([{ id: '1', name: 'second' }])
  })

  it('serializes writes of several collections sharing one driver', async () => {
    const driver = createNodeDriver().driver
    const posts = await withAdapter('posts', driver)
    const comments = await withAdapter('comments', driver)

    // Without the shared queue, the second BEGIN would run inside the first transaction.
    await Promise.all([
      posts.adapter.insert([{ id: '1' }]),
      comments.adapter.insert([{ id: '1' }]),
      posts.adapter.insert([{ id: '2' }]),
    ])

    expect(await posts.adapter.readAll()).toHaveLength(2)
    expect(await comments.adapter.readAll()).toHaveLength(1)
  })

  describe('indices', () => {
    it('rejects reading an index that was never created', async () => {
      const { adapter } = await withAdapter()
      await expect(adapter.readIndex('name')).rejects.toThrow('Index on field "name" does not exist')
    })

    it('keys every index entry by serializeValue', async () => {
      const { adapter } = await withAdapter()
      await adapter.createIndex('count')
      await adapter.createIndex('done')
      await adapter.createIndex('meta.tag')
      await adapter.insert([
        { id: '1', count: 3, done: true, meta: { tag: 'a' } },
        { id: '2', count: 4, done: false },
      ])

      const counts = await adapter.readIndex('count')
      const done = await adapter.readIndex('done')
      const tags = await adapter.readIndex('meta.tag')

      expect(counts.get('3')).toEqual(new Set(['1']))
      expect(counts.get('4')).toEqual(new Set(['2']))
      expect(done.get('true')).toEqual(new Set(['1']))
      expect(done.get('false')).toEqual(new Set(['2']))
      expect(tags.get('a')).toEqual(new Set(['1']))
      expect(tags.get(null)).toEqual(new Set(['2']))
    })

    it('indexes items that existed before the index was created', async () => {
      const { adapter } = await withAdapter()
      await adapter.insert([{ id: '1', name: 'Ada' }])

      await adapter.createIndex('name')
      await adapter.createIndex('name')

      const index156 = await adapter.readIndex('name')
      expect(index156.get('Ada')).toEqual(new Set(['1']))
    })

    it('updates index entries on replace, remove and removeAll', async () => {
      const { adapter } = await withAdapter()
      await adapter.createIndex('name')
      await adapter.insert([{ id: '1', name: 'Ada' }, { id: '2', name: 'Bob' }])

      await adapter.replace([{ id: '1', name: 'Grace' }])
      await adapter.remove([{ id: '2' }])

      const index167 = await adapter.readIndex('name')
      expect(index167.entries().toArray()).toEqual([['Grace', new Set(['1'])]])

      await adapter.removeAll()
      const clearedIndex = await adapter.readIndex('name')
      expect(clearedIndex.size).toBe(0)
    })

    it('keeps an index across restarts without rebuilding it', async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'signaldb-sqlite-'))
      cleanupPaths.push(directory)
      const location = path.join(directory, 'app.db')

      const first = createNodeDriver(location)
      const before = await withAdapter('items', first.driver)
      await before.adapter.createIndex('name')
      await before.adapter.insert([{ id: '1', name: 'Ada' }])
      await before.adapter.teardown()
      first.database.close()

      const second = createNodeDriver(location)
      const execute = vi.spyOn(second.driver, 'execute')
      const after = await withAdapter('items', second.driver)
      await after.adapter.createIndex('name')

      expect(execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO "items__index"'))).toBe(false)
      const index191 = await after.adapter.readIndex('name')
      expect(index191.get('Ada')).toEqual(new Set(['1']))
      second.database.close()
    })

    it('drops an index', async () => {
      const { adapter } = await withAdapter()
      await adapter.createIndex('name')
      await adapter.insert([{ id: '1', name: 'Ada' }])

      await adapter.dropIndex('name')

      await expect(adapter.readIndex('name')).rejects.toThrow('does not exist')
      await adapter.insert([{ id: '2', name: 'Bob' }])
      await adapter.createIndex('name')
      const nameIndex = await adapter.readIndex('name')
      expect(nameIndex.keys().toArray().toSorted((a, b) => String(a).localeCompare(String(b))))
        .toEqual(['Ada', 'Bob'])
    })
  })

  describe('query', () => {
    it('looks an id up directly and removes it from the selector', async () => {
      const { adapter } = await withAdapter()
      await adapter.insert([{ id: '1', name: 'Ada' }, { id: '2', name: 'Bob' }])

      const answer = await adapter.query?.({ selector: { id: '2', name: 'Bob' } })

      expect(answer).toEqual({ items: [{ id: '2', name: 'Bob' }], residualSelector: { name: 'Bob' } })
    })

    it('narrows on an indexed field and hands the selector back whole', async () => {
      const { adapter } = await withAdapter()
      await adapter.createIndex('count')
      await adapter.insert([{ id: '1', count: 3 }, { id: '2', count: 4 }])

      const answer = await adapter.query?.({ selector: { count: 3 } })

      expect(answer).toEqual({ items: [{ id: '1', count: 3 }], residualSelector: { count: 3 } })
    })

    it('reads everything when nothing can be narrowed', async () => {
      const { adapter } = await withAdapter()
      await adapter.createIndex('count')
      await adapter.insert([{ id: '1', count: 3, name: 'Ada' }, { id: '2', count: 4 }])

      const selectors = [
        { name: 'Ada' },
        { count: { $gt: 3 } },
        { count: null },
        { count: NaN },
        { id: { $in: ['1'] } },
      ]
      for (const selector of selectors) {
        const answer = await adapter.query?.({ selector: selector as any })
        expect(answer?.items).toHaveLength(2)
        expect(answer?.residualSelector).toEqual(selector)
      }

      const unfiltered = await adapter.query?.({ selector: undefined as any })
      expect(unfiltered?.items).toHaveLength(2)
    })
  })
})
