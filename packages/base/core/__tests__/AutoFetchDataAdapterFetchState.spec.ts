import { describe, it, expect, vi } from 'vitest'
import { Collection, AutoFetchDataAdapter, createReactivityAdapter } from '../src'
import type { Selector } from '../src'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'

type Post = { id: string, title?: string, authorId?: string }

/**
 * Creates a reactivity adapter with scopes that either end with the read, like a computation
 * that re-runs, or stay open until unmounted, like a view that keeps showing a query.
 * @returns The adapter, `mount` to open a lasting scope and `read` for a scope of one read.
 */
function createMountableScope() {
  let disposers: (() => void)[] | undefined
  const reactivity = createReactivityAdapter({
    create: () => ({ depend: () => {}, notify: () => {} }),
    isInScope: () => disposers !== undefined,
    onDispose: (dispose) => {
      disposers?.push(dispose)
    },
  })

  /**
   * Runs a read in a scope that stays open until it is unmounted.
   * @param callback - The read.
   * @returns What the read returned, and a function that ends the scope.
   */
  const mount = <T>(callback: () => T) => {
    const ownDisposers: (() => void)[] = []
    disposers = ownDisposers
    try {
      return {
        value: callback(),
        unmount: () => {
          for (const dispose of ownDisposers) dispose()
        },
      }
    } finally {
      disposers = undefined
    }
  }

  /**
   * Runs a read in a scope that ends with it.
   * @param callback - The read.
   * @returns What the read returned.
   */
  const read = <T>(callback: () => T): T => {
    const { value, unmount } = mount(callback)
    unmount()
    return value
  }

  return { reactivity, mount, read }
}

/**
 * Creates a fetch function whose calls stay pending until they are resolved by hand.
 * @returns The fetch function, its mock and the pending calls in call order.
 */
function controlledFetch() {
  const pending: { selector: Selector<any>, resolve: (items: Post[] | undefined) => void }[] = []
  const fetchQueryItems = vi.fn((_collectionName: string, selector: Selector<any>) => {
    const { promise, resolve } = Promise.withResolvers<Post[] | undefined>()
    pending.push({ selector, resolve })
    return promise
  })
  return { fetchQueryItems, pending }
}

