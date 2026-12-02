import Collection from './Collection'
import type { BaseItem, CollectionOptions } from './Collection'
import AutoFetchDataAdapter from './AutoFetchDataAdapter'
import type { QueryOptions } from './DataAdapter'
import type Selector from './types/Selector'
import type Signal from './types/Signal'
import type StorageAdapter from './types/StorageAdapter'
import createSignal from './utils/createSignal'
import queryId from './utils/queryId'

// Read by `@signaldb/sync` through the same `Symbol.for` key, so that it needs no import of a
// specific core version to recognize such a collection.
const adapterOwnedDataMark = Symbol.for('signaldb.adapterOwnedData')

/**
 * Options of an `AutoFetchCollection` that uses an `AutoFetchDataAdapter` shared with other
 * collections: the options of a `Collection`, without the legacy `name` and `persistence`.
 * @template T - The type of the items stored in the collection.
 * @template I - The type of the items' `id`.
 * @template E - The item type after `transformAll` (default is `T`).
 * @template U - The item type after `transform` (default is `E`).
 */
export type SharedAutoFetchCollectionOptions<
  T extends BaseItem<I>,
  I,
  E extends BaseItem = T,
  U = E,
> = Omit<CollectionOptions<T, I, E, U>, 'name' | 'persistence'>

/**
 * Options of an `AutoFetchCollection` that creates its own `AutoFetchDataAdapter`: the options of
 * a `Collection` plus those of the adapter, for this one collection.
 * @template T - The type of the items stored in the collection.
 * @template I - The type of the items' `id`.
 * @template E - The item type after `transformAll` (default is `T`).
 * @template U - The item type after `transform` (default is `E`).
 */
export interface AutoFetchCollectionOptions<
  T extends BaseItem<I>,
  I,
  E extends BaseItem = T,
  U = E,
> extends SharedAutoFetchCollectionOptions<T, I, E, U> {
  /**
   * Retrieves the items matching a selector from the remote source. Must resolve to an array of
   * items, each with an `id`; resolving to anything else counts as a failed fetch.
   */
  fetchQueryItems: (selector: Selector<T>) => Promise<T[] | undefined>,
  /**
   * The storage adapter fetched items are cached in. Without it, they are cached in memory and do
   * not survive a reload.
   */
  storage?: StorageAdapter<T, I>,
  /**
   * Called once at construction. Call the callback it hands you whenever the remote source
   * changed, and every selector the collection holds is fetched again.
   */
  registerRemoteChange?: (onChange: () => Promise<void>) => Promise<void>,
  /**
   * Merges a freshly fetched item into the one already stored (default: a shallow spread, the
   * fetched item wins).
   */
  mergeItems?: (stored: T, fetched: T) => T,
  /**
   * Milliseconds to wait after the last observer of a selector is gone before the items it
   * fetched are purged (default: 10 000; 0 purges immediately).
   */
  purgeDelay?: number,
  /**
  Called with the errors of fetches and queries (default: `console.error`).
   */
  onError?: (error: Error) => void,
}

/**
 * Splits the constructor arguments of an `AutoFetchCollection` into its data adapter and the
 * options of the `Collection` underneath.
 * @param name - The name of the collection.
 * @param adapterOrOptions - A shared `AutoFetchDataAdapter`, or the options to create one from.
 * @param [sharedOptions] - The collection options, when an adapter is shared.
 * @returns The data adapter and the collection options.
 */
function resolveArguments<T extends BaseItem<I>, I, E extends BaseItem, U>(
  name: string,
  adapterOrOptions: AutoFetchDataAdapter | AutoFetchCollectionOptions<T, I, E, U>,
  sharedOptions?: SharedAutoFetchCollectionOptions<T, I, E, U>,
) {
  if (adapterOrOptions instanceof AutoFetchDataAdapter) {
    return { dataAdapter: adapterOrOptions, options: sharedOptions }
  }
  if (typeof adapterOrOptions?.fetchQueryItems !== 'function') {
    throw new TypeError(`AutoFetchCollection '${name}' needs either an AutoFetchDataAdapter or options with a fetchQueryItems function as its second argument.`)
  }
  const {
    fetchQueryItems,
    storage,
    registerRemoteChange,
    mergeItems,
    purgeDelay,
    onError,
    ...options
  } = adapterOrOptions
  const dataAdapter = new AutoFetchDataAdapter({
    fetchQueryItems: (_collectionName, selector) => fetchQueryItems(selector as Selector<T>),
    ...(storage && { storage: () => storage }),
    ...(registerRemoteChange && { registerRemoteChange }),
    ...(mergeItems && { mergeItems: mergeItems as <V extends BaseItem>(a: V, b: V) => V }),
    ...(purgeDelay !== undefined && { purgeDelay }),
    ...(onError && { onError }),
  })
  return { dataAdapter, options }
}

/**
 * A collection whose items are fetched from a remote source on demand: the first observer of a
 * selector fetches its items, and they are purged again a while after the last observer is gone.
 *
 * It is a `Collection` backed by an `AutoFetchDataAdapter`, which does all the fetching, caching
 * and purging. The collection adds a way to keep a selector fetched without observing a cursor,
 * the reactive fetch state, and a manual re-fetch. Its items are owned by the adapter, so it
 * cannot be added to a `SyncManager`, and local writes are never sent to the remote source.
 * @template T - The type of the items stored in the collection.
 * @template I - The type of the items' `id`.
 * @template E - The item type after `transformAll` (default is `T`).
 * @template U - The item type after `transform` (default is `E`).
 */
export default class AutoFetchCollection<
  T extends BaseItem<I> = BaseItem,
  I = any,
  E extends BaseItem = T,
  U = E,
