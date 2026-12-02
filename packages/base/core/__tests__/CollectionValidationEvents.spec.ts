import { describe, it, expect, beforeEach, vi } from 'vitest'
import Collection from '../src/Collection'
import AsyncDataAdapter from '../src/AsyncDataAdapter'
import DefaultDataAdapter from '../src/DefaultDataAdapter'
import type { CollectionBackend } from '../src/DataAdapter'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'

interface TestItem {
  id: string,
  status?: string,
  name?: string,
  updatedAt?: number,
}

const seed: TestItem[] = [
  { id: 'a', status: 'open', name: 'Anna' },
  { id: 'b', status: 'open', name: 'Ben' },
]

describe('operation-specific validation events', () => {
  let collection: Collection<TestItem>

  beforeEach(async () => {
    collection = new Collection<TestItem>('items', new DefaultDataAdapter())
    await collection.insertMany(seed.map(item => ({ ...item })))
  })

  const fetchAll = () => collection.find({}, { async: true, sort: { id: 1 } }).fetch()

  describe('validate.insert', () => {
    it('receives the item with its id before it is inserted', async () => {
      const validator = vi.fn()
      collection.on('validate.insert', validator)

      await collection.insert({ id: 'c', name: 'Cleo' })

      expect(validator).toHaveBeenCalledExactlyOnceWith({ id: 'c', name: 'Cleo' })
    })

    it('rejects the insert when it throws', async () => {
      collection.on('validate.insert', () => {
        throw new Error('invalid insert')
      })

      await expect(collection.insert({ id: 'c', name: 'Cleo' })).rejects.toThrow('invalid insert')
      expect(await fetchAll()).toEqual(seed)
    })

    it('is called for every item of insertMany', async () => {
      const validator = vi.fn()
      collection.on('validate.insert', validator)

      await collection.insertMany([{ id: 'c' }, { id: 'd' }])

      expect(validator.mock.calls).toEqual([[{ id: 'c' }], [{ id: 'd' }]])
    })

    it('is called instead of validate.update when an upsert inserts', async () => {
      const insertValidator = vi.fn()
      const updateValidator = vi.fn()
      collection.on('validate.insert', insertValidator)
      collection.on('validate.update', updateValidator)

      await collection.updateOne(
        { id: 'c' },
        { $set: { name: 'Cleo' }, $setOnInsert: { id: 'c', status: 'new' } },
        { upsert: true },
      )

      expect(updateValidator).not.toHaveBeenCalled()
      expect(insertValidator).toHaveBeenCalledExactlyOnceWith({ id: 'c', name: 'Cleo', status: 'new' })
    })

    it('is not called for updates, replaces or removes', async () => {
      const validator = vi.fn()
      collection.on('validate.insert', validator)

      await collection.updateOne({ id: 'a' }, { $set: { name: 'Annabel' } })
      await collection.replaceOne({ id: 'a' }, { name: 'Ann' })
      await collection.removeOne({ id: 'a' })

      expect(validator).not.toHaveBeenCalled()
    })
  })

  describe('validate.update', () => {
    it('receives the next item, the previous item and the modifier', async () => {
      const validator = vi.fn()
      collection.on('validate.update', validator)

      await collection.updateOne(
        { id: 'a' },
        { $set: { name: 'Annabel', updatedAt: 1 }, $setOnInsert: { status: 'new' } },
      )

      expect(validator).toHaveBeenCalledExactlyOnceWith(
        { id: 'a', status: 'open', name: 'Annabel', updatedAt: 1 },
        { id: 'a', status: 'open', name: 'Anna' },
        { $set: { name: 'Annabel', updatedAt: 1 } },
      )
    })

    it('rejects the update when it throws', async () => {
      collection.on('validate.update', (next) => {
        if (next.updatedAt == null) throw new Error('updatedAt is required')
      })

      await expect(collection.updateOne({ id: 'a' }, { $set: { name: 'Annabel' } }))
        .rejects.toThrow('updatedAt is required')
      expect(await fetchAll()).toEqual(seed)
    })

    it('validates every item of updateMany before writing any of them', async () => {
      const validator = vi.fn((next: TestItem) => {
        if (next.id === 'b') throw new Error('not b')
      })
      collection.on('validate.update', validator)

      await expect(collection.updateMany({ status: 'open' }, { $set: { status: 'done' } }))
        .rejects.toThrow('not b')
      expect(validator).toHaveBeenCalledTimes(2)
      expect(await fetchAll()).toEqual(seed)
    })

    it('is not called when nothing matches', async () => {
      const validator = vi.fn()
      collection.on('validate.update', validator)

      await collection.updateOne({ id: 'x' }, { $set: { name: 'nobody' } })
      await collection.updateMany({ id: 'x' }, { $set: { name: 'nobody' } })

      expect(validator).not.toHaveBeenCalled()
    })

    it('cannot change the stored item by mutating its arguments', async () => {
      collection.on('validate.update', (next, previous) => {
        next.name = 'mutated'
        previous.name = 'mutated'
      })

      await collection.updateOne({ id: 'a' }, { $set: { status: 'done' } })

      expect(await fetchAll()).toEqual([
        { id: 'a', status: 'done', name: 'Anna' },
        seed[1],
      ])
    })
  })

  describe('validate.replace', () => {
    it('receives the replacement with the id and the previous item', async () => {
      const validator = vi.fn()
      collection.on('validate.replace', validator)

      await collection.replaceOne({ id: 'a' }, { name: 'Ann' })

      expect(validator).toHaveBeenCalledExactlyOnceWith(
        { id: 'a', name: 'Ann' },
        { id: 'a', status: 'open', name: 'Anna' },
      )
    })

    it('rejects the replace when it throws', async () => {
      collection.on('validate.replace', () => {
        throw new Error('invalid replace')
      })

      await expect(collection.replaceOne({ id: 'a' }, { name: 'Ann' }))
        .rejects.toThrow('invalid replace')
      expect(await fetchAll()).toEqual(seed)
    })

    it('is not called for updates, and an upsert that inserts calls validate.insert', async () => {
      const replaceValidator = vi.fn()
      const insertValidator = vi.fn()
      collection.on('validate.replace', replaceValidator)
      collection.on('validate.insert', insertValidator)

      await collection.updateOne({ id: 'a' }, { $set: { name: 'Annabel' } })
      await collection.replaceOne({ id: 'c' }, { id: 'c', name: 'Cleo' }, { upsert: true })

      expect(replaceValidator).not.toHaveBeenCalled()
      expect(insertValidator).toHaveBeenCalledExactlyOnceWith({ id: 'c', name: 'Cleo' })
    })
  })

  describe('validate.remove', () => {
    it('receives the item that is about to be removed', async () => {
      const validator = vi.fn()
      collection.on('validate.remove', validator)

      await collection.removeOne({ id: 'a' })

      expect(validator).toHaveBeenCalledExactlyOnceWith({ id: 'a', status: 'open', name: 'Anna' })
    })

    it('rejects the remove when it throws', async () => {
      collection.on('validate.remove', () => {
        throw new Error('cannot remove')
      })

      await expect(collection.removeOne({ id: 'a' })).rejects.toThrow('cannot remove')
      expect(await fetchAll()).toEqual(seed)
    })

    it('validates every item of removeMany before removing any of them', async () => {
      const validator = vi.fn((previous: TestItem) => {
        if (previous.id === 'b') throw new Error('not b')
      })
      collection.on('validate.remove', validator)

      await expect(collection.removeMany({ status: 'open' })).rejects.toThrow('not b')
      expect(validator).toHaveBeenCalledTimes(2)
      expect(await fetchAll()).toEqual(seed)
    })

    it('is not called when nothing matches', async () => {
      const validator = vi.fn()
      collection.on('validate.remove', validator)

      expect(await collection.removeOne({ id: 'x' })).toBe(0)
      expect(await collection.removeMany({ id: 'x' })).toBe(0)

      expect(validator).not.toHaveBeenCalled()
    })
  })

  describe('next to the validate event', () => {
    it('runs after validate, which keeps receiving the merged item', async () => {
      const calls: string[] = []
      const validate = vi.fn(() => {
        calls.push('validate')
      })
      collection.on('validate', validate)
      collection.on('validate.insert', () => {
        calls.push('validate.insert')
      })
      collection.on('validate.update', () => {
        calls.push('validate.update')
      })
      collection.on('validate.replace', () => {
        calls.push('validate.replace')
      })

      await collection.insert({ id: 'c' })
      await collection.updateOne({ id: 'a' }, { $set: { name: 'Annabel' } })
      await collection.replaceOne({ id: 'b' }, { name: 'Benny' })

      expect(calls).toEqual([
        'validate',
        'validate.insert',
        'validate',
        'validate.update',
        'validate',
        'validate.replace',
      ])
      expect(validate.mock.calls).toEqual([
        [{ id: 'c' }],
        [{ id: 'a', status: 'open', name: 'Annabel' }],
        [{ id: 'b', name: 'Benny' }],
      ])
    })

    it('does not make validate fire for removes', async () => {
      const validate = vi.fn()
      collection.on('validate', validate)
      collection.on('validate.remove', vi.fn())

      await collection.removeOne({ id: 'a' })

      expect(validate).not.toHaveBeenCalled()
    })
  })
})

