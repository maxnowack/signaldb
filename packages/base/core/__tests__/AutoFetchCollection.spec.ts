import { describe, it, expect, vi } from 'vitest'
import {
  AutoFetchCollection,
  AutoFetchDataAdapter,
  Collection,
  DefaultDataAdapter,
  createReactivityAdapter,
} from '../src'
import type { Selector } from '../src'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'
import createReactiveScope from './helpers/createReactiveScope'

type Post = { id: string, title?: string, authorId?: string }

/**
 * Creates a fetch function whose calls stay pending until they are resolved by hand.
 * @returns The fetch function, its mock and the pending calls in call order.
 */
function controlledFetch() {
  const pending: { selector: Selector<any>, resolve: (items: Post[] | undefined) => void }[] = []
  const fetchQueryItems = vi.fn((selector: Selector<Post>) => {
    const { promise, resolve } = Promise.withResolvers<Post[] | undefined>()
    pending.push({ selector, resolve })
    return promise
  })
  return { fetchQueryItems, pending }
}

/**
 * Creates a reactivity adapter whose dependencies count how often they were notified.
 * @returns The adapter, a scope to read in, and the number of notifications so far.
 */
function createCountingScope() {
  let notifications = 0
  let disposers: (() => void)[] | undefined
  const reactivity = createReactivityAdapter({
    create: () => ({
      depend: () => {},
      notify: () => {
        notifications += 1
      },
    }),
    isInScope: () => disposers !== undefined,
    onDispose: (dispose) => {
      disposers?.push(dispose)
    },
  })

  /**
   * Runs a read inside a scope that ends with it.
   * @param callback - The read.
   * @returns What the read returned.
   */
  const read = <T>(callback: () => T): T => {
    const ownDisposers: (() => void)[] = []
    disposers = ownDisposers
    try {
      return callback()
    } finally {
      disposers = undefined
      for (const dispose of ownDisposers) dispose()
    }
  }

  return { reactivity, read, notifications: () => notifications }
}

