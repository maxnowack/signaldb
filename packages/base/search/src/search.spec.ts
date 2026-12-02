import {
  AsyncDataAdapter,
  Collection,
  DefaultDataAdapter,
  WorkerDataAdapter,
  WorkerDataAdapterHost,
  createReactivityAdapter,
  withPlugins,
} from '@signaldb/core'
import type {
  DataAdapter,
  WorkerDataAdapterEndpoint,
  WorkerDataAdapterHostEndpoint,
} from '@signaldb/core'
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import memoryStorageAdapter from '../../core/__tests__/helpers/memoryStorageAdapter'
import createSearchAdapter from './createSearchAdapter'
import search from './search'
import type { SearchAdapter, SearchPluginOptions } from './types'

interface Post {
  id: string,
  title: string,
  body: string,
}

const seed: Post[] = [
  { id: 'a', title: 'Reactive databases', body: 'signals and queries' },
  { id: 'b', title: 'Offline first', body: 'storage in the browser' },
  { id: 'c', title: 'Fuzzy search', body: 'databases databases everywhere' },
]

/**
 * Waits for pending timers and microtasks of the code under test.
 * @param milliseconds - How long to wait.
 * @returns A promise that resolves after the wait.
 */
const wait = (milliseconds = 10) => new Promise(resolve => setTimeout(resolve, milliseconds))

/**
 * A search engine for the tests: it ranks items by how often the term occurs in their text.
 * @param options - How the engine behaves.
 * @param options.isAsync - Whether every member answers with a promise.
 * @returns The adapter, the indexed texts and a log of the calls.
 */
function createEngine({ isAsync = false } = {}) {
  const texts = new Map<string, string>()
  const calls: string[] = []
  const answer = <R>(value: () => R): R | Promise<R> => {
    if (!isAsync) return value()
    return (async () => {
      await wait(1)
      return value()
    })()
  }
  const adapter = createSearchAdapter<Post, string>({
    add: post => answer(() => {
      calls.push(`add:${post.id}:${Object.keys(post).toSorted((a, b) => a.localeCompare(b)).join(',')}`)
      texts.set(post.id, `${post.title} ${post.body ?? ''}`.toLowerCase())
    }),
    remove: id => answer(() => {
      calls.push(`remove:${id}`)
      texts.delete(id)
    }),
    search: (term, { limit }) => answer(() => {
      calls.push(`search:${term}`)
      const needle = term.toLowerCase()
      return Array.from(texts, ([id, text]) => ({ id, hits: text.split(needle).length - 1 }))
        .filter(entry => entry.hits > 0)
        .toSorted((a, b) => b.hits - a.hits || a.id.localeCompare(b.id))
        .slice(0, limit + 1) // one too many, the plugin enforces the limit
        .map(entry => entry.id)
    }),
    clear: () => answer(() => {
      calls.push('clear')
      texts.clear()
    }),
  })
  return { adapter, texts, calls }
}

/**
 * Connects a `WorkerDataAdapter` to a `WorkerDataAdapterHost` in the same thread.
 * @param storage - The storage the host uses.
 * @returns The data adapter.
 */
function createWorkerAdapter(storage: ReturnType<typeof memoryStorageAdapter<Post, string>>) {
  const hostListeners: ((event: MessageEvent) => void)[] = []
  const clientListeners: ((event: MessageEvent) => void)[] = []
  const deliver = (listeners: ((event: MessageEvent) => void)[], data: unknown) => {
    const payload: unknown = structuredClone(data)
    queueMicrotask(() => {
      for (const listener of listeners) listener({ data: payload } as MessageEvent)
    })
  }
  const hostEndpoint: WorkerDataAdapterHostEndpoint = {
    addEventListener: (type, listener) => {
      if (type === 'message') hostListeners.push(listener as (event: MessageEvent) => void)
    },
    postMessage: (message: unknown) => deliver(clientListeners, message),
  }
  const clientEndpoint: WorkerDataAdapterEndpoint = {
    addEventListener: (type, listener) => {
      if (type === 'message') clientListeners.push(listener)
    },
    removeEventListener: () => {},
    postMessage: (message: unknown) => deliver(hostListeners, message),
    terminate: () => {},
  }
  new WorkerDataAdapterHost(hostEndpoint, { id: 'search', storage: () => storage })
  return new WorkerDataAdapter(clientEndpoint, { id: 'search' })
}