> extends Collection<T, I, E, U> {
  private dataAdapter: AutoFetchDataAdapter
  private fetchStateSignal: Signal<number>
  private stopFetchStateListener: () => void
  private registrations = new Map<string, { count: number, stop: () => void }>()

  /**
   * Creates an auto-fetching collection. Two forms exist:
   * - `new AutoFetchCollection(name, options)` creates an `AutoFetchDataAdapter` for this
   * collection alone, from the fetch options in `options`.
   * - `new AutoFetchCollection(name, dataAdapter, options?)` uses an `AutoFetchDataAdapter` that
   * other collections may share.
   * @param name - The name of the collection.
   * @param adapterOrOptions - A shared `AutoFetchDataAdapter`, or the options of the collection
   * including those of its own adapter (`fetchQueryItems`, `storage`, `registerRemoteChange`,
   * `mergeItems`, `purgeDelay`, `onError`).
   * @param [sharedOptions] - The collection options, when an adapter is shared.
   * @throws {TypeError} If the second argument is neither an `AutoFetchDataAdapter` nor options
   * with a `fetchQueryItems` function.
   */
  constructor(name: string, options: AutoFetchCollectionOptions<T, I, E, U>)
  constructor(
    name: string,
    dataAdapter: AutoFetchDataAdapter,
    options?: SharedAutoFetchCollectionOptions<T, I, E, U>,
  )

  constructor(
    name: string,
    adapterOrOptions: AutoFetchDataAdapter | AutoFetchCollectionOptions<T, I, E, U>,
    sharedOptions?: SharedAutoFetchCollectionOptions<T, I, E, U>,
  ) {
    const { dataAdapter, options } = resolveArguments(name, adapterOrOptions, sharedOptions)
    super(name, dataAdapter, options)
    this.dataAdapter = dataAdapter
    // Which items exist is decided by the adapter, not by the collection's writes. Fetched items
    // appear and are purged without any write on the collection. A sync engine that assumes it
    // owns the collection's items cannot work on top of that, and checks for this mark to say so.
    Object.defineProperty(this, adapterOwnedDataMark, { value: true, configurable: true })
    // One signal for every fetch of the collection rather than one per selector: fetches are rare
    // compared to reads, and a signal per selector would have to be released again by someone.
    this.fetchStateSignal = createSignal(options?.reactivity, 0)
    let fetchStateChanges = 0
    this.stopFetchStateListener = dataAdapter.onFetchStateChange(name, () => {
      fetchStateChanges += 1
      this.fetchStateSignal.set(fetchStateChanges)
    })
  }

  /**
   * Keeps a selector fetched and its items cached, as if a cursor on it were observed, until the
   * registration is released. Registrations are counted: every call needs its own release.
   * A registration and an observed cursor on the same query share one fetch.
   * @param selector - The selector to keep fetched.
   * @param [options] - The query options, to share the registration with a cursor that uses them.
   * The remote source is asked per selector, so they do not change what is fetched.
   * @returns A function that releases this registration; calling it again does nothing.
   */
  public registerQuery(selector: Selector<T>, options?: QueryOptions<T>) {
    const id = queryId(selector, options)
    const registration = this.registrations.get(id)
    if (registration) {
      registration.count += 1
    } else {
      const stop = this.find(selector, options).observeChanges({}, true)
      this.registrations.set(id, { count: 1, stop })
    }
    let isReleased = false
    return () => {
      if (isReleased) return
      isReleased = true
      this.unregisterQuery(selector, options)
    }
  }

  /**
   * Releases one registration made with `registerQuery`. Once the last one is released and no
   * cursor observes the query either, its items are purged after `purgeDelay`. Does nothing for a
   * query that is not registered.
   * @param selector - The selector that was registered.
   * @param [options] - The query options it was registered with.
   */
  public unregisterQuery(selector: Selector<T>, options?: QueryOptions<T>) {
    const id = queryId(selector, options)
    const registration = this.registrations.get(id)
    if (!registration) return
    registration.count -= 1
    if (registration.count > 0) return
    this.registrations.delete(id)
    registration.stop()
  }

  /**
   * Checks whether a fetch from the remote source is running for this collection — the first
   * fetch of a selector as well as a re-fetch. Use it for a refresh indicator; whether a query has
   * delivered its first result is `Cursor#isLoading()`, which stays `false` during a re-fetch.
   * ⚡️ this function is reactive!
   * @param [selector] - Only report fetches of this selector. Omit to report any fetch.
   * @returns `true` while such a fetch is running.
   */
  public isFetching(selector?: Selector<T>) {
    this.fetchStateSignal.get()
    return this.dataAdapter.isFetching(this.name, selector as Selector<BaseItem> | undefined)
  }

  /**
   * Fetches the selectors this collection holds from the remote source again — those that are
   * observed or registered, and those still waiting for their purge. Any other selector is
   * ignored. A failed fetch does not reject; it is reported through `onError` and the
   * `query.error` event.
   * @param [selector] - Only fetch this selector. Omit to fetch every selector.
   * @returns A promise that resolves once the fetched items have been stored.
   */
  public async refetch(selector?: Selector<T>) {
    await this.dataAdapter.refetch(this.name, selector as Selector<BaseItem> | undefined)
  }

  /**
   * Releases every registration made with `registerQuery`, stops following the fetch state and
   * disposes the collection.
   * @returns A promise that resolves when the collection is disposed.
   */
  public override async dispose() {
    for (const { stop } of this.registrations.values()) stop()
    this.registrations.clear()
    this.stopFetchStateListener()
    await super.dispose()
  }
}
