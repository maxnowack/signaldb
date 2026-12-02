import type ReactivityAdapter from '../types/ReactivityAdapter'
import EventEmitter from '../utils/EventEmitter'
import type Selector from '../types/Selector'
import type Modifier from '../types/Modifier'
import type Signal from '../types/Signal'
import createSignal from '../utils/createSignal'
import pluginRegistry from '../utils/pluginRegistry'
import type DataAdapter from '../DataAdapter'
import type { CollectionBackend, QueryOptions, WriteResult } from '../DataAdapter'
import randomId from '../utils/randomId'
import DefaultDataAdapter from '../DefaultDataAdapter'
import type StorageAdapter from '../types/StorageAdapter'
import modify from '../utils/modify'
import deepClone from '../utils/deepClone'
import queryId from '../utils/queryId'
import type { QueryDelta } from '../utils/queryDelta'
import Cursor, { withinTransform } from './Cursor'
import type {
  AsyncFindOptions,
  BaseItem,
  FieldSpecifier,
  FindOptions,
  SyncFindOptions,
  Transform,
  TransformAll,
} from './types'

export type {
  AnyFindOptions,
  AsyncFindOptions,
  BaseItem,
  Transform,
  TransformAll,
  SortSpecifier,
  FieldSpecifier,
  FindOptions,
  SyncFindOptions,
} from './types'
export type { CursorOptions, QueryStateAccessor } from './Cursor'
export type { ObserveCallbacks } from './Observer'
export { default as createIndex } from '../createIndex'

/**
 * Options of a `Collection`.
 * @template T - The type of the items stored in the collection.
 * @template I - The type of the items' `id`.
 * @template E - The item type after `transformAll` (default is `T`).
 * @template U - The item type after `transform` (default is `E`).
 */
export interface CollectionOptions<T extends BaseItem<I>, I, E extends BaseItem = T, U = E> {
  /**
   * The name of the collection. Only read by the legacy `new Collection(options)` form; defaults
   * to `<class name>-<random id>`.
   * @deprecated Use new constructor parameters instead.
   */
  name?: string,
  /**
   * A storage adapter to persist the collection with. Only read by the legacy
   * `new Collection(options)` form, which wraps it in a `DefaultDataAdapter`.
   * @deprecated Use `DataAdapter` options instead.
   */
  persistence?: StorageAdapter<T, I>,

  /**
   * Generates the `id` of an inserted item (default: `randomId`). It is called for every insert;
   * an `id` already present on the item takes precedence over the generated one.
   */
  primaryKeyGenerator?: (item: Omit<T, 'id'>) => I,

  /**
  The reactivity adapter that makes cursors and the collection's state methods reactive.
   */
  reactivity?: ReactivityAdapter,
  /**
  Applied to every item a cursor returns, after `transformAll`.
   */
  transform?: Transform<E, U>,
  /**
   * Applied to the whole result of a query, together with its `fields` option, before
   * `transform`. Receives a deep clone of the items, so it can enrich many items at once (the
   * n+1 problem). Live queries of a collection with `transformAll` re-run and compare their
   * result on every change instead of applying the adapter's delta.
   *
   * An asynchronous read calls it with `{ async: true }` as a third argument and awaits a promise
   * returned for it. Build it with `reactiveOrAsync` to read related collections the way the query
   * is read: reactively inside a reactive scope, awaited with `{ async: true }` everywhere else.
   */
  transformAll?: TransformAll<T, E>,
  /**
  Field names the data adapter builds indices for.
   */
  indices?: string[],
  /**
  Enables debug mode for this collection (default: the global `Collection.enableDebugMode`).
   */
  enableDebugMode?: boolean,
  /**
   * Enables field-level reactivity for this collection's cursors (default: the global
   * `Collection.setFieldTracking`).
   */
  fieldTracking?: boolean,
}

/**
 * Splits what a backend returned from a write into the changed items and their previous state.
 * @param result - What the backend's write method returned.
 * @returns The changed items, and what each of them was before the write. An adapter that cannot
 * report the previous state yields an empty list, and the `'changed'` event omits its third
 * argument.
 */
function splitWriteResult<T extends BaseItem>(result: WriteResult<T>) {
  return Array.isArray(result) ? { items: result, previousItems: [] as T[] } : result
}

interface CollectionEvents<T extends BaseItem, E extends BaseItem = T, U = E> {
  'added': (item: T) => void,
  'changed': (item: T, modifier: Modifier<T>, previousItem?: T) => void,
  'removed': (item: T) => void,

  'observer.created': <O extends QueryOptions<T>>(selector?: Selector<T>, options?: O) => void,
  'observer.disposed': <O extends QueryOptions<T>>(selector?: Selector<T>, options?: O) => void,

  /**
   * A query backing at least one live cursor failed and will not deliver
   * results. The cursor keeps returning its neutral empty value, so without
   * listening here a consumer cannot distinguish failure from "no data".
   */
  'query.error': <O extends QueryOptions<T>>(
    error: Error,
    selector?: Selector<T>,
    options?: O,
  ) => void,

  'getItems': (selector: Selector<T> | undefined) => void,
  'find': <Async extends boolean, O extends FindOptions<T, Async>>(
    selector: Selector<T> | undefined,
    options: O | undefined,
    cursor: Cursor<E, U, Async>,
  ) => void,
  'findOne': <O extends QueryOptions<T>>(
    selector: Selector<T>,
    options: O | undefined,
    item: U | undefined,
  ) => void,
  'insert': (item: Omit<T, 'id'> & Partial<Pick<T, 'id'>>) => void,
  'updateOne': (selector: Selector<T>, modifier: Modifier<T>) => void,
  'updateMany': (selector: Selector<T>, modifier: Modifier<T>) => void,
  'replaceOne': (selector: Selector<T>, item: Omit<T, 'id'> & Partial<Pick<T, 'id'>>) => void,
  'removeOne': (selector: Selector<T>) => void,
  'removeMany': (selector: Selector<T>) => void,

  /**
   * Emitted before an item is inserted, updated or replaced, with the item as it will be stored.
   * Throwing rejects the write.
   */
  'validate': (item: T) => void,

  /**
   * Emitted after `validate` before an item is inserted, including an upsert that inserts.
   * Throwing rejects the write.
   */
  'validate.insert': (next: T) => void,

  /**
   * Emitted after `validate` for each item `updateOne` or `updateMany` is about to change, with
   * the item as it will be stored, the item as it is stored now and the modifier (without
   * `$setOnInsert`). Every item is validated before any of them is written. Throwing rejects the
   * write.
   */
  'validate.update': (next: T, previous: T, modifier: Modifier<T>) => void,