describe('AutoFetchCollection', () => {
  it('creates its own adapter from the fetch options and answers queries from it', async () => {
    const storage = memoryStorageAdapter<Post>([])
    const fetchQueryItems = vi.fn(async (selector: Selector<Post>) => {
      expect(selector).toEqual({ authorId: 'a' })
      return [{ id: '1', authorId: 'a', title: 'fetched' }]
    })
    const posts = new AutoFetchCollection<Post>('posts', {
      fetchQueryItems,
      storage,
      mergeItems: (stored, fetched) => ({ ...stored, ...fetched, title: `${stored.title}+${fetched.title}` }),
      purgeDelay: 0,
      onError: () => {},
      registerRemoteChange: async () => {},
      indices: ['authorId'],
    })
    await posts.ready()
    await posts.insert({ id: '1', authorId: 'a', title: 'local' })

    expect(posts).toBeInstanceOf(Collection)
    await expect(posts.find({ authorId: 'a' }, { async: true }).fetch()).resolves.toEqual([
      { id: '1', authorId: 'a', title: 'local+fetched' },
    ])
    expect(fetchQueryItems).toHaveBeenCalledTimes(1)
    await expect(storage.readIndex('authorId')).resolves.toBeInstanceOf(Map)
  })

  it('caches in memory without storage and uses the default merge and purge delay', async () => {
    const posts = new AutoFetchCollection<Post>('posts', {
      fetchQueryItems: async () => [{ id: '1', title: 'fetched' }],
    })
    await expect(posts.find({}, { async: true }).fetch()).resolves.toEqual([
      { id: '1', title: 'fetched' },
    ])
  })

  it('shares an adapter with other collections', async () => {
    const fetchQueryItems = vi.fn(async (collectionName: string) => [{ id: collectionName }])
    const adapter = new AutoFetchDataAdapter({ fetchQueryItems })
    const posts = new AutoFetchCollection<Post>('posts', adapter)
    const authors = new AutoFetchCollection<Post>('authors', adapter, { indices: [] })

    await expect(posts.find({}, { async: true }).fetch()).resolves.toEqual([{ id: 'posts' }])
    await expect(authors.find({}, { async: true }).fetch()).resolves.toEqual([{ id: 'authors' }])
  })

  it('marks itself as owning its items, unlike a plain collection on the same adapter', () => {
    const adapter = new AutoFetchDataAdapter({ fetchQueryItems: async () => [] })
    const posts = new AutoFetchCollection<Post>('posts', adapter)
    const plain = new Collection<Post>('plain', adapter)

    const mark = Symbol.for('signaldb.adapterOwnedData')
    expect(Object.getOwnPropertyDescriptor(posts, mark)?.value).toBe(true)
    expect(Object.getOwnPropertyDescriptor(plain, mark)).toBeUndefined()
  })

  it('rejects an adapter that is not an AutoFetchDataAdapter', () => {
    expect(() => new AutoFetchCollection<Post>(
      'posts',
      new DefaultDataAdapter() as unknown as AutoFetchDataAdapter,
    )).toThrow(TypeError)
    expect(() => new AutoFetchCollection<Post>(
      'posts',
      undefined as unknown as AutoFetchDataAdapter,
    )).toThrow("AutoFetchCollection 'posts' needs either an AutoFetchDataAdapter")
  })

  it('keeps a registered selector fetched and shares the fetch with an observed cursor', async () => {
    const { fetchQueryItems, pending } = controlledFetch()
    const storage = memoryStorageAdapter<Post>([])
    const posts = new AutoFetchCollection<Post>('posts', { fetchQueryItems, storage, purgeDelay: 0 })
    await posts.ready()

    const release = posts.registerQuery({ authorId: 'a' })
    const releaseAgain = posts.registerQuery({ authorId: 'a' })
    const stopCursor = posts.find({ authorId: 'a' }).observeChanges({}, true)
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0]?.resolve([{ id: '1', authorId: 'a' }])
    await vi.waitFor(async () => expect(await storage.readAll()).toHaveLength(1))

    release()
    release()
    stopCursor()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(await storage.readAll()).toHaveLength(1)

    releaseAgain()
    await vi.waitFor(async () => expect(await storage.readAll()).toHaveLength(0))
    expect(fetchQueryItems).toHaveBeenCalledTimes(1)
  })

  it('releases registrations through unregisterQuery, like in v1', async () => {
    const { fetchQueryItems, pending } = controlledFetch()
    const storage = memoryStorageAdapter<Post>([])
    const posts = new AutoFetchCollection<Post>('posts', { fetchQueryItems, storage, purgeDelay: 0 })
    await posts.ready()

    posts.registerQuery({}, { limit: 1 })
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0]?.resolve([{ id: '1' }])
    await vi.waitFor(async () => expect(await storage.readAll()).toHaveLength(1))

    posts.unregisterQuery({ authorId: 'not registered' })
    posts.unregisterQuery({})
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(await storage.readAll()).toHaveLength(1)

    posts.unregisterQuery({}, { limit: 1 })
    await vi.waitFor(async () => expect(await storage.readAll()).toHaveLength(0))
  })

  it('reports reactively whether a fetch runs, without sending the cursor back to loading', async () => {
    const { fetchQueryItems, pending } = controlledFetch()
    const { reactivity, read, notifications } = createCountingScope()
    const posts = new AutoFetchCollection<Post>('posts', { fetchQueryItems, reactivity })
    await posts.ready()

    expect(read(() => posts.isFetching())).toBe(false)
    const release = posts.registerQuery({ authorId: 'a' })
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(notifications()).toBeGreaterThan(0)
    expect(read(() => posts.isFetching())).toBe(true)
    expect(read(() => posts.isFetching({ authorId: 'a' }))).toBe(true)
    expect(read(() => posts.isFetching({ authorId: 'b' }))).toBe(false)

    pending[0]?.resolve([{ id: '1', authorId: 'a' }])
    await vi.waitFor(() => expect(read(() => posts.isFetching())).toBe(false))
    expect(posts.isFetching({ authorId: 'a' })).toBe(false)

    const refetched = posts.refetch({ authorId: 'a' })
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    expect(read(() => posts.isFetching({ authorId: 'a' }))).toBe(true)
    pending[1]?.resolve([{ id: '1', authorId: 'a', title: 'new' }])
    await refetched
    expect(read(() => posts.isFetching())).toBe(false)

    const all = posts.refetch()
    await vi.waitFor(() => expect(pending).toHaveLength(3))
    pending[2]?.resolve([])
    await all
    release()
  })

  it('releases its registrations and stops following fetches when disposed', async () => {
    const { fetchQueryItems, pending } = controlledFetch()
    const { reactivity, read } = createReactiveScope()
    const adapter = new AutoFetchDataAdapter({
      fetchQueryItems: (_name, selector) => fetchQueryItems(selector),
      onError: () => {},
    })
    const posts = new AutoFetchCollection<Post>('posts', adapter, { reactivity })
    await posts.ready()
    posts.registerQuery({})
    await vi.waitFor(() => expect(pending).toHaveLength(1))

    await posts.dispose()
    pending[0]?.resolve([])
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(read(() => posts.isFetching())).toBe(false)
    expect(Collection.getCollections()).not.toContain(posts)
  })
})