const dataAdapters: Record<string, () => DataAdapter> = {
  DefaultDataAdapter: () => new DefaultDataAdapter({
    storage: () => memoryStorageAdapter<Post, string>(structuredClone(seed), 5),
  }),
  AsyncDataAdapter: () => new AsyncDataAdapter({
    storage: () => memoryStorageAdapter<Post, string>(structuredClone(seed), 5),
  }),
  WorkerDataAdapter: () => createWorkerAdapter(
    memoryStorageAdapter<Post, string>(structuredClone(seed), 5),
  ),
}

/**
 * A minimal reactivity system: `autorun` reruns its callback a microtask after a dependency it
 * read was notified.
 * @returns The reactivity adapter and `autorun`.
 */
function createTestReactivity() {
  let active: { rerun: () => void, disposers: (() => void)[] } | undefined
  const reactivity = createReactivityAdapter({
    create: () => {
      const subscribers = new Set<() => void>()
      return {
        depend: () => {
          if (active) subscribers.add(active.rerun)
        },
        notify: () => {
          const current = [...subscribers]
          subscribers.clear()
          for (const subscriber of current) subscriber()
        },
      }
    },
    isInScope: () => active != null,
    onDispose: (callback) => {
      active?.disposers.push(callback)
    },
  })

  const autorun = <R>(callback: () => R) => {
    let isScheduled = false
    let isStopped = false
    let disposers: (() => void)[] = []
    const state = { value: undefined as R | undefined, runs: 0 }
    const scheduler = { schedule: () => {} }
    const run = () => {
      isScheduled = false
      if (isStopped) return
      for (const dispose of disposers) dispose()
      disposers = []
      active = { rerun: () => scheduler.schedule(), disposers }
      try {
        state.value = callback()
        state.runs += 1
      } finally {
        active = undefined
      }
    }
    scheduler.schedule = () => {
      if (isScheduled) return
      isScheduled = true
      queueMicrotask(run)
    }
    run()
    onTestFinished(() => {
      isStopped = true
      for (const dispose of disposers) dispose()
    })
    return state
  }

  return { reactivity, autorun }
}

/**
 * Creates a collection with the search plugin.
 * @param dataAdapter - The collection's data adapter.
 * @param options - The plugin's options.
 * @param collectionOptions - Options of the collection.
 * @param collectionOptions.reactivity - The reactivity adapter.
 * @returns The collection.
 */
function createPosts(
  dataAdapter: DataAdapter,
  options: SearchPluginOptions<Post, string>,
  collectionOptions: { reactivity?: ReturnType<typeof createReactivityAdapter> } = {},
) {
  const posts = withPlugins(
    new Collection<Post>('posts', dataAdapter, collectionOptions),
    search(options),
  )
  onTestFinished(async () => {
    await posts.ready()
    await posts.dispose()
  })
  return posts
}

/**
 * Searches and returns the ids of the results.
 * @param posts - The collection.
 * @param term - The search term.
 * @returns The ids, most relevant first.
 */
async function searchIds(posts: ReturnType<typeof createPosts>, term: string) {
  const results = await posts.search(term, { async: true }).fetch()
  return results.map(post => post.id)
}