describe('AutoFetchDataAdapter fetch state', () => {
  it('reports a running fetch per selector and per collection', async () => {
    const { fetchQueryItems, pending } = controlledFetch()
    const adapter = new AutoFetchDataAdapter({
      storage: () => memoryStorageAdapter<Post>([]),
      fetchQueryItems,
    })
    const posts = new Collection<Post>('posts', adapter)
    await posts.ready()
    const changes: Selector<any>[] = []
    const unsubscribe = adapter.onFetchStateChange('posts', (selector) => {
      changes.push(selector)
    })

    expect(adapter.isFetching('posts')).toBe(false)
    const stop = posts.find({ authorId: 'a' }).observeChanges({}, true)
    await vi.waitFor(() => expect(pending).toHaveLength(1))

    expect(adapter.isFetching('posts')).toBe(true)
    expect(adapter.isFetching('posts', { authorId: 'a' })).toBe(true)
    expect(adapter.isFetching('posts', { authorId: 'b' })).toBe(false)
    expect(adapter.isFetching('comments')).toBe(false)
    expect(changes).toEqual([{ authorId: 'a' }])

    pending[0]?.resolve([{ id: '1', authorId: 'a' }])
    await vi.waitFor(() => expect(adapter.isFetching('posts')).toBe(false))
    expect(changes).toEqual([{ authorId: 'a' }, { authorId: 'a' }])

    unsubscribe()
    stop()
    await posts.dispose()
  })

  it('stops notifying a listener once it unsubscribed and routes a throwing listener to onError', async () => {
    const { fetchQueryItems, pending } = controlledFetch()
    const onError = vi.fn()
    const adapter = new AutoFetchDataAdapter({ fetchQueryItems, onError })
    const posts = new Collection<Post>('posts', adapter)
    await posts.ready()
    const removed = vi.fn()
    const unsubscribe = adapter.onFetchStateChange('posts', removed)
    unsubscribe()
    const failure = new Error('listener failed')
    adapter.onFetchStateChange('posts', () => {
      throw failure
    })

    const stop = posts.find({}).observeChanges({}, true)
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0]?.resolve([])
    await vi.waitFor(() => expect(adapter.isFetching('posts')).toBe(false))

    expect(removed).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(failure)
    stop()
  })

  it('refetches only the given observed selector and keeps the cursor out of its loading state', async () => {
    const { fetchQueryItems, pending } = controlledFetch()
    const { reactivity, mount, read } = createMountableScope()
    const adapter = new AutoFetchDataAdapter({ fetchQueryItems })
    const posts = new Collection<Post>('posts', adapter, { reactivity })
    await posts.ready()

    const stopA = posts.find({ authorId: 'a' }).observeChanges({}, true)
    const stopB = posts.find({ authorId: 'b' }).observeChanges({}, true)
    // A view that is already showing the query while its first answer is pending.
    const view = mount(() => posts.find({ authorId: 'a' }).isLoading())
    expect(view.value).toBe(true)
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    pending[0]?.resolve([{ id: '1', authorId: 'a', title: 'old' }])
    pending[1]?.resolve([{ id: '2', authorId: 'b' }])
    await vi.waitFor(() => expect(read(() => posts.find({ authorId: 'a' }).isLoading())).toBe(false))

    const refetched = adapter.refetch('posts', { authorId: 'a' })
    await vi.waitFor(() => expect(pending).toHaveLength(3))
    expect(pending[2]?.selector).toEqual({ authorId: 'a' })
    expect(adapter.isFetching('posts', { authorId: 'a' })).toBe(true)
    expect(read(() => posts.find({ authorId: 'a' }).isLoading())).toBe(false)
    expect(read(() => posts.find({ authorId: 'a' }).fetch())).toEqual([
      { id: '1', authorId: 'a', title: 'old' },
    ])

    pending[2]?.resolve([{ id: '1', authorId: 'a', title: 'new' }])
    await refetched
    expect(adapter.isFetching('posts')).toBe(false)
    await vi.waitFor(() => expect(read(() => posts.find({ authorId: 'a' }).fetch())).toEqual([
      { id: '1', authorId: 'a', title: 'new' },
    ]))

    const all = adapter.refetch('posts')
    await vi.waitFor(() => expect(pending).toHaveLength(5))
    for (const call of pending.slice(3)) call.resolve([])
    await all

    view.unmount()
    stopA()
    stopB()
  })

  it('ignores a refetch of a selector it does not hold and of an unknown collection', async () => {
    const { fetchQueryItems } = controlledFetch()
    const adapter = new AutoFetchDataAdapter({ fetchQueryItems })
    const posts = new Collection<Post>('posts', adapter)
    await posts.ready()

    await adapter.refetch('posts', { authorId: 'nobody' })
    await adapter.refetch('posts')
    await adapter.refetch('comments')
    expect(fetchQueryItems).not.toHaveBeenCalled()
  })

  it('resolves a refetch whose fetch fails and reports the failure', async () => {
    const { fetchQueryItems, pending } = controlledFetch()
    const onError = vi.fn()
    const adapter = new AutoFetchDataAdapter({ fetchQueryItems, onError })
    const posts = new Collection<Post>('posts', adapter)
    await posts.ready()
    const queryError = vi.fn()
    posts.on('query.error', queryError)

    const stop = posts.find({}).observeChanges({}, true)
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0]?.resolve([])
    await vi.waitFor(() => expect(adapter.isFetching('posts')).toBe(false))

    const refetched = adapter.refetch('posts', {})
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    pending[1]?.resolve(undefined)
    await expect(refetched).resolves.toBeUndefined()

    expect(adapter.isFetching('posts')).toBe(false)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(queryError).toHaveBeenCalledTimes(1)
    stop()
  })

  it('forgets a fetch that settles after its collection was disposed', async () => {
    const { fetchQueryItems, pending } = controlledFetch()
    const adapter = new AutoFetchDataAdapter({ fetchQueryItems, onError: () => {} })
    const posts = new Collection<Post>('posts', adapter)
    await posts.ready()

    const stop = posts.find({}).observeChanges({}, true)
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    await posts.dispose()
    pending[0]?.resolve([])
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(adapter.isFetching('posts')).toBe(false)
    stop()
  })
})