  /**
   * Emitted after `validate` before `replaceOne` replaces an item, with the replacement as it
   * will be stored and the item as it is stored now. Throwing rejects the write.
   */
  'validate.replace': (next: T, previous: T) => void,

  /**
   * Emitted for each item `removeOne` or `removeMany` is about to remove. Every item is validated
   * before any of them is removed. Throwing rejects the write.
   */
  'validate.remove': (previous: T) => void,

  '_debug.getItems': (callstack: string, selector: Selector<T> | undefined, measuredTime: number) => void,
  '_debug.find': <Async extends boolean, O extends FindOptions<T, Async>>(callstack: string, selector: Selector<T> | undefined, options: O | undefined, cursor: Cursor<E, U, Async>) => void,
  '_debug.findOne': <Async extends boolean, O extends FindOptions<T, Async>>(callstack: string, selector: Selector<T>, options: O | undefined, item: U | undefined) => void,
  '_debug.insert': (callstack: string, item: Omit<T, 'id'> & Partial<Pick<T, 'id'>>) => void,
  '_debug.updateOne': (callstack: string, selector: Selector<T>, modifier: Modifier<T>) => void,
  '_debug.updateMany': (callstack: string, selector: Selector<T>, modifier: Modifier<T>) => void,
  '_debug.replaceOne': (callstack: string, selector: Selector<T>, item: Omit<T, 'id'> & Partial<Pick<T, 'id'>>) => void,
  '_debug.removeOne': (callstack: string, selector: Selector<T>) => void,
  '_debug.removeMany': (callstack: string, selector: Selector<T>) => void,
}

/**
 * A collection of items. It provides CRUD operations, reactive queries through cursors, and
 * event-based notifications, and delegates storing and querying the items to a `DataAdapter`
 * (a `DefaultDataAdapter` unless one is passed).
 * @template T - The type of the items stored in the collection.
 * @template I - The type of the unique identifier for the items.
 * @template E - The item type after applying `transformAll` (default is `T`).
 * @template U - The item type after applying `transform` (default is `E`).
 */
export default class Collection<
  T extends BaseItem<I> = BaseItem,
  I = any,
  E extends BaseItem = T,
  U = E,
