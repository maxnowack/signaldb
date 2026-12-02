import type { BaseItem, CollectionBackend, DataAdapter } from '@signaldb/core'

/**
 * Coordinates the `SyncManager`s of several instances that work on the same shared data. One instance is
 * elected to pull, push and listen for remote changes, while every instance records its own writes.
 * Create one with `createSyncCoordinator`.
 */
export interface SyncCoordinator {
  /**
   * Wraps the data adapter of the synced collections. A write through the wrapped adapter waits
   * while the leading instance applies pulled data, and the leading instance waits until the write's
   * change is recorded, so pulled data never overwrites a write that is not recorded yet.
   * @param dataAdapter - The data adapter the collections would use otherwise.
   * @returns The data adapter to create the synced collections with.
   */
  wrap(dataAdapter: DataAdapter): DataAdapter,
  /**
   * Takes part in the election of the leading instance; called by the `SyncManager`.
   * @param onChange - Called with `true` once this instance leads, and with `false` when another instance
   * leads.
   * @returns A function that leaves the election and gives up the lead.
   */
  elect(onChange: (isLeader: boolean) => void): () => void,
  /**
   * Keeps the writes of other instances from being applied while it runs; called by the
   * `SyncManager` of the leading instance around applying pulled data.
   * @param callback - The work to run exclusively.
   * @returns A promise resolving to what the callback resolves to.
   */
  exclusive<T>(callback: () => Promise<T>): Promise<T>,
  /**
   * Keeps the leading instance from applying pulled data until the returned function is called;
   * called by the `SyncManager` while it records a write as a change.
   * @returns A function that ends the hold.
   */
  hold(): () => void,
}

/**
 * Returns the browser's lock manager, if the environment has one.
 * @returns The lock manager or `undefined`.
 */
function getLockManager() {
  return (globalThis.navigator as Navigator | undefined)?.locks
}

/**
 * Creates the coordinator for a `SyncManager` running in several instances of one browser — tabs,
 * windows or workers — based on the Web Locks API. All instances of an app pass the same name. In an environment without Web
 * Locks — React Native or Node — every instance leads and nothing is coordinated, which is
 * correct there because there is only one instance.
 * @param name - The name shared by all instances of the app, used as the prefix of the locks.
 * @returns The coordinator to pass to the `SyncManager` as `coordinator`.
 */
export default function createSyncCoordinator(name: string): SyncCoordinator {
  const leaderLock = `${name}:leader`
  const gateLock = `${name}:gate`
  let holds = 0
  let exclusiveRuns = 0
  let holdState: 'idle' | 'requesting' | 'held' = 'idle'
  let granted: Promise<void> = Promise.resolve()
  let releaseHold: (() => void) | undefined

  const releaseIfUnused = () => {
    if (!releaseHold || holdState !== 'held' || holds > 0) return
    releaseHold()
    releaseHold = undefined
    holdState = 'idle'
  }

  const hold = () => {
    const locks = getLockManager()
    holds += 1
    if (holdState === 'idle' && locks) {
      holdState = 'requesting'
      granted = new Promise((resolve) => {
        void locks.request(gateLock, { mode: 'shared' }, () => {
          resolve()
          if (holds === 0) {
            holdState = 'idle'
            return
          }
          holdState = 'held'
          // Promise.withResolvers is missing in Safari before 17.4
          // eslint-disable-next-line unicorn/prefer-promise-with-resolvers
          return new Promise<void>((release) => {
            releaseHold = release
          })
        })
      })
    }
    let isReleased = false
    return () => {
      if (isReleased) return
      isReleased = true
      holds -= 1
      // A write's change is recorded right after the write resolves; waiting for the next task
      // keeps the hold from being released and taken again in between.
      if (holds === 0 && holdState === 'held') setTimeout(releaseIfUnused, 0)
    }
  }

  const gated = async <T>(write: () => Promise<T>) => {
    if (exclusiveRuns > 0) return write()
    const release = hold()
    try {
      await granted
      return await write()
    } finally {
      release()
    }
  }

  return {
    wrap(dataAdapter) {
      return {
        createCollectionBackend<T extends BaseItem<I>, I = any>(
          ...parameters: Parameters<DataAdapter['createCollectionBackend']>
        ) {
          const backend = dataAdapter.createCollectionBackend(
            ...parameters,
          ) as unknown as CollectionBackend<T, I>
          const wrapped: CollectionBackend<T, I> = {
            insert: item => gated(() => backend.insert(item)),
            updateOne: (selector, modifier) => gated(() => backend.updateOne(selector, modifier)),
            updateMany: (selector, modifier) => gated(() => backend.updateMany(selector, modifier)),
            replaceOne: (selector, replacement) => gated(() =>
              backend.replaceOne(selector, replacement)),
            removeOne: selector => gated(() => backend.removeOne(selector)),
            removeMany: selector => gated(() => backend.removeMany(selector)),
            registerQuery: (selector, options) => backend.registerQuery(selector, options),
            unregisterQuery: (selector, options) => backend.unregisterQuery(selector, options),
            getQueryState: (selector, options) => backend.getQueryState(selector, options),
            getQueryError: (selector, options) => backend.getQueryError(selector, options),
            getQueryResult: (selector, options) => backend.getQueryResult(selector, options),
            executeQuery: (selector, options) => backend.executeQuery(selector, options),
            onQueryStateChange: (selector, options, callback) =>
              backend.onQueryStateChange(selector, options, callback),
            dispose: () => backend.dispose(),
            isReady: () => backend.isReady(),
          }
          if (backend.retryQuery) {
            const retryQuery = backend.retryQuery.bind(backend)
            wrapped.retryQuery = (selector, options) => retryQuery(selector, options)
          }
          return wrapped
        },
      } as DataAdapter
    },
    elect(onChange) {
      const locks = getLockManager()
      if (!locks) {
        onChange(true)
        return () => { /* nothing to give up */ }
      }
      let isDisposed = false
      let releaseLead: (() => void) | undefined
      const controller = new AbortController()
      const lead = () => {
        if (isDisposed) return
        onChange(true)
        // Promise.withResolvers is missing in Safari before 17.4
        // eslint-disable-next-line unicorn/prefer-promise-with-resolvers
        return new Promise<void>((release) => {
          releaseLead = release
        })
      }
      void locks.request(leaderLock, { ifAvailable: true }, async (lock) => {
        if (lock) return lead()
        if (isDisposed) return
        onChange(false)
        try {
          await locks.request(leaderLock, { signal: controller.signal }, lead)
        } catch (error) {
          if ((error as Error).name !== 'AbortError') throw error
        }
      })
      return () => {
        isDisposed = true
        controller.abort()
        releaseLead?.()
      }
    },
    async exclusive(callback) {
      const locks = getLockManager()
      if (!locks) return callback()
      return locks.request(gateLock, { mode: 'exclusive' }, async () => {
        exclusiveRuns += 1
        try {
          return await callback()
        } finally {
          exclusiveRuns -= 1
        }
      })
    },
    hold,
  }
}
