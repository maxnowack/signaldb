import { serializeValue } from '@signaldb/core'
import type {
  BaseItem,
  Collection,
  CollectionPlugin,
  ReactivityAdapter,
  Selector,
} from '@signaldb/core'
import type {
  SearchCursor,
  SearchMethods,
  SearchOptions,
  SearchPluginOptions,
} from './types'

const searchCacheSize = 50

/**
 * Checks whether a value is a promise, i.e. whether an adapter answered asynchronously.
 * @param value - The value to check.
 * @returns `true` for a thenable.
 */
function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return value instanceof Promise
}

/**
 * Creates a dependency that is a no-op without a reactivity adapter and outside a reactive scope.
 * @param reactivity - The collection's reactivity adapter.
 * @returns The dependency.
 */
function createDependency(reactivity: ReactivityAdapter | undefined) {
  const dependency = reactivity?.create()
  return {
    depend: () => {
      if (!dependency) return
      if (reactivity?.isInScope && !reactivity.isInScope()) return
      dependency.depend()
    },
    notify: () => dependency?.notify(),
  }
}

/**
 * Waits for a promise and ignores its failure, which is reported elsewhere.
 * @param promise - The promise to wait for.
 */
async function ignoreFailure(promise: Promise<unknown>) {
  try {
    await promise
  } catch {
    // the caller of the failed operation receives the error
  }
}

/**
 * Runs adapter calls one at a time, in order. A call made while nothing is pending runs right
 * away, so a synchronous adapter answers synchronously.
 * @returns `enqueue` to run a call and `idle` to wait for every pending call.
 */
function createQueue() {
  let tail: Promise<unknown> | undefined
  const track = (promise: Promise<unknown>) => {
    const settled = ignoreFailure(promise)
    tail = settled
    void (async () => {
      await settled
      if (tail === settled) tail = undefined
    })()
  }
  return {
    enqueue<R>(task: () => R | Promise<R>): R | Promise<R> {
      if (tail) {
        const previous = tail
        const result = (async () => {
          await previous
          return task()
        })()
        track(result)
        return result
      }
      const result = task()
      if (isPromise(result)) track(result)
      return result
    },
    idle: () => tail ?? Promise.resolve(),
  }
}

/**
 * Sorts items into the order of the ids a search returned.
 * @param items - The items, in any order.
 * @param ids - The ids, most relevant first.
 * @returns The items, most relevant first.
 */
function sortByRank<U extends { id?: unknown }>(items: U[], ids: unknown[]) {
  const rank = new Map(ids.map((id, position) => [serializeValue(id), position]))
  // eslint-disable-next-line unicorn/no-array-sort -- toSorted is unavailable on Hermes
  return [...items].sort((a, b) =>
    (rank.get(serializeValue(a.id)) as number) - (rank.get(serializeValue(b.id)) as number))
}

/**
 * A collection plugin that keeps a search index of your choice in sync with the collection and
 * adds `search()` and `rebuildSearchIndex()` to it. Install it with `withPlugins`.
 * @example
 * ```ts
 * const Posts = withPlugins(
 *   new Collection<Post>('posts', dataAdapter, { reactivity }),
 *   search({ adapter: searchAdapter, fields: { title: 1, body: 1 } }),
 * )
 * const results = Posts.search('offline', { limit: 10 }).fetch()
 * ```
 * @template T - The type of the items the collection stores.
 * @template I - The type of the items' `id`.
 * @param options - The plugin's options.
 * @param options.adapter - The search library, wrapped with `createSearchAdapter`.
 * @param options.fields - The fields the initial build reads, as a projection.
 * @param options.limit - How many results a search returns by default (default: `20`).
 * @param options.chunkSize - How many items the build indexes before it yields (default: `1000`).
 * @param options.saveDelay - How long to wait before `adapter.save` is called (default: `1000`).
 * @param options.onError - Receives errors from the adapter.
 * @returns The plugin.
 */