describe('search', () => {
  for (const [name, createDataAdapter] of Object.entries(dataAdapters)) {
    for (const isAsync of [false, true]) {
      it(`stays in sync with a collection on ${name} (${isAsync ? 'async' : 'sync'} adapter)`, async () => {
        const { adapter, calls } = createEngine({ isAsync })
        const posts = createPosts(createDataAdapter(), { adapter, fields: { title: 1 } })

        expect(await searchIds(posts, 'databases')).toEqual(['a'])
        expect(calls).toContain('add:a:id,title')

        await posts.insert({ id: 'd', title: 'Databases, databases', body: '' })
        await posts.updateOne({ id: 'a' }, { $set: { title: 'Signals only' } })
        expect(await searchIds(posts, 'databases')).toEqual(['d'])

        await posts.replaceOne({ id: 'd' }, { id: 'e', title: 'Databases renamed', body: '' })
        expect(await searchIds(posts, 'databases')).toEqual(['e'])

        await posts.removeOne({ id: 'e' })
        expect(await searchIds(posts, 'databases')).toEqual([])
        expect(await posts.search('signals', { async: true }).count()).toBe(1)
      })
    }
  }

  it('keeps the newer state of an item written while the index is being built', async () => {
    const { adapter, calls } = createEngine()
    const posts = createPosts(dataAdapters.AsyncDataAdapter(), { adapter })
    await posts.ready()
    await posts.updateOne({ id: 'b' }, { $set: { title: 'Online later' } })
    expect(await searchIds(posts, 'online')).toEqual(['b'])
    expect(await searchIds(posts, 'offline')).toEqual([])
    expect(calls.filter(call => call.startsWith('add:b'))).toHaveLength(1)
  })

  it('ranks the results and applies the limit', async () => {
    const { adapter } = createEngine()
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), { adapter, limit: 1 })
    expect(await searchIds(posts, 'databases')).toEqual(['c'])
    const results = await posts.search('databases', { async: true, limit: 5 }).fetch()
    expect(results.map(post => post.id)).toEqual(['c', 'a'])
    expectTypeOf(results).toEqualTypeOf<Post[]>()
  })

  it('answers an empty term with no results', async () => {
    const { adapter, calls } = createEngine()
    const { reactivity, autorun } = createTestReactivity()
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), { adapter }, { reactivity })
    expect(await searchIds(posts, '  ')).toEqual([])
    const state = autorun(() => posts.search('').fetch())
    expect(state.value).toEqual([])
    expect(calls.some(call => call.startsWith('search:'))).toBe(false)
  })

  it('updates a reactive search when the index changes', async () => {
    const { adapter } = createEngine()
    const { reactivity, autorun } = createTestReactivity()
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), { adapter }, { reactivity })
    const state = autorun(() => {
      const cursor = posts.search('databases')
      return { ids: cursor.fetch().map(post => post.id), isLoading: cursor.isLoading() }
    })
    expect(state.value).toEqual({ ids: [], isLoading: true })

    await vi.waitFor(() => expect(state.value).toEqual({ ids: ['c', 'a'], isLoading: false }))
    await posts.insert({ id: 'd', title: 'databases databases databases', body: '' })
    await vi.waitFor(() => expect(state.value?.ids).toEqual(['d', 'c', 'a']))
    await posts.updateOne({ id: 'c' }, { $set: { body: '' } })
    await vi.waitFor(() => expect(state.value?.ids).toEqual(['d', 'a']))
  })

  it('reports a reactive search without results as not loading', async () => {
    const { adapter } = createEngine()
    const { reactivity, autorun } = createTestReactivity()
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), { adapter }, { reactivity })
    await posts.search('x', { async: true }).fetch()
    const state = autorun(() => {
      const cursor = posts.search('nothing matches this')
      return { count: cursor.count(), isLoading: cursor.isLoading() }
    })
    expect(state.value).toEqual({ count: 0, isLoading: false })
  })

  it('waits for an asynchronous adapter in a reactive search', async () => {
    const { adapter, calls } = createEngine({ isAsync: true })
    const { reactivity, autorun } = createTestReactivity()
    const posts = createPosts(dataAdapters.AsyncDataAdapter(), { adapter }, { reactivity })
    await posts.search('x', { async: true }).fetch()

    const state = autorun(() => {
      const cursor = posts.search('databases')
      return { ids: cursor.fetch().map(post => post.id), isLoading: cursor.isLoading() }
    })
    expect(state.value).toEqual({ ids: [], isLoading: true })
    await vi.waitFor(() => expect(state.value).toEqual({ ids: ['c', 'a'], isLoading: false }))
    expect(calls.filter(call => call === 'search:databases')).toHaveLength(1)
  })

  it('keeps a bounded number of asynchronous searches cached', async () => {
    const { adapter, calls } = createEngine({ isAsync: true })
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), { adapter })
    await posts.search('x', { async: true }).fetch()
    for (let index = 0; index < 60; index += 1) posts.search(`term ${index}`).fetch()
    posts.search('term 0').fetch()
    posts.search('term 59').fetch()
    const count = (term: string) => calls.filter(call => call === `search:${term}`).length
    await vi.waitFor(() => expect(count('term 0')).toBe(2), { timeout: 3000 })
    expect(count('term 59')).toBe(1)
  })

  it('reports the build of an asynchronous search as loading', async () => {
    const { adapter } = createEngine()
    const { reactivity, autorun } = createTestReactivity()
    const posts = createPosts(dataAdapters.AsyncDataAdapter(), { adapter }, { reactivity })
    const state = autorun(() => posts.search('x', { async: true }).isLoading())
    expect(state.value).toBe(true)
    await vi.waitFor(() => expect(state.value).toBe(false))
  })

  it('works without a reactivity adapter and outside a reactive scope', async () => {
    const { adapter } = createEngine({ isAsync: true })
    const { reactivity } = createTestReactivity()
    const plain = createPosts(dataAdapters.DefaultDataAdapter(), { adapter })
    const reactive = createPosts(dataAdapters.DefaultDataAdapter(), { adapter }, { reactivity })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    await plain.search('x', { async: true }).fetch()
    await reactive.search('x', { async: true }).fetch()
    expect(plain.search('databases').isLoading()).toBe(true)
    expect(reactive.search('databases').isLoading()).toBe(true)
    await wait()
    expect(plain.search('databases').fetch().map(post => post.id)).toEqual(['c', 'a'])
  })

  it('restores a saved index instead of building it', async () => {
    const { adapter, calls } = createEngine()
    let loadCount = 0
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), {
      adapter: {
        ...adapter,
        load: () => {
          loadCount += 1
          return true
        },
      },
    })
    expect(await searchIds(posts, 'databases')).toEqual([])
    expect(loadCount).toBe(1)
    expect(calls.some(call => call.startsWith('add:'))).toBe(false)
  })

  it('builds the index when no saved index could be restored', async () => {
    const { adapter } = createEngine()
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), {
      adapter: { ...adapter, load: () => false },
    })
    expect(await searchIds(posts, 'databases')).toEqual(['c', 'a'])
  })

  it('saves the index debounced, never while building, and when disposed', async () => {
    const { adapter } = createEngine()
    const save = vi.fn()
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), {
      adapter: { ...adapter, save },
      saveDelay: 20,
    })
    await posts.search('x', { async: true }).fetch()
    expect(save).not.toHaveBeenCalled()
    await wait(40)
    expect(save).toHaveBeenCalledTimes(1)

    await posts.insert({ id: 'd', title: 'one', body: '' })
    await posts.insert({ id: 'e', title: 'two', body: '' })
    await wait(40)
    expect(save).toHaveBeenCalledTimes(2)

    await posts.insert({ id: 'f', title: 'three', body: '' })
    await posts.dispose()
    expect(save).toHaveBeenCalledTimes(3)
  })

  it('saves changes made during the build once it is done', async () => {
    const { adapter } = createEngine()
    const save = vi.fn()
    const posts = createPosts(dataAdapters.AsyncDataAdapter(), {
      adapter: { ...adapter, save },
      saveDelay: 0,
      chunkSize: 1,
    })
    await posts.ready()
    await posts.insert({ id: 'd', title: 'during the build', body: '' })
    await wait(1)
    await posts.search('x', { async: true }).fetch()
    await wait(20)
    expect(save).toHaveBeenCalled()
    expect(await searchIds(posts, 'during')).toEqual(['d'])
  })

  it('rebuilds the index', async () => {
    const { adapter, calls, texts } = createEngine({ isAsync: true })
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), { adapter })
    await posts.search('x', { async: true }).fetch()
    texts.clear()
    expect(await searchIds(posts, 'databases')).toEqual([])
    await Promise.all([posts.rebuildSearchIndex(), posts.rebuildSearchIndex()])
    expect(calls.filter(call => call === 'clear')).toHaveLength(2)
    expect(await searchIds(posts, 'databases')).toEqual(['c', 'a'])
  })

  it('rejects a rebuild that failed and keeps working', async () => {
    const { adapter } = createEngine()
    let shouldFail = true
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), {
      adapter: {
        ...adapter,
        clear: () => {
          if (shouldFail) throw new Error('clear failed')
          return adapter.clear()
        },
      },
    })
    await expect(posts.rebuildSearchIndex()).rejects.toThrow('clear failed')
    shouldFail = false
    await posts.rebuildSearchIndex()
    expect(await searchIds(posts, 'databases')).toEqual(['c', 'a'])
  })

  it('passes adapter errors to onError', async () => {
    const { adapter } = createEngine()
    const onError = vi.fn()
    const failing: SearchAdapter<Post, string> = {
      ...adapter,
      add: async () => {
        throw new Error('add failed')
      },
      remove: () => {
        throw new Error('remove failed')
      },
    }
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), { adapter: failing, onError })
    await posts.search('x', { async: true }).fetch()
    await posts.removeOne({ id: 'a' })
    await wait()
    expect(onError).toHaveBeenCalledWith(new Error('add failed'))
    expect(onError).toHaveBeenCalledWith(new Error('remove failed'))
  })

  it('logs each distinct adapter error once without onError', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => error.mockRestore())
    const { adapter } = createEngine()
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), {
      adapter: {
        ...adapter,
        remove: () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- a library may throw anything
          throw 'remove failed'
        },
      },
    })
    await posts.search('x', { async: true }).fetch()
    await posts.removeOne({ id: 'a' })
    await posts.removeOne({ id: 'b' })
    expect(error).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('The search adapter of collection \'posts\' failed'),
      new Error('remove failed'),
    )
  })

  it('answers a failing search with no results in a reactive read', async () => {
    const onError = vi.fn()
    const { adapter } = createEngine()
    const { reactivity, autorun } = createTestReactivity()
    let isAsync = false
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), {
      adapter: {
        ...adapter,
        search: () => {
          if (isAsync) return Promise.reject(new Error('async search failed'))
          throw new Error('search failed')
        },
      },
      onError,
    }, { reactivity })
    await expect(posts.search('x', { async: true }).fetch()).rejects.toThrow('search failed')
    expect(autorun(() => posts.search('x').fetch()).value).toEqual([])
    isAsync = true
    const state = autorun(() => posts.search('y').isLoading())
    await vi.waitFor(() => expect(state.value).toBe(false))
    expect(onError).toHaveBeenCalledWith(new Error('search failed'))
    expect(onError).toHaveBeenCalledWith(new Error('async search failed'))
  })

  it('reports a failed build', async () => {
    const onError = vi.fn()
    const { adapter } = createEngine()
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), {
      adapter: { ...adapter, load: () => Promise.reject(new Error('load failed')) },
      onError,
    })
    expect(await searchIds(posts, 'databases')).toEqual([])
    expect(onError).toHaveBeenCalledWith(new Error('load failed'))
  })

  it('removes the previous id when a data adapter does not report the previous item', async () => {
    const { adapter, texts } = createEngine()
    const posts = createPosts(dataAdapters.DefaultDataAdapter(), { adapter })
    await posts.search('x', { async: true }).fetch()
    posts.emit('changed', { id: 'a', title: 'renamed', body: '' }, {})
    expect(texts.get('a')).toBe('renamed ')
  })

  it('stops following the collection and the build once disposed', async () => {
    const { adapter, calls } = createEngine()
    const posts = createPosts(dataAdapters.AsyncDataAdapter(), { adapter, chunkSize: 1 })
    await posts.ready()
    await wait(1)
    await posts.dispose()
    const addsAfterDispose = calls.length
    await wait(20)
    expect(calls.length).toBe(addsAfterDispose)
    expect(calls.filter(call => call.startsWith('add:')).length).toBeLessThan(seed.length)
  })
})