describe('what a validated write asks the data layer for', () => {
  let collection: Collection<TestItem>
  let executeQuery: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    const storage = memoryStorageAdapter<TestItem>(seed.map(item => ({ ...item })))
    collection = new Collection<TestItem>('items', new AsyncDataAdapter({ storage: () => storage }))
    await Promise.resolve(collection.isReady())
    const backend = (collection as any).backend as CollectionBackend<TestItem, string>
    executeQuery = vi.spyOn(backend, 'executeQuery')
  })

  it('does not look items up before removing them when nothing validates removes', async () => {
    collection.on('validate', vi.fn())
    collection.on('validate.update', vi.fn())

    await collection.removeOne({ id: 'a' })
    await collection.removeMany({ id: 'b' })

    expect(executeQuery).not.toHaveBeenCalled()
  })

  it('looks items up once before removing them when validate.remove is listened to', async () => {
    const validator = vi.fn()
    collection.on('validate.remove', validator)

    await collection.removeMany({ status: 'open' })

    expect(executeQuery).toHaveBeenCalledTimes(1)
    expect(validator).toHaveBeenCalledTimes(2)
  })

  it('does not look items up before updating them when only removes are validated', async () => {
    collection.on('validate.remove', vi.fn())

    await collection.updateOne({ id: 'a' }, { $set: { name: 'Annabel' } })
    await collection.updateMany({ id: 'b' }, { $set: { name: 'Benny' } })
    await collection.replaceOne({ id: 'a' }, { name: 'Ann' })

    expect(executeQuery).not.toHaveBeenCalled()
  })

  it('looks an item up once when both validate and validate.update are listened to', async () => {
    collection.on('validate', vi.fn())
    collection.on('validate.update', vi.fn())

    await collection.updateOne({ id: 'a' }, { $set: { name: 'Annabel' } })

    expect(executeQuery).toHaveBeenCalledTimes(1)
  })

  it('looks an item up before replacing it when validate.replace is listened to', async () => {
    const validator = vi.fn()
    collection.on('validate.replace', validator)

    await collection.replaceOne({ id: 'a' }, { name: 'Ann' })

    expect(executeQuery).toHaveBeenCalledTimes(1)
    expect(validator).toHaveBeenCalledOnce()
  })
})