export default function search<T extends BaseItem<I> = BaseItem, I = any>(
  options: SearchPluginOptions<T, I>,
): CollectionPlugin<SearchMethods> {
  const {
    adapter,
    fields,
    limit: defaultLimit = 20,
    chunkSize = 1000,
    saveDelay = 1000,
    onError,
  } = options

  return (collection: Collection<T, I, any, any>, { reactivity }) => {
    const queue = createQueue()
    const indexDependency = createDependency(reactivity)
    const touchedDuringBuild = new Set<string | null>()
    const searchCache = new Map<string, {
      ids?: I[],
      dependency: ReturnType<typeof createDependency>,
    }>()
    const reportedErrors = new Set<string>()
    let isBuilding = true
    let isDisposed = false
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    let hasUnsavedChanges = false

    const report = (error: unknown) => {
      const normalized = error instanceof Error ? error : new Error(String(error))
      if (onError) {
        onError(normalized)
        return
      }
      if (reportedErrors.has(normalized.message)) return
      reportedErrors.add(normalized.message)
      // eslint-disable-next-line no-console
      console.error(`[@signaldb/search] The search adapter of collection '${collection.name}' failed. Pass \`onError\` to the search plugin to handle its errors yourself.`, normalized)
    }

    const reportFailure = async (promise: Promise<unknown>) => {
      try {
        await promise
      } catch (error) {
        report(error)
      }
    }

    const run = (task: () => void | Promise<void>) => {
      try {
        const result = queue.enqueue(task)
        if (isPromise(result)) void reportFailure(result)
      } catch (error) {
        report(error)
      }
    }

    const indexChanged = () => {
      searchCache.clear()
      indexDependency.notify()
    }

    const save = () => {
      saveTimer = undefined
      const saveIndex = adapter.save
      if (!saveIndex || !hasUnsavedChanges || isBuilding) return
      hasUnsavedChanges = false
      run(() => saveIndex.call(adapter))
    }

    const scheduleSave = () => {
      if (!adapter.save) return
      hasUnsavedChanges = true
      clearTimeout(saveTimer)
      saveTimer = setTimeout(save, saveDelay)
    }

    const touch = (id: I) => {
      if (isBuilding) touchedDuringBuild.add(serializeValue(id))
    }

    const onAdded = (item: T) => {
      touch(item.id)
      run(() => adapter.add(item))
      indexChanged()
      scheduleSave()
    }
    const onChanged = (item: T, _modifier: unknown, previousItem?: T) => {
      const previousId = previousItem?.id ?? item.id
      touch(previousId)
      touch(item.id)
      run(() => adapter.remove(previousId))
      run(() => adapter.add(item))
      indexChanged()
      scheduleSave()
    }
    const onRemoved = (item: T) => {
      touch(item.id)
      run(() => adapter.remove(item.id))
      indexChanged()
      scheduleSave()
    }
    collection.on('added', onAdded)
    collection.on('changed', onChanged)
    collection.on('removed', onRemoved)

    const build = async (isRebuild: boolean) => {
      isBuilding = true
      touchedDuringBuild.clear()
      indexChanged()
      try {
        if (isRebuild) await queue.enqueue(() => adapter.clear())
        const loadIndex = adapter.load
        const wasRestored = !isRebuild && loadIndex
          ? await queue.enqueue(() => loadIndex.call(adapter))
          : false
        if (wasRestored) return
        await collection.ready()
        const items: T[] = await collection.find({}, { async: true, fields }).fetch()
        for (let start = 0; start < items.length; start += chunkSize) {
          if (isDisposed) return
          const chunk = items.slice(start, start + chunkSize)
          for (const item of chunk) {
            if (touchedDuringBuild.has(serializeValue(item.id))) continue
            run(() => adapter.add(item))
          }
          await new Promise(resolve => setTimeout(resolve, 0))
        }
        await queue.idle()
        scheduleSave()
      } finally {
        isBuilding = false
        touchedDuringBuild.clear()
        indexChanged()
        if (hasUnsavedChanges) scheduleSave()
      }
    }

    const buildAndReport = async () => {
      try {
        await build(false)
      } catch (error) {
        if (!isDisposed) report(error)
      }
    }
    let currentBuild = buildAndReport()

    const selectIds = (ids: I[]) => ({ id: { $in: ids } }) as unknown as Selector<T>

    const searchIds = (term: string, limit: number): I[] | undefined => {
      if (term.trim() === '') return []
      const key = JSON.stringify([term, limit])
      const cached = searchCache.get(key)
      if (cached) {
        if (!cached.ids) cached.dependency.depend()
        return cached.ids
      }
      let result: I[] | Promise<I[]>
      try {
        result = queue.enqueue(() => adapter.search(term, { limit }))
      } catch (error) {
        report(error)
        return []
      }
      if (!isPromise(result)) return result.slice(0, limit)

      const entry: { ids?: I[], dependency: ReturnType<typeof createDependency> } = {
        dependency: createDependency(reactivity),
      }
      searchCache.set(key, entry)
      if (searchCache.size > searchCacheSize) {
        searchCache.delete(searchCache.keys().next().value as string)
      }
      entry.dependency.depend()
      void (async () => {
        try {
          const ids = await result
          entry.ids = ids.slice(0, limit)
        } catch (error) {
          report(error)
          entry.ids = []
        }
        entry.dependency.notify()
      })()
      return undefined
    }

    const reactiveCursor = (term: string, limit: number): SearchCursor<any> => {
      const query = () => {
        indexDependency.depend()
        if (isBuilding) return { state: 'loading' as const }
        const ids = searchIds(term, limit)
        if (!ids) return { state: 'loading' as const }
        if (ids.length === 0) return { state: 'empty' as const }
        return { state: 'found' as const, ids, cursor: collection.find(selectIds(ids)) }
      }
      const fetch = () => {
        const result = query()
        return result.state === 'found' ? sortByRank(result.cursor.fetch(), result.ids) : []
      }
      return {
        fetch,
        count: () => fetch().length,
        isLoading: () => {
          const result = query()
          if (result.state === 'loading') return true
          if (result.state === 'empty') return false
          return result.cursor.isLoading()
        },
      }
    }

    const asyncCursor = (term: string, limit: number): SearchCursor<any, true> => {
      const fetch = async () => {
        await currentBuild
        if (term.trim() === '') return []
        const found = await queue.enqueue(() => adapter.search(term, { limit }))
        const ids = found.slice(0, limit)
        if (ids.length === 0) return []
        const items = await collection.find(selectIds(ids), { async: true }).fetch()
        return sortByRank(items, ids)
      }
      return {
        fetch,
        count: async () => {
          const items = await fetch()
          return items.length
        },
        isLoading: () => {
          indexDependency.depend()
          return isBuilding
        },
      }
    }

    const methods = {
      search: (term: string, searchOptions?: SearchOptions<boolean>) => {
        const limit = searchOptions?.limit ?? defaultLimit
        return searchOptions?.async
          ? asyncCursor(term, limit)
          : reactiveCursor(term, limit)
      },
      rebuildSearchIndex: async () => {
        const previousBuild = currentBuild
        const next = (async () => {
          await previousBuild
          await build(true)
        })()
        currentBuild = ignoreFailure(next)
        await next
      },
    } as SearchMethods

    return {
      methods,
      dispose: async () => {
        isDisposed = true
        collection.off('added', onAdded)
        collection.off('changed', onChanged)
        collection.off('removed', onRemoved)
        clearTimeout(saveTimer)
        save()
        await queue.idle()
      },
    }
  }
}