> extends EventEmitter<CollectionEvents<T, E, U>> {
  private static collections: Collection<any, any>[] = []
  private static debugMode = false
  private static batchOperationInProgress = false
  private static fieldTracking = false
  private static onCreationCallbacks: ((collection: Collection<any>) => void)[] = []
  private static onDisposeCallbacks: ((collection: Collection<any>) => void)[] = []

  // How many rows a live query may hold before it is reported as expensive.
  // `null` disables the check, which is the default: it costs a stack capture
  // per registered query, which is worth paying while developing and not in
  // production. `enableDebugMode()` turns it on.
  private static largeQueryWarningThreshold: number | null = null
  private static reportedLargeQueries = new Set<string>()

  /**
   * Enables debug mode for all collections.
   */
  static enableDebugMode = () => {
    Collection.debugMode = true
    // A query large enough to matter is exactly the kind of thing debug mode
    // exists to surface, and it is invisible otherwise. Call
    // `reportLargeQueries()` afterwards to pick a different threshold or turn
    // it off again.
    if (Collection.largeQueryWarningThreshold == null) Collection.reportLargeQueries(500)
    for (const collection of Collection.collections) {
      collection.setDebugMode(true)
    }
  }

  /**
   * Enables field tracking for all collections.
   * @param enable - A boolean indicating whether to enable field tracking.
   */
  static setFieldTracking = (
    // eslint-disable-next-line unicorn/consistent-boolean-name -- documented public parameter name
    enable: boolean,
  ) => {
    Collection.fieldTracking = enable
    for (const collection of Collection.collections) {
      collection.setFieldTracking(enable)
    }
  }

  /**
   * Returns every collection that has been created and not yet disposed. Treat the array as
   * read-only.
   * @returns The collections.
   */
  static getCollections() {
    // eslint-disable-next-line unicorn/class-reference-in-static-methods -- state lives on Collection, also for detached calls and subclasses
    return Collection.collections
  }

  /**
   * Reports live queries whose result is larger than `rows`, once each, with
   * the stack that registered them.
   *
   * A reactive query is re-evaluated whenever the data under it changes, and
   * one registered from a long-lived place — a navigation bar, a provider
   * near the root — keeps that cost for the lifetime of the application. There
   * is otherwise nothing to see: the query works, and its price is only
   * visible as an application that has grown slow. Finding one such query in a
   * real app took a purpose-built profiler and the better part of a day.
   * @param rows - Result size to report above, or `null` to switch the check off.
   */
  static reportLargeQueries(rows: number | null) {
    Collection.largeQueryWarningThreshold = rows
    // eslint-disable-next-line unicorn/class-reference-in-static-methods -- state lives on Collection, also for detached calls and subclasses
    if (rows == null) Collection.reportedLargeQueries.clear()
  }

  /**
   * Registers a callback that is called with every collection created from now on, at the end
   * of its constructor. There is no way to unregister it.
   * @param callback - Called with the new collection.
   */
  static onCreation(callback: (collection: Collection<any>) => void) {
    // eslint-disable-next-line unicorn/class-reference-in-static-methods -- state lives on Collection, also for detached calls and subclasses
    Collection.onCreationCallbacks.push(callback)
  }

  /**
   * Registers a callback that is called with every collection disposed from now on, after its
   * `dispose()` has finished. There is no way to unregister it.
   * @param callback - Called with the disposed collection.
   */
  static onDispose(callback: (collection: Collection<any>) => void) {
    // eslint-disable-next-line unicorn/class-reference-in-static-methods -- state lives on Collection, also for detached calls and subclasses
    Collection.onDisposeCallbacks.push(callback)
  }

  /**
   * Executes a batch operation: runs the callback inside `batch()` of each of the given
   * collections, so their live queries defer their requeries (and `onPostBatch` callbacks)
   * until the callback has finished, and then requery once instead of once per write.
   * The writes themselves are not made atomic. Supports both synchronous and asynchronous
   * callbacks; the callback's return value is discarded.
   *
   * **Without a `collections` argument this affects every collection in the
   * process, not only the ones being written to.** Each of them defers every
   * live query's requery until the batch ends. That is what makes a batch
   * cheap for a handful of writes belonging to one event, and what makes it
   * dangerous around a loop whose length is data-dependent: while it is open
   * nothing anywhere updates, and everything deferred is flushed at once when
   * it closes. One application wrapped a sync of roughly 1,100 records this
   * way and its screens stopped resolving their data for the whole drain.
   *
   * Pass the collections being written to whenever that scope is known — it is
   * both cheaper and safer. `Collection.batch([logs, versions], () => …)`
   * defers those two and leaves everything else live.
   *
   * For an operation that spans `await`s — a write followed by whatever
   * derives from it — reach for `reactiveTransaction` instead. It holds only
   * the notification of reactive scopes, not the query pipeline, so it is safe
   * to keep open for as long as the operation takes, and every scope is woken
   * once at the end rather than once per phase (reactiveTransaction.ts).
   * @param collections - The collections to batch. Omit to batch all of them.
   * @param callback - The batch operation to execute.
   * @returns A promise that resolves once the batch has ended if the callback returns a promise,
   * otherwise `void`.
   * @throws {TypeError} If no callback is passed.
   */
  static batch<ReturnType>(callback: () => Promise<ReturnType>): Promise<void>
  static batch<ReturnType>(callback: () => ReturnType): void
  static batch<ReturnType>(
    collections: Collection<any, any, any, any>[],
    callback: () => Promise<ReturnType>,
  ): Promise<void>

  static batch<ReturnType>(
    collections: Collection<any, any, any, any>[],
    callback: () => ReturnType,
  ): void

  static batch<ReturnType>(
    collectionsOrCallback: Collection<any, any, any, any>[]
      | (() => ReturnType | Promise<ReturnType>),
    maybeCallback?: () => ReturnType | Promise<ReturnType>,
  ): void | Promise<void> {
    const isScoped = Array.isArray(collectionsOrCallback)
    const callback = (isScoped ? maybeCallback : collectionsOrCallback) as
      () => ReturnType | Promise<ReturnType>
    if (typeof callback !== 'function') throw new TypeError('Collection.batch requires a callback')
    // eslint-disable-next-line unicorn/class-reference-in-static-methods -- state lives on Collection, also for detached calls and subclasses
    const collections = isScoped ? collectionsOrCallback : Collection.collections

    // Only a batch that really covers every collection may claim the global
    // flag; a scoped one must not make unrelated collections report themselves
    // as batching through `isBatchOperationInProgress()`.
    if (!isScoped) Collection.batchOperationInProgress = true

    const execute = () => collections.reduce<
      () => ReturnType | Promise<ReturnType>
    >(
      (memo, collection) => () => {
        return collection.batch(memo) as ReturnType | Promise<ReturnType>
      },
      callback,
    )()

    const afterBatch = () => {
      if (!isScoped) Collection.batchOperationInProgress = false
    }

    let maybePromise: ReturnType | Promise<ReturnType>
    try {
      maybePromise = execute()
    } catch (error) {
      // A synchronously throwing callback must not leave the batch flag
      // stuck at `true` — that would defer every requery forever (see the
      // rejection branch below).
      afterBatch()
      throw error
    }

    if (maybePromise && typeof (maybePromise as any).then === 'function') {
      return (maybePromise as Promise<ReturnType>)
        // eslint-disable-next-line unicorn/prefer-await, unicorn/prefer-then-catch -- a sync callback stays sync; `.catch()` would rerun afterBatch()
        .then(
          () => afterBatch(),
          (error) => {
            // Rejections need the same cleanup as fulfillment — otherwise
            // `batchOperationInProgress` stays `true` and all deferred
            // requeries are never flushed, silently freezing reactivity.
            afterBatch()
            throw error
          },
        )
    }
    afterBatch()
  }

  private backend: CollectionBackend<T, I>
  private options: CollectionOptions<T, I, E, U>
  private isPullingSignal: Signal<boolean>
  private isPushingSignal: Signal<boolean>
  private readySignal: Signal<boolean>
  private debugMode
  private batchOperationInProgress = false
  private isDisposed = false
  private postBatchCallbacks = new Set<() => void>()
  private fieldTracking = false
  private queryListenersMap: Map<string, number> = new Map()
  // Which registered queries have delivered an outcome at least once, backing
  // `Cursor#isLoading()`. Kept here rather than on a cursor because a cursor is
  // rebuilt on every reactive re-run, and rather than in the data adapters
  // because deriving it from the state they already publish needs no change to
  // the `CollectionBackend` contract. Keyed and dropped exactly like
  // `queryListenersMap`, so a query that gets unregistered starts out pending
  // again — which is correct, since the adapter re-executes it on the next
  // registration.
  private settledQueriesSet: Set<string> = new Set()
  // The same for the queries a synchronous transformAll read: whether they had all settled once
  // the query itself had. Kept per query, not per cursor, for the same reason.
  private settledRelatedQueriesSet: Set<string> = new Set()
  public readonly name: string

  /**
   * Creates a collection and its backend from the data adapter, registers it in
   * `Collection.getCollections()` and calls the `onCreation` callbacks.
   *
   * Two forms exist:
   * - `new Collection(name, dataAdapter, options?)` — the collection is backed by `dataAdapter`.
   * - `new Collection(options?)` — legacy form. The name is taken from the deprecated
   * `options.name`, and the collection is backed by a `DefaultDataAdapter` that persists to the
   * deprecated `options.persistence`, if given.
   * @param name - The name of the collection.
   * @param dataAdapter - The data adapter that creates the collection's backend.
   * @param options - Optional configuration for the collection.
   * @param options.name - Deprecated, legacy form only. The name of the collection.
   * @param options.persistence - Deprecated, legacy form only. A storage adapter for the
   * `DefaultDataAdapter`; pass a `DataAdapter` instead.
   * @param options.primaryKeyGenerator - Generates the `id` of inserted items that have none
   * (default: `randomId`).
   * @param options.reactivity - The reactivity adapter that makes queries reactive.
   * @param options.transform - Applied to every item a cursor returns.
   * @param options.transformAll - Applied to a query's whole result before `transform`, e.g. to
   * solve the n+1 problem; awaited on an asynchronous read, see `CollectionOptions.transformAll`.
   * @param options.indices - Field names the data adapter builds indices for.
   * @param options.enableDebugMode - Enables debug mode for this collection.
   * @param options.fieldTracking - Enables field-level reactivity for this collection.
   */
  constructor(options?: CollectionOptions<T, I, E, U>)
  constructor(name: string, dataAdapter: DataAdapter, options?: CollectionOptions<T, I, E, U>)
  constructor(
    nameOrOptions: string | CollectionOptions<T, I, E, U> | undefined,
    maybeDataAdapter?: DataAdapter,
    maybeOptions?: CollectionOptions<T, I, E, U>,
  ) {
    super()

    const name = typeof nameOrOptions === 'string'
      ? nameOrOptions
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      : nameOrOptions?.name || `${this.constructor.name}-${randomId()}`
    const options = typeof nameOrOptions === 'string'
      ? maybeOptions || {}
      : nameOrOptions || {}

    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const persistence = options.persistence
    const dataAdapter = maybeDataAdapter || new DefaultDataAdapter({
      ...(persistence && { storage: () => persistence }),
    })

    Collection.collections.push(this)
    this.name = name
    this.options = { ...options }
    this.fieldTracking = this.options.fieldTracking ?? Collection.fieldTracking
    this.debugMode = this.options.enableDebugMode ?? Collection.debugMode

    this.isPullingSignal = createSignal(this.options.reactivity, false)
    this.isPushingSignal = createSignal(this.options.reactivity, false)
    this.readySignal = createSignal(this.options.reactivity, false)
    if (this.options.reactivity) pluginRegistry.reactivity.set(this, this.options.reactivity)

    this.backend = dataAdapter.createCollectionBackend<T, I, E, U>(
      this,
      this.options.indices ?? [],
    )
    void this.backend.isReady()
      .then(() => {
        this.readySignal.set(true)
      })
      .catch(() => { /* initialization failed; keep not-ready state */ })

    for (const callback of Collection.onCreationCallbacks) callback(this)
  }

  /**
   * Reports a live query the first time its result is found to be larger than
   * the configured threshold. Once per query, because it re-runs on every
   * write and a warning per write would be its own performance problem.
   * @param selector - The query's selector.
   * @param options - The query's options.
   * @param registrationStack - Where the query was registered, if captured.
   */
  private reportIfLargeQuery(
    selector: Selector<T>,
    options: QueryOptions<T> | undefined,
    registrationStack = '',
  ) {
    const threshold = Collection.largeQueryWarningThreshold
    if (threshold == null) return
    const id = `${this.name}:${queryId(selector, options)}`
    if (Collection.reportedLargeQueries.has(id)) return

    const rows = this.backend.getQueryResult(selector, options || {}).length
    if (rows <= threshold) return
    Collection.reportedLargeQueries.add(id)

    // The selector's *keys*, never its values: the shape is what identifies the
    // problem — an empty one means the query holds the whole collection — and
    // the values would put user data into a log.
    const keys = selector && typeof selector === 'object' ? Object.keys(selector) : []
    // eslint-disable-next-line no-console
    console.warn(
      `[SignalDB] Live query on "${this.name}" holds ${rows} rows `
      + `with selector {${keys.join(', ')}}. It is re-evaluated on every write to this `
      + `collection, for as long as it stays registered. ${registrationStack}`,
    )
  }

  private profile<ReturnValue>(
    fn: () => ReturnValue,
    measureFunction: (measuredTime: number) => void,
  ) {
    if (!this.debugMode) return fn()
    const startTime = performance.now()
    const handleProfileEnd = (result: ReturnValue) => {
      const endTime = performance.now()
      measureFunction(endTime - startTime)
      return result
    }
    const maybePromise = fn()
    return maybePromise instanceof Promise
      // eslint-disable-next-line unicorn/prefer-await -- answers synchronously unless the call is async
      ? maybePromise.then(handleProfileEnd)
      : handleProfileEnd(maybePromise)
  }

  private executeInDebugMode(fn: (callstack: string) => void) {
    if (!this.debugMode) return
    // eslint-disable-next-line unicorn/error-message
    const callstack = new Error().stack || ''
    fn(callstack)
  }

  private transform(item: E): U {
    return this.options.transform ? this.options.transform(item) : (item as unknown as U)
  }

  private transformAll(
    items: T[],
    fields: FieldSpecifier<T> | undefined,
    isAsync: boolean,
    reads?: Cursor<any, any, boolean>[],
  ): E[] | Promise<E[]> {
    if (!this.options.transformAll) return items as unknown as E[]
    const transformAll = this.options.transformAll
    // One built with reactiveOrAsync answers `{ async: true }` with a promise, which the declared
    // return type leaves out so that existing callers of a TransformAll keep their array.
    return withinTransform(() => (isAsync
      ? transformAll(deepClone(items), fields, { async: true }) as E[] | Promise<E[]>
      : transformAll(deepClone(items), fields)), reads)
  }

  private getItem<
    Async extends boolean,
    O extends Omit<FindOptions<T, Async>, 'limit'> = Omit<FindOptions<T, Async>, 'limit'>,
  >(
    selector: Selector<T>,
    options: O,
  ): Async extends true ? Promise<T | undefined> : T | undefined {
    const itemsOrPromise = this.getItems(selector, { ...options, limit: 1 })
    if (itemsOrPromise instanceof Promise) {
      // eslint-disable-next-line unicorn/prefer-await -- answers synchronously unless the call is async
      return itemsOrPromise.then((items) => {
        return items[0] || undefined
      }) as Async extends true ? Promise<T | undefined> : T | undefined
    }
    return itemsOrPromise[0] as Async extends true ? Promise<T | undefined> : T | undefined
  }

  private getItems<
    Async extends boolean,
    O extends FindOptions<T, Async> = FindOptions<T, Async>,
  >(
    selector: Selector<T>,
    options: O,
  ): Async extends true ? Promise<T[]> : T[] {
    this.emit('getItems', selector)
    return this.profile(
      () => {
        if (!options?.async) return this.backend.getQueryResult(selector, options)

        this.isPullingSignal.set(true)
        return this.backend.executeQuery(selector, options)
          // eslint-disable-next-line unicorn/prefer-await -- keeps when isPulling() flips back
          .finally(() => {
            this.isPullingSignal.set(false)
          })
      },
      measuredTime => this.executeInDebugMode(callstack => this.emit('_debug.getItems', callstack, selector, measuredTime)),
    ) as Async extends true ? Promise<T[]> : T[]
  }

  /**
   * Tells whether a write has to read the items it touches before writing them, because the
   * `validate` event or the given operation-specific validation event has a listener.
   * @param event - The operation-specific validation event of the write.
   * @returns `true` if a validator is listening.
   */
  private isValidating(event: 'validate.update' | 'validate.replace') {
    return this.listenerCount('validate') > 0 || this.listenerCount(event) > 0
  }

  /**
   * Emits `validate` and `validate.update` for an item an update is about to change.
   * @param item - The item as it is stored now.
   * @param modifier - The modifier of the update, without `$setOnInsert`.
   */
  private validateUpdate(item: T, modifier: Modifier<T>) {
    const next = modify(deepClone(item), modifier)
    this.emit('validate', next)
    if (this.listenerCount('validate.update') > 0) {
      this.emit('validate.update', deepClone(next), deepClone(item), modifier)
    }
  }

  private async withPushState<ReturnType>(
    asyncFunction: () => Promise<ReturnType>,
  ): Promise<ReturnType> {
    this.isPushingSignal.set(true)
    try {
      return await asyncFunction()
    } finally {
      this.isPushingSignal.set(false)
    }
  }

  private queryListeners(
    query: { selector: Selector<T>, options?: QueryOptions<T> },
  ): number

  private queryListeners(
    query: { selector: Selector<T>, options?: QueryOptions<T> },
    listeners: number,
  ): void

  private queryListeners(
    query: { selector: Selector<T>, options?: QueryOptions<T> },
    listeners?: number,
  ) {
    const id = queryId(query.selector, query.options)
    return listeners == null
      ? this.queryListenersMap.get(id) ?? 0
      : this.queryListenersMap.set(id, listeners)
  }

  /**
   * Checks whether this collection is inside a batch: an unscoped `Collection.batch()`, a scoped
   * `Collection.batch()` that names this collection, or this collection's own `batch()`.
   * @returns `true` while such a batch is running.
   */
  public isBatchOperationInProgress() {
    return Collection.batchOperationInProgress || this.batchOperationInProgress
  }

  /**
   * Checks whether a `find(…, { async: true })` query is currently running on the collection.
   * It does not describe the initial load from storage; use `ready()` or `isReady()` for that.
   * ⚡️ this function is reactive!
   * @returns A boolean indicating if an async query is running.
   */
  public isPulling() {
    return this.isPullingSignal.get() ?? false
  }

  /**
   * Checks whether a write is currently running on the collection.
   * ⚡️ this function is reactive!
   * @returns A boolean indicating if a write is running.
   */
  public isPushing() {
    return this.isPushingSignal.get() ?? false
  }

  /**
   * Checks whether `isPulling()` or `isPushing()` is `true`, i.e. whether an async query
   * or a write is currently running. It does not describe the initial load from storage;
   * use `ready()` or `isReady()` for that, and `Cursor#isLoading()` for a single query.
   * ⚡️ this function is reactive!
   * @returns A boolean indicating if an async query or a write is running.
   */
  public isLoading() {
    const isPulling = this.isPulling()
    const isPushing = this.isPushing()
    return isPulling || isPushing
  }

  /**
   * Retrieves the current debug mode status of the collection.
   * @returns A boolean indicating whether debug mode is enabled for the collection.
   */
  public getDebugMode() {
    return this.debugMode
  }

  /**
   * Enables or disables debug mode for the collection.
   * When debug mode is enabled, additional debugging information and events are emitted.
   * @param enable - A boolean indicating whether to enable (`true`) or disable (`false`) debug mode.
   */
  public setDebugMode(
    // eslint-disable-next-line unicorn/consistent-boolean-name -- documented public parameter name
    enable: boolean,
  ) {
    this.debugMode = enable
  }

  /**
   * Enables or disables field tracking for the collection.
   * @param enable - A boolean indicating whether to enable (`true`) or disable (`false`) field tracking.
   */
  public setFieldTracking(
    // eslint-disable-next-line unicorn/consistent-boolean-name -- documented public parameter name
    enable: boolean,
  ) {
    this.fieldTracking = enable
  }

  /**
   * Resolves when the storage adapter finished initializing
   * and the collection is ready to be used.
   * @returns A promise that resolves when the collection is ready.
   * @example
   * ```ts
   * const collection = new Collection('items', dataAdapter)
   * await collection.ready()
   *
   * await collection.insert({ name: 'Item 1' })
   * ```
   */
  public async ready() {
    return this.backend.isReady()
  }

  /**
   * Checks if the collection is ready.
   * ⚡️ this function is reactive!
   * @returns A boolean indicating whether the collection is ready.
   */
  public isReady() {
    return this.readySignal.get() ?? false
  }

  /**
   * Disposes the collection, unregisters storage adapters, clears memory, and
   * cleans up all resources used by the collection.
   * @returns A promise that resolves when the collection is disposed.
   */
  public async dispose() {
    const pluginDisposers = pluginRegistry.disposers.get(this) ?? []
    pluginRegistry.disposers.delete(this)
    for (const dispose of pluginDisposers) await dispose()
    await this.backend.dispose()
    this.isDisposed = true
    this.removeAllListeners()
    Collection.collections = Collection.collections.filter(collection => collection !== this)
    for (const callback of Collection.onDisposeCallbacks) callback(this)
  }

  /**
   * Finds multiple items in the collection based on a selector and optional options.
   * Returns a cursor for reactive data queries.
   * @param [selector] - The criteria to select items.
   * @param [options] - Options for the find operation, such as limit and sort.
   * @returns A cursor to fetch and observe the matching items.
   */
  public find(
    selector?: Selector<T>,
    options?: SyncFindOptions<T>,
  ): Cursor<E, U, false>

  public find(
    selector: Selector<T> | undefined,
    options: AsyncFindOptions<T>,
  ): Cursor<E, U, true>

  public find(
    selector?: Selector<T>,
    options?: FindOptions<T, boolean>,
  ): Cursor<E, U, boolean>

  public find<Async extends boolean>(
    selector: Selector<T> = {},
    options?: FindOptions<T, Async>,
  ): Cursor<E, U, Async> {
    if (this.isDisposed) throw new Error('Collection is disposed')
    if (selector !== undefined && (!selector || typeof selector !== 'object')) throw new Error('Invalid selector')
    // What the latest synchronous transformAll read. Its result is only as complete as theirs.
    let relatedCursors: Cursor<any, any, boolean>[] = []
    const getTransformedItems = () => {
      const itemsOrPromise = this.getItems(selector, options || {})
      if (itemsOrPromise instanceof Promise) {
        // eslint-disable-next-line unicorn/prefer-await -- answers synchronously unless the call is async
        return itemsOrPromise.then((items) => {
          return this.transformAll(items, options?.fields, true)
        })
      }
      const reads: Cursor<any, any, boolean>[] = []
      const transformed = this.transformAll(itemsOrPromise, options?.fields, false, reads)
      relatedCursors = reads
      if (transformed instanceof Promise) {
        throw new TypeError('transformAll returned a promise for a synchronous read. Read the query with { async: true }, or build transformAll with reactiveOrAsync so it answers a synchronous read synchronously.')
      }
      return transformed
    }
    const cursor = new Cursor<E, U, Async>(
      getTransformedItems as Async extends true
        ? () => Promise<E[]>
        : () => E[],
      {
        reactive: this.options.reactivity,
        fieldTracking: this.fieldTracking,
        ...options,
        transform: this.transform.bind(this),
        queryState: {
          hasSettled: () => {
            // An adapter that answers synchronously reports `'complete'` from
            // the start, so a cursor over one is never in a loading state.
            const state = this.backend.getQueryState(selector, options || {})
            const hasSettled = this.settledQueriesSet.has(queryId(selector, options))
              || state === 'complete' || state === 'error'
            if (!hasSettled) return false
            // Latched like the query's own state: a write that makes transformAll read something
            // new later does not send a settled query back into loading.
            if (this.settledRelatedQueriesSet.has(queryId(selector, options))) return true
            // Asking the related cursors is a reactive read of their state, so a scope waiting on
            // this one is woken when the last of them settles.
            const hasSettledRelated = withinTransform(
              () => relatedCursors.every(related => !related.isLoading()),
            )
            if (hasSettledRelated) this.settledRelatedQueriesSet.add(queryId(selector, options))
            return hasSettledRelated
          },
          // The latch is set by the very callback that notifies, so a cursor
          // can never be woken to read a state that has not been recorded yet,
          // whatever order the backend runs its subscribers in.
          onSettled: callback => this.backend.onQueryStateChange(
            selector,
            options || {},
            (state) => {
              if (state !== 'complete' && state !== 'error') return
              this.settledQueriesSet.add(queryId(selector, options))
              callback()
            },
          ),
        },
        bindEvents: (requery, applyDelta) => {
          const handleRequery = () => {
            if (this.batchOperationInProgress) {
              this.postBatchCallbacks.add(requery)
              return
            }
            requery()
          }

          // A `transformAll` sits between the backend's result and what the cursor holds, and it
          // is free to produce anything at all — so a delta describing the backend's result says
          // nothing about the cursor's. Those collections keep comparing.
          const canApplyDeltas = !this.options.transformAll && !options?.async

          // register query if not yet registered
          const listeners = this.queryListeners({ selector, options })
          const didRegister = listeners === 0
          if (didRegister) this.backend.registerQuery(selector, options || {})
          this.queryListeners({ selector, options }, listeners + 1)

          // Captured at registration, not at completion: by the time the result
          // arrives the stack is the adapter's, and the only useful thing to
          // report is where the query was asked for.
          const registrationStack = didRegister && Collection.largeQueryWarningThreshold != null
            ? new Error('query registered here').stack
            : undefined
          // A synchronous adapter already holds the result here and never
          // reports `'complete'`, so the check has to happen at both points.
          // Reporting is once per query, which makes the overlap harmless.
          if (didRegister) this.reportIfLargeQuery(selector, options, registrationStack)

          const queryStateChangeCleanup = this.backend.onQueryStateChange(
            selector,
            options || {},
            (state, delta) => {
              // Latched here, where every observer of a registered query listens, and not only
              // in `onSettled`, which exists only while someone depends on `isLoading()`. A query
              // that settled unwatched would otherwise read as loading the next time a re-run sends
              // it through `'active'`.
              if (state === 'complete' || state === 'error') {
                this.settledQueriesSet.add(queryId(selector, options))
              }
              // A failed query never reaches `'complete'`, so the cursor keeps
              // serving its neutral empty value — indistinguishable from "no
              // data" for anyone reading it. Surfacing the failure as an event
              // is the only way a consumer can tell the difference. Requerying
              // here would be pointless (the backend result is still empty)
              // and risks a loop, so it deliberately does not.
              if (state === 'error') {
                const queryError = this.backend.getQueryError(selector, options || {})
                  || new Error(`Query on "${this.name}" failed`)
                this.emit('query.error', queryError, selector, options)
                return
              }
              if (state !== 'complete') return
              this.reportIfLargeQuery(selector, options, registrationStack)
              // Inside a batch the update is deferred to the end of it, by which point this delta
              // is one of several and no longer describes the whole change — so the batch always
              // ends in a comparison.
              if (delta != null && canApplyDeltas && !this.batchOperationInProgress) {
                applyDelta(delta as unknown as QueryDelta<E>)
                return
              }
              handleRequery()
            },
          )
          this.emit('observer.created', selector, options)
          return () => {
            // Use queueMicrotask instead of setTimeout to avoid race conditions
            // while still allowing batching of quick register/unregister calls
            queueMicrotask(() => {
              // unregister query if no more listeners
              const newListeners = Math.max(0, this.queryListeners({ selector, options }) - 1)
              // The count decides, and only the count. Asking additionally whether *this*
              // observer was the one that registered leaks the query permanently: a rerun that
              // creates its replacement before the old one's cleanup runs — which the microtask
              // above deliberately allows — hands the count to an observer for which
              // `didRegister` is false, and when that one is disposed the count reaches zero with
              // nobody left who is allowed to act on it. The backend keeps the query registered
              // and maintains its result on every write for the rest of the session, while
              // `queryListeners` reads zero, so the next observer registers it a second time and
              // is answered with the whole result again.
              //
              // The race that guard was written for is already covered here: an observer that
              // registered in the meantime has incremented the count, so `newListeners` is not
              // zero and nothing is unregistered.
              if (newListeners === 0) {
                this.backend.unregisterQuery(selector, options || {})
                this.settledQueriesSet.delete(queryId(selector, options))
                this.settledRelatedQueriesSet.delete(queryId(selector, options))
              }
              this.queryListeners({ selector, options }, newListeners)

              queryStateChangeCleanup()
              this.emit('observer.disposed', selector, options)
            })
          }
        },
      },
    )
    this.emit('find', selector, options, cursor)
    this.executeInDebugMode(callstack => this.emit('_debug.find', callstack, selector, options, cursor))
    return cursor
  }

  /**
   * Finds a single item in the collection based on a selector and optional options.
   * Returns the found item or undefined if no item matches.
   * ⚡️ this function is reactive!
   * @param selector - The criteria to select the item.
   * @param [options] - Options for the find operation, such as projection.
   * @returns The found item or `undefined`, or a promise resolving to it with `{ async: true }`.
   */
  public findOne(
    selector: Selector<T>,
    options?: Omit<SyncFindOptions<T>, 'limit'>,
  ): U | undefined

  public findOne(
    selector: Selector<T>,
    options: Omit<AsyncFindOptions<T>, 'limit'>,
  ): Promise<U | undefined>

  public findOne(
    selector: Selector<T>,
    options?: Omit<FindOptions<T, boolean>, 'limit'>,
  ): Promise<U | undefined> | U | undefined

  public findOne(
    selector: Selector<T>,
    options?: Omit<FindOptions<T, boolean>, 'limit'>,
  ): Promise<U | undefined> | U | undefined {
    if (this.isDisposed) throw new Error('Collection is disposed')
    const cursor = this.find(selector, {
      limit: 1,
      ...options,
    } as FindOptions<T, boolean>)
    const handleItems = (items: U[]) => {
      const returnValue = items[0] || undefined
      this.emit('findOne', selector, options, returnValue)
      this.executeInDebugMode(callstack => this.emit('_debug.findOne', callstack, selector, options, returnValue))
      return returnValue
    }

    const maybePromise = cursor.fetch()
    return (maybePromise instanceof Promise
      // eslint-disable-next-line unicorn/prefer-await -- answers synchronously unless the call is async
      ? maybePromise.then(handleItems)
      : handleItems(maybePromise))
  }

  /**
   * Performs a batch operation on this collection. While the callback runs, live queries that
   * would requery defer it, and `onPostBatch` callbacks are queued; when it has finished (also if
   * it throws or rejects), the deferred callbacks run once each. Live queries that changed inside
   * the batch re-run and compare their result instead of applying the adapter's delta. The writes
   * themselves are not made atomic. A nested call simply runs the callback.
   * @param callback - The batch operation to execute.
   * @returns A promise that resolves once the batch has ended if the callback returns a promise,
   * otherwise `void`.
   */
  public batch<ReturnType>(callback: () => Promise<ReturnType>): Promise<void>
  public batch<ReturnType>(callback: () => ReturnType): void
  public batch<ReturnType>(callback: () => ReturnType | Promise<ReturnType>): void | Promise<void> {
    if (this.batchOperationInProgress) return callback() as void | Promise<void>
    this.batchOperationInProgress = true

    const afterBatch = () => {
      this.batchOperationInProgress = false
      this.postBatchCallbacks.forEach(callback_ => callback_())
      this.postBatchCallbacks.clear()
    }

    let maybePromise: ReturnType | Promise<ReturnType>
    try {
      maybePromise = callback()
    } catch (error) {
      // A synchronously throwing callback must not leave the batch flag
      // stuck at `true` — that would defer every requery forever (see the
      // rejection branch below).
      afterBatch()
      throw error
    }

    if (maybePromise && typeof (maybePromise as any).then === 'function') {
      // eslint-disable-next-line unicorn/prefer-await, unicorn/prefer-then-catch -- a sync callback stays sync; `.catch()` would rerun afterBatch()
      return (maybePromise as Promise<any>).then(
        () => afterBatch(),
        (error) => {
          // Rejections need the same cleanup as fulfillment — otherwise
          // `batchOperationInProgress` stays `true`, deferred post-batch
          // callbacks (e.g. reactive requeries) are never flushed and
          // reactivity silently freezes for the rest of the session.
          afterBatch()
          throw error
        },
      )
    }
    afterBatch()
  }

  /**
   * Runs a callback after the current batch of this collection has ended, or immediately if no
   * batch is running. A callback queued more than once during one batch runs once.
   * @param callback - The callback to run.
   * @returns Nothing (`undefined`).
   * @throws {Error} If the collection is disposed.
   */
  public onPostBatch(callback: () => void) {
    if (this.isDisposed) throw new Error('Collection is disposed')
    if (this.batchOperationInProgress) {
      this.postBatchCallbacks.add(callback)
      return
    }
    return callback()
  }

  /**
   * Inserts a single item into the collection. Generates a unique ID if not provided.
   * @param item - The item to insert.
   * @returns A promise that resolves to the ID of the inserted item.
   * @throws {Error} If the collection is disposed or the item has an invalid ID.
   */
  public async insert(item: Omit<T, 'id'> & Partial<Pick<T, 'id'>>) {
    if (this.isDisposed) throw new Error('Collection is disposed')
    if (!item) throw new Error('Invalid item')

    const primaryKeyGenerator = this.options.primaryKeyGenerator ?? randomId
    const itemWithId = {
      id: primaryKeyGenerator(item) as I,
      ...item,
    } as T
    this.emit('validate', itemWithId)
    if (this.listenerCount('validate.insert') > 0) {
      this.emit('validate.insert', deepClone(itemWithId))
    }

    const newItem = await this.withPushState(() => this.backend.insert(itemWithId))

    this.emit('added', newItem)
    this.emit('insert', newItem)
    this.executeInDebugMode(callstack => this.emit('_debug.insert', callstack, newItem))
    return newItem.id
  }

  /**
   * Inserts multiple items into the collection. Generates unique IDs for items if not provided.
   * @param items - The items to insert.
   * @returns A promise that resolves to the IDs of the inserted items, in the order of `items`.
   * @throws {Error} If the collection is disposed or the items are invalid.
   */
  public async insertMany(items: Array<Omit<T, 'id'> & Partial<Pick<T, 'id'>>>) {
    if (this.isDisposed) throw new Error('Collection is disposed')
    if (!items) throw new Error('Invalid items')
    if (items.length === 0) return []

    let ids: I[] = []
    await this.batch(async () => {
      ids = await Promise.all(items.map(item => this.insert(item)))
    })
    return ids
  }

  /**
   * Updates a single item in the collection that matches the given selector.
   * @param selector - The criteria to select the item to update.
   * @param modifier - The modifications to apply to the item.
   * @param [options] - Optional settings for the update operation.
   * @param [options.upsert] - If `true`, creates a new item if no item matches the selector.
   * @returns A promise that resolves to the number of items updated (0 or 1); an upsert that
   * inserted an item resolves to 1.
   * @throws {Error} If the collection is disposed or invalid arguments are provided.
   */
  public async updateOne(
    selector: Selector<T>,
    modifier: Modifier<T>,
    options?: { upsert?: boolean },
  ) {
    if (this.isDisposed) throw new Error('Collection is disposed')
    if (!selector) throw new Error('Invalid selector')
    if (!modifier) throw new Error('Invalid modifier')

    const { $setOnInsert, ...restModifier } = modifier

    // Reading the item back before writing it is worth a round trip to the data layer only when
    // something is waiting to inspect it: a validator gets to refuse the write, and it can only do
    // that beforehand. Otherwise the backend's own answer says everything there is to know — what
    // it returns is what changed, and an empty answer is what turns an upsert into an insert.
    if (this.isValidating('validate.update')) {
      const item = await this.getItem<true>(selector, { async: true })
      if (item != null) this.validateUpdate(item, restModifier)
    }

    const { items: changes, previousItems } = splitWriteResult(
      await this.withPushState(() => this.backend.updateOne(selector, modifier)),
    )
    if (changes.length === 0) {
      if (!options?.upsert) return 0 // no item found, and upsert is not enabled
      const newItem: Omit<T, 'id'> & Partial<Pick<T, 'id'>> = modify({} as T, {
        ...restModifier,
        $set: {
          ...$setOnInsert,
          ...restModifier.$set,
        },
      })
      await this.insert(newItem)
      return 1
    }

    for (const [index, item] of changes.entries()) this.emit('changed', item, restModifier, previousItems[index])
    this.emit('updateOne', selector, modifier)
    this.executeInDebugMode(callstack => this.emit('_debug.updateOne', callstack, selector, modifier))
    return changes.length
  }

  /**
   * Updates multiple items in the collection that match the given selector.
   * @param selector - The criteria to select the items to update.
   * @param modifier - The modifications to apply to the items.
   * @param [options] - Optional settings for the update operation.
   * @param [options.upsert] - If `true`, creates new items if no items match the selector.
   * @returns A promise that resolves to the number of items updated; an upsert that inserted an
   * item resolves to 1.
   * @throws {Error} If the collection is disposed or invalid arguments are provided.
   */
  public async updateMany(
    selector: Selector<T>,
    modifier: Modifier<T>,
    options?: { upsert?: boolean },
  ) {
    if (this.isDisposed) throw new Error('Collection is disposed')
    if (!selector) throw new Error('Invalid selector')
    if (!modifier) throw new Error('Invalid modifier')
    const { $setOnInsert, ...restModifier } = modifier

    // See `updateOne`: the items are only fetched up front for the sake of a validator.
    if (this.isValidating('validate.update')) {
      const items = await this.getItems<true>(selector, { async: true })
      for (const item of items) this.validateUpdate(item, restModifier)
    }

    const { items: changes, previousItems } = splitWriteResult(
      await this.withPushState(() => this.backend.updateMany(selector, modifier)),
    )
    if (changes.length === 0) {
      if (!options?.upsert) return 0 // no items found, and upsert is not enabled
      const newItem: Omit<T, 'id'> & Partial<Pick<T, 'id'>> = modify({} as T, {
        ...restModifier,
        $set: {
          ...$setOnInsert,
          ...restModifier.$set,
        },
      })
      await this.insert(newItem)
      return 1
    }

    for (const [index, item] of changes.entries()) {
      this.emit('changed', item, restModifier, previousItems[index])
    }
    this.emit('updateMany', selector, modifier)
    this.executeInDebugMode(callstack => this.emit('_debug.updateMany', callstack, selector, modifier))
    return changes.length
  }

  /**
   * Replaces a single item in the collection that matches the given selector.
   * @param selector - The criteria to select the item to replace.
   * @param replacement - The item to replace the selected item with.
   * @param [options] - Optional settings for the replace operation.
   * @param [options.upsert] - If `true`, creates a new item if no item matches the selector.
   * @returns A promise that resolves to the number of items replaced (0 or 1); an upsert that
   * inserted an item resolves to 1.
   * @throws {Error} If the collection is disposed or invalid arguments are provided.
   */
  public async replaceOne(
    selector: Selector<T>,
    replacement: Omit<T, 'id'> & Partial<Pick<T, 'id'>>,
    options?: { upsert?: boolean },
  ) {
    if (this.isDisposed) throw new Error('Collection is disposed')
    if (!selector) throw new Error('Invalid selector')

    // See `updateOne`: the item is only fetched up front for the sake of a validator.
    if (this.isValidating('validate.replace')) {
      const item = await this.getItem<true>(selector, { async: true })
      if (item != null) {
        const next = { id: item.id, ...replacement } as T
        this.emit('validate', next)
        if (this.listenerCount('validate.replace') > 0) {
          this.emit('validate.replace', deepClone(next), deepClone(item))
        }
      }
    }

    const { items: changes, previousItems } = splitWriteResult(
      await this.withPushState(() => this.backend.replaceOne(selector, replacement)),
    )
    if (changes.length === 0) {
      if (!options?.upsert) return 0 // no item found, and upsert is not enabled
      await this.insert(replacement)
      return 1
    }

    for (const [index, item] of changes.entries()) this.emit('changed', item, replacement as Modifier<T>, previousItems[index])
    this.emit('replaceOne', selector, replacement)
    this.executeInDebugMode(callstack => this.emit('_debug.replaceOne', callstack, selector, replacement))
    return changes.length
  }

  /**
   * Removes a single item from the collection that matches the given selector.
   * @param selector - The criteria to select the item to remove.
   * @returns A promise that resolves to the number of items removed (0 or 1).
   * @throws {Error} If the collection is disposed or invalid arguments are provided.
   */
  public async removeOne(selector: Selector<T>) {
    if (this.isDisposed) throw new Error('Collection is disposed')
    if (!selector) throw new Error('Invalid selector')

    // See `updateOne`: the item is only fetched up front for the sake of a validator.
    if (this.listenerCount('validate.remove') > 0) {
      const item = await this.getItem<true>(selector, { async: true })
      if (item != null) this.emit('validate.remove', deepClone(item))
    }

    const removedItems = await this.withPushState(() => this.backend.removeOne(selector))

    if (removedItems.length > 0) this.emit('removed', removedItems[0])
    this.emit('removeOne', selector)
    this.executeInDebugMode(callstack => this.emit('_debug.removeOne', callstack, selector))
    return removedItems.length
  }

  /**
   * Removes multiple items from the collection that match the given selector.
   * @param selector - The criteria to select the items to remove.
   * @returns A promise that resolves to the number of items removed.
   * @throws {Error} If the collection is disposed or invalid arguments are provided.
   */
  public async removeMany(selector: Selector<T>) {
    if (this.isDisposed) throw new Error('Collection is disposed')
    if (!selector) throw new Error('Invalid selector')

    // See `updateOne`: the items are only fetched up front for the sake of a validator.
    if (this.listenerCount('validate.remove') > 0) {
      const items = await this.getItems<true>(selector, { async: true })
      for (const item of items) this.emit('validate.remove', deepClone(item))
    }

    const removedItems = await this.withPushState(() => this.backend.removeMany(selector))

    for (const item of removedItems) {
      this.emit('removed', item)
    }

    this.emit('removeMany', selector)
    this.executeInDebugMode(callstack => this.emit('_debug.removeMany', callstack, selector))
    return removedItems.length
  }
}
