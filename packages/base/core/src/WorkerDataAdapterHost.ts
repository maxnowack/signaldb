import type { BaseItem } from './Collection'
import type { DetailedWriteResult, QueryOptions } from './DataAdapter'
import type Modifier from './types/Modifier'
import type StorageAdapter from './types/StorageAdapter'
import type Selector from './types/Selector'
import deepClone from './utils/deepClone'
import { createMatcher } from './utils/match'
import modify from './utils/modify'
import queryId from './utils/queryId'
import executeStorageQuery from './utils/executeStorageQuery'
import compact from './utils/compact'
import incrementalQueryUpdate from './utils/incrementalQueryUpdate'
import type { QueryChangeset } from './utils/incrementalQueryUpdate'
import { diffQueryResults, isEmptyQueryDelta } from './utils/queryDelta'
import type { QueryDelta } from './utils/queryDelta'

/**
 * The worker side of the channel to the `WorkerDataAdapter`, usually the worker's global scope
 * (`self`).
 */
export interface WorkerDataAdapterHostEndpoint {
  /**
  Subscribes to messages from the `WorkerDataAdapter`.
   */
  addEventListener: (type: 'message', listener: (event: MessageEvent) => any) => void,
  /**
   * Unsubscribes from messages from the `WorkerDataAdapter`. Only needed for an endpoint that is
   * disconnected again (see `WorkerDataAdapterHost#connect`).
   */
  removeEventListener?: (type: 'message', listener: (event: MessageEvent) => any) => void,
  /**
  Sends a message to the `WorkerDataAdapter`.
   */
  postMessage: (message: any) => void,
}

const connectionScopedMethods = new Set([
  'registerCollection',
  'unregisterCollection',
  'registerQuery',
  'unregisterQuery',
])

interface WorkerDataAdapterHostOptions {
  /**
   * Identifies this host's messages; must match the `id` of the `WorkerDataAdapter`
   * (default: `'default-worker-data-adapter'`).
   */
  id?: string,
  /**
  Returns the storage adapter that holds a collection's items, by collection name.
   */
  storage: (name: string) => StorageAdapter<any, any>,
  /**
   * Called with errors that cannot be answered to the `WorkerDataAdapter` as a failed request:
   * a failing message handler, or a live query that failed to re-read after a write (which the
   * client additionally receives as the query's `'error'` state). Defaults to `console.error`.
   */
  onError?: (error: Error) => void,
  /**
  Receives a log line for every message handled.
   */
  log?: (message: string, ...args: any[]) => void,
}

type CollectionMethods<T extends BaseItem<I>, I = any> = {
  registerCollection: (
    connection: WorkerDataAdapterHostEndpoint,
    collectionName: string,
    indices: string[],
  ) => Promise<void>,
  unregisterCollection: (
    connection: WorkerDataAdapterHostEndpoint,
    collectionName: string,
  ) => Promise<void>,
  registerQuery: <O extends QueryOptions<T>>(
    connection: WorkerDataAdapterHostEndpoint,
    collectionName: string,
    selector: Selector<T>,
    options?: O,
  ) => Promise<void>,
  unregisterQuery: <O extends QueryOptions<T>>(
    connection: WorkerDataAdapterHostEndpoint,
    collectionName: string,
    selector: Selector<T>,
    options?: O,
  ) => Promise<void>,
  executeQuery: <O extends QueryOptions<T>>(
    collectionName: string,
    selector: Selector<T>,
    options?: O,
  ) => Promise<T[]>,
  insert: (
    collectionName: string,
    items: [T][],
  ) => Promise<(T | Error)[]>,
  updateOne: (
    collectionName: string,
    args: [Selector<T>, Modifier<T>][],
  ) => Promise<(DetailedWriteResult<T> | Error)[]>,
  updateMany: (
    collectionName: string,
    args: [Selector<T>, Modifier<T>][],
  ) => Promise<(DetailedWriteResult<T> | Error)[]>,
  replaceOne: (
    collectionName: string,
    args: [Selector<T>, Omit<T, 'id'> & Partial<Pick<T, 'id'>>][],
  ) => Promise<(DetailedWriteResult<T> | Error)[]>,
  removeOne: (
    collectionName: string,
    selectors: [Selector<T>][],
  ) => Promise<(T[] | Error)[]>,
  removeMany: (
    collectionName: string,
    selectors: [Selector<T>][],
  ) => Promise<(T[] | Error)[]>,
  isReady: (
    collectionName: string,
  ) => Promise<void>,
}

/**
 * Turns the item states a write produced into the upsert/delete split a query update needs.
 *
 * The two lists are not symmetric: an item that is still there after the write is described by
 * its new state, while an item that is gone — removed, or given a new id — is described by the id
 * it used to have and nothing else. Mixing the states from before and after a write into one list
 * loses exactly that distinction.
 * @template T - The type of the items.
 * @param previousItems - The items as they were before the write.
 * @param modifiedItems - The items as they are after it.
 * @returns The changeset describing the write.
 */
function toChangeset<T extends BaseItem>(
  previousItems: T[],
  modifiedItems: T[],
): QueryChangeset<T> {
  const modifiedIds = new Set(modifiedItems.map(item => item.id))
  return {
    upserts: modifiedItems,
    deletes: previousItems
      .map(item => item.id)
      .filter(id => !modifiedIds.has(id)),
  }
}

/**
 * The worker side of the `WorkerDataAdapter`. It runs inside the worker, executes the operations
 * the adapter forwards against the storage adapters, maintains the registered queries, and
 * sends their results back — the first one in full, every later one as a delta.
 * Unregistering a collection waits for its storage setup to settle before releasing its state.
 * @template T - The type of the items.
 * @template I - The type of the items' `id`.
 */
export default class WorkerDataAdapterHost<
  T extends BaseItem<I>,
  I = any,
> {
  private id: string
  private log: (message: string, ...args: any[]) => void = () => {}
  private storageAdapters: Map<string, StorageAdapter<any, any>> = new Map()
  private storageAdapterReady: Map<string, Promise<void>> = new Map()
  private collectionIndices: Map<string, string[]> = new Map()
  private queries: Map<string, Map<string, {
    selector: Selector<any>,
    options?: QueryOptions<any>,
    // The result this host last sent out, and the reference every delta it sends afterwards is
    // relative to. `null` until the query has been answered once, because the first answer has
    // nothing to be relative to and goes out in full.
    items: BaseItem[] | null,
    // Lazily built from `items`, dropped along with them. Whether a write affects a query is a
    // question about ids, and answering it by scanning the result would cost the size of every
    // active query's result on every write — the very thing sending deltas is here to avoid.
    itemIds?: Set<any>,
    // Set when a re-read failed: `items` is still what the adapters hold, so a delta against it
    // stays coherent, but it no longer describes the store and must not be updated incrementally.
    stale?: boolean,
    // The connections that registered this query. Its updates go to them only, and it is dropped
    // once the last of them unregisters it.
    holders: Set<WorkerDataAdapterHostEndpoint>,
  }>> = new Map()

  private connections: Map<
    WorkerDataAdapterHostEndpoint,
    (event: MessageEvent) => Promise<void>
  > = new Map()

  private collectionConnections: Map<string, Set<WorkerDataAdapterHostEndpoint>> = new Map()

  private onError: (error: Error) => void = (error) => {
    // eslint-disable-next-line no-console
    console.error(error)
  }

  protected registerCollection: CollectionMethods<T, I>['registerCollection'] = async (
    connection,
    collectionName,
    indices,
  ) => {
    if (!this.connections.has(connection)) return
    const connections = this.collectionConnections.get(collectionName)
    if (connections) {
      // Another connection registered it first; its storage is shared, not set up a second time.
      connections.add(connection)
      await this.storageAdapterReady.get(collectionName)
      return
    }
    this.collectionConnections.set(collectionName, new Set([connection]))
    this.collectionIndices.set(collectionName, indices)
    this.queries.set(collectionName, new Map())
    this.ensureStorageAdapter(collectionName)
    const storageAdapter = this.storageAdapters.get(collectionName)
    if (!storageAdapter) throw new Error(`No storage adapter for collection ${collectionName}`)

    const setupPromise = (async () => {
      await storageAdapter.setup()
      await Promise.all(indices.map(index => storageAdapter.createIndex(index)))
    })()

    this.storageAdapterReady.set(collectionName, setupPromise)
    await setupPromise
  }

  protected unregisterCollection: CollectionMethods<T, I>['unregisterCollection'] = async (
    connection,
    collectionName,
  ) => {
    const connections = this.collectionConnections.get(collectionName)
    if (connections) {
      connections.delete(connection)
      this.releaseQueries(collectionName, connection)
      if (connections.size > 0) return
      this.collectionConnections.delete(collectionName)
    }
    try {
      await this.storageAdapterReady.get(collectionName)
    } catch {
      // Registration already reports setup failures; disposal must still release the collection.
    }
    // Registered again while the setup was settling: the new registration owns the state now.
    if (this.collectionConnections.has(collectionName)) return
    this.storageAdapters.delete(collectionName)
    this.storageAdapterReady.delete(collectionName)
    this.collectionIndices.delete(collectionName)
    this.queries.delete(collectionName)
  }

  protected registerQuery: CollectionMethods<T, I>['registerQuery'] = async (
    connection,
    collectionName,
    selector,
    options,
  ) => {
    const query = this.ensureQuery(collectionName, selector, options)
    if (this.connections.has(connection)) query.holders.add(connection)
    const queryItems = await this.executeQuery(collectionName, selector, options)
    // Always the full result, even for a query that is already registered: whoever is registering
    // holds nothing for it yet, and a delta would be relative to a result only the host has seen.
    // It goes to every holder, so all of them stay relative to the same result.
    this.setQueryItems(query, queryItems)
    this.emitQueryUpdate(
      collectionName,
      selector,
      options,
      'complete',
      null,
      queryItems,
    )
  }

  protected unregisterQuery: CollectionMethods<T, I>['unregisterQuery'] = async (
    connection,
    collectionName,
    selector,
    options,
  ) => {
    const collectionQueries = this.queries.get(collectionName)
    if (!collectionQueries) throw new Error(`Collection ${collectionName} not initialized!`)
    const id = queryId(selector, options)
    const query = collectionQueries.get(id)
    if (!query) return
    query.holders.delete(connection)
    if (query.holders.size === 0) collectionQueries.delete(id)
  }

  protected insert: CollectionMethods<T, I>['insert'] = async (collectionName, input) => {
    const storageAdapter = this.storageAdapters.get(collectionName)
    if (!storageAdapter) throw new Error(`No storage adapter for collection ${collectionName}`)
    const existingItems = await this.executeQuery(
      collectionName,
      { id: { $in: input.map(i => i[0].id) } } as Selector<any>,
    )
    // An id is taken by an item already stored *or* by an earlier insert of the same batch. Without
    // the second half two inserts of one id that landed in one batch both passed the check, and the
    // storage refused the batch as a whole — failing every insert in it, the first of the two
    // included, so nobody won the id.
    const takenIds = new Set(existingItems.map(existing => existing.id))
    const result = input.map(([item]) => {
      if (item.id == null) return new Error('Item must have an id')
      if (takenIds.has(item.id)) return new Error(`Item with id ${item.id as string} already exists`)
      takenIds.add(item.id)
      return item
    })

    const newItems = result.filter(item => !(item instanceof Error)) as T[]
    await storageAdapter.insert(newItems)
    await this.checkQueryUpdates(collectionName, { upserts: newItems, deletes: [] })

    return result
  }

  protected updateOne: CollectionMethods<T, I>['updateOne'] = async (collectionName, parameters) => {
    const storageAdapter = this.storageAdapters.get(collectionName)
    if (!storageAdapter) throw new Error(`No storage adapter for collection ${collectionName}`)
    const result = await Promise.all(parameters.map(async (
      [selector, modifier],
    ): Promise<DetailedWriteResult<T> | Error> => {
      const item = await this.executeQuery(
        collectionName,
        selector,
        { limit: 1 },
      // eslint-disable-next-line unicorn/prefer-await -- keeps the microtask interleaving of concurrent writes
      ).then(items => items[0] ?? null)

      const { $setOnInsert, ...restModifier } = modifier
      if (item == null) return { items: [], previousItems: [] }

      const modifiedItem = modify(deepClone(item), restModifier)
      if (item.id !== modifiedItem.id) {
        const existingItems = await this.executeQuery(
          collectionName,
          { id: modifiedItem.id } as Selector<T>,
          { limit: 1 },
        )
        if (existingItems.length > 0) {
          return new Error(`Item with id ${modifiedItem.id as string} already exists`)
        }
      }
      return { items: [modifiedItem], previousItems: [item] }
    }))

    const written = result
      .filter((entry): entry is DetailedWriteResult<T> => !(entry instanceof Error))
    const modifiedItems = compact(written.flatMap(entry => entry.items))
    if (modifiedItems.length > 0) {
      await storageAdapter.replace(modifiedItems)
      const previousItems = compact(written.flatMap(entry => entry.previousItems))
      await this.checkQueryUpdates(collectionName, toChangeset(previousItems, modifiedItems))
    }
    return result
  }

  protected updateMany: CollectionMethods<T, I>['updateMany'] = async (collectionName, parameters) => {
    const storageAdapter = this.storageAdapters.get(collectionName)
    if (!storageAdapter) throw new Error(`No storage adapter for collection ${collectionName}`)

    const result = await Promise.all(parameters.map(async (
      [selector, modifier],
    ): Promise<DetailedWriteResult<T> | Error> => {
      const items = await this.executeQuery(
        collectionName,
        selector,
      )
      if (items.length === 0) return { items: [], previousItems: [] } // no items found

      const { $setOnInsert, ...restModifier } = modifier

      try {
        const changedItems = await Promise.all(items.map(async (item) => {
          const modifiedItem = modify(deepClone(item), restModifier)
          if (item.id !== modifiedItem.id) {
            const existingItems = await this.executeQuery(
              collectionName,
              { id: modifiedItem.id } as Selector<T>,
              { limit: 1 },
            )
            if (existingItems.length > 0) {
              throw new Error(`Item with id ${modifiedItem.id as string} already exists`)
            }
          }

          return modifiedItem
        }))
        return { items: changedItems, previousItems: items }
      } catch (error) {
        return error as Error
      }
    }))

    const written = result
      .filter((entry): entry is DetailedWriteResult<T> => !(entry instanceof Error))
    const modifiedItems = compact(written.flatMap(entry => entry.items))
    if (modifiedItems.length > 0) {
      await storageAdapter.replace(modifiedItems)
      const previousItems = compact(written.flatMap(entry => entry.previousItems))
      await this.checkQueryUpdates(collectionName, toChangeset(previousItems, modifiedItems))
    }
    return result
  }

  protected replaceOne: CollectionMethods<T, I>['replaceOne'] = async (collectionName, parameters) => {
    const storageAdapter = this.storageAdapters.get(collectionName)
    if (!storageAdapter) throw new Error(`No storage adapter for collection ${collectionName}`)

    const result = await Promise.all(parameters.map(async ([
      selector,
      replacement,
    ]): Promise<DetailedWriteResult<T> | Error> => {
      const item = await this.executeQuery(
        collectionName,
        selector,
        { limit: 1 },
      // eslint-disable-next-line unicorn/prefer-await -- keeps the microtask interleaving of concurrent writes
      ).then(items => items[0] ?? null)
      if (item == null) return { items: [], previousItems: [] } // no item found

      const modifiedItem = {
        ...replacement,
        id: replacement.id ?? item.id,
      } as T

      if (item.id !== modifiedItem.id) {
        const existingItems = await this.executeQuery(
          collectionName,
          { id: modifiedItem.id } as Selector<T>,
          { limit: 1 },
        )
        if (existingItems.length > 0) {
          return new Error(`Item with id ${modifiedItem.id as string} already exists`)
        }
      }
      return { items: [modifiedItem], previousItems: [item] }
    }))

    const written = result
      .filter((entry): entry is DetailedWriteResult<T> => !(entry instanceof Error))
    const modifiedItems = compact(written.flatMap(entry => entry.items))
    if (modifiedItems.length > 0) {
      await storageAdapter.replace(modifiedItems)
      const previousItems = compact(written.flatMap(entry => entry.previousItems))
      await this.checkQueryUpdates(collectionName, toChangeset(previousItems, modifiedItems))
    }
    return result
  }

  protected removeOne: CollectionMethods<T, I>['removeOne'] = async (collectionName, selectors) => {
    const storageAdapter = this.storageAdapters.get(collectionName)
    if (!storageAdapter) throw new Error(`No storage adapter for collection ${collectionName}`)
    const result = await Promise.all(selectors.map(async ([selector]) => {
      const item = await this.executeQuery(
        collectionName,
        selector,
        { limit: 1 },
      // eslint-disable-next-line unicorn/prefer-await -- keeps the microtask interleaving of concurrent writes
      ).then(items => items[0] ?? null)
      return item == null ? [] : [item] // no item found, nothing to remove
    }))

    const items = result.flat()
    if (items.length > 0) {
      await storageAdapter.remove(items)
      await this.checkQueryUpdates(collectionName, {
        upserts: [],
        deletes: items.map(item => item.id),
      })
    }
    return result
  }

  protected removeMany: CollectionMethods<T, I>['removeMany'] = async (collectionName, selectors) => {
    const storageAdapter = this.storageAdapters.get(collectionName)
    if (!storageAdapter) throw new Error(`No storage adapter for collection ${collectionName}`)
    const result = await Promise.all(selectors.map(async ([selector]) => this.executeQuery(
      collectionName,
      selector,
    )))

    const items = result.flat()
    if (items.length > 0) {
      await storageAdapter.remove(items)
      await this.checkQueryUpdates(collectionName, {
        upserts: [],
        deletes: items.map(item => item.id),
      })
    }
    return result
  }

  protected isReady: CollectionMethods<T, I>['isReady'] = async (collectionName) => {
    return this.storageAdapterReady.get(collectionName)
  }

  /**
   * Creates a `WorkerDataAdapterHost`, starts handling messages, and reports itself ready to the
   * `WorkerDataAdapter`.
   * @param workerContext - The endpoint to communicate with the main thread, or `null` to start
   * without one and add every endpoint through `connect`.
   * @param options - Configuration of the host.
   * @param options.id - Must match the adapter's `id` (default: `'default-worker-data-adapter'`).
   * @param options.storage - Returns the storage adapter for a collection name.
   * @param options.onError - Called with errors that cannot be answered as a failed request;
   * defaults to `console.error`.
   * @param options.log - Receives a log line for every message handled.
   */
  constructor(
    private workerContext: WorkerDataAdapterHostEndpoint | null,
    private options: WorkerDataAdapterHostOptions,
  ) {
    this.id = this.options.id || 'default-worker-data-adapter'
    if (this.options.onError) {
      this.onError = this.options.onError
    }
    if (this.options.log) this.log = this.options.log

    if (this.workerContext) this.connect(this.workerContext)
  }

  private async disconnect(endpoint: WorkerDataAdapterHostEndpoint) {
    const listener = this.connections.get(endpoint)
    if (!listener) return
    this.connections.delete(endpoint)
    endpoint.removeEventListener?.('message', listener)
    const collectionNames = [...this.collectionConnections]
      .filter(([, connections]) => connections.has(endpoint))
      .map(([collectionName]) => collectionName)
    await Promise.all(collectionNames.map(collectionName =>
      this.unregisterCollection(endpoint, collectionName)))
  }

  private releaseQueries(collectionName: string, connection: WorkerDataAdapterHostEndpoint) {
    const collectionQueries = this.queries.get(collectionName)
    if (!collectionQueries) return
    for (const [id, query] of collectionQueries) {
      query.holders.delete(connection)
      if (query.holders.size === 0) collectionQueries.delete(id)
    }
  }

  private send(
    endpoint: WorkerDataAdapterHostEndpoint,
    id: string,
    data: any,
    error: Error | null = null,
    type: 'response' | 'queryUpdate' | 'ready' = 'response',
  ) {
    endpoint.postMessage({ id, workerId: this.id, type, data, error })
  }

  private async handleMessage(
    workerId: string,
    id: string,
    method: keyof CollectionMethods<T, I>,
    args: any[],
    connection = this.workerContext,
  ) {
    if (!connection || workerId !== this.id) return
    const respond = (data: any, error: Error | null = null) => {
      this.send(connection, id, data, error)
    }

    const fn = this[method] as any
    if (typeof fn !== 'function') {
      respond(null, new Error(`Method ${method} not found`))
      return
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    this.log(method, ...args)

    try {
      // Inside the try, not before it. `isReady` hands back the setup promise
      // `registerCollection` stored for this collection, and a storage adapter
      // whose `setup()` or `createIndex()` failed leaves a *rejected* promise
      // there. Awaited outside, that rejection escaped past the only place that
      // answers, was swallowed by the message listener's own catch into
      // `onError`, and the caller was never told anything at all — so every
      // later message for that collection went unanswered, `getQueryState`
      // stayed `'active'` on the client, and every screen gated on
      // `Cursor#isLoading()` waited for the rest of the session. A failed setup
      // is a query error, which the client already knows how to surface; it is
      // never a reason to stop responding.
      try {
        await this.isReady(args[0] as string)
      } catch (error) {
        if (method !== 'unregisterCollection') throw error
      }
      const result = connectionScopedMethods.has(method)
        ? await fn.call(this, connection, ...args)
        : await fn.apply(this, args)
      respond(result)
    } catch (error) {
      respond(null, error as Error)
    }
  }

  /**
   * Reads one query's result from the storage adapter.
   *
   * Shares `executeStorageQuery` with `AsyncDataAdapter` and
   * `AutoFetchDataAdapter`. It used to be the same eight lines in all three,
   * which is how a storage-adapter capability ends up honoured by one of them
   * and silently missing from the others — and how the primary-key fast path
   * came to be maintained three times over.
   * @template T - The type of the items.
   * @template I - The type of the item ids.
   * @param collectionName - The collection to read from.
   * @param selector - The query's selector.
   * @param options - The query's sort, window and projection.
   * @returns The query result.
   */
  private async executeQuery(
    collectionName: string,
    selector: Selector<T>,
    options?: QueryOptions<T>,
  ): Promise<T[]> {
    const storageAdapter = this.storageAdapters.get(collectionName)
    if (!storageAdapter) throw new Error(`No storage adapter for collection ${collectionName}`)
    return executeStorageQuery<T, I>(
      storageAdapter,
      this.collectionIndices.get(collectionName) ?? [],
      selector,
      options,
    )
  }

  private ensureQuery(
    collectionName: string,
    selector: Selector<any>,
    options?: QueryOptions<any>,
  ) {
    if (!this.queries.get(collectionName)) {
      throw new Error(`Collection ${collectionName} not initialized!`)
    }
    const id = queryId(selector, options)
    let query = this.queries.get(collectionName)?.get(id)
    if (!query) {
      query = { selector, options, items: null, holders: new Set() }
      this.queries.get(collectionName)?.set(id, query)
    }
    return query
  }

  private setQueryItems(
    query: { items: BaseItem[] | null, itemIds?: Set<any>, stale?: boolean },
    items: BaseItem[] | null,
  ) {
    query.items = items
    query.itemIds = undefined
    query.stale = false
  }

  private queryItemIds(query: { items: BaseItem[] | null, itemIds?: Set<any> }): Set<any> {
    if (!query.itemIds) query.itemIds = new Set((query.items ?? []).map(item => item.id))
    return query.itemIds
  }

  private emitQueryUpdate(
    collectionName: string,
    selector: Selector<any>,
    options: QueryOptions<any> | undefined,
    state: 'active' | 'complete' | 'error',
    error: Error | null,
    items?: BaseItem[],
    delta?: QueryDelta<any>,
  ) {
    const id = queryId(selector, options)
    const collectionQueries = this.queries.get(collectionName)
    if (!collectionQueries) throw new Error(`Collection ${collectionName} not initialized!`)
    const holders = collectionQueries.get(id)?.holders
    if (!holders) return

    // `qid` is what the adapter routes on. It is derived from the same selector/options pair the
    // adapter registered the query with, so sending it saves every recipient from re-deriving it.
    //
    // `items` and `delta` are alternatives: the first answer to a query carries the whole result
    // because the recipient holds nothing yet, every answer after it carries only what changed.
    // Everything in this message is structurally cloned on its way out of the worker, which is why
    // it matters that editing one field of one row no longer costs a copy of the entire result.
    for (const holder of holders) {
      this.send(
        holder,
        id,
        { collectionName, qid: id, selector, options, state, error, items, delta },
        // The adapter reads a query's error from the message, not from `data`.
        error,
        'queryUpdate',
      )
    }
  }

  private ensureStorageAdapter(name: string) {
    if (this.storageAdapters.has(name)) return // already created
    const adapter = this.options.storage(name)
    if (!adapter) return // no adapter returned
    this.storageAdapters.set(name, adapter)
  }

  private async checkQueryUpdates(
    collectionName: string,
    changes: QueryChangeset<T>,
  ) {
    const queries = this.queries.get(collectionName)
    if (!queries) throw new Error(`Collection ${collectionName} not initialized!`)
    if (changes.upserts.length === 0 && changes.deletes.length === 0) return

    // A query is affected when the write produces something it should hold, or takes away
    // something it already holds. The second half is what the write itself cannot tell us: an
    // item that no longer matches, or that was removed outright, is invisible to the matcher.
    const affectedQueries = [...queries.values()].filter((query) => {
      const ids = this.queryItemIds(query)
      if (changes.deletes.some(id => ids.has(id))) return true
      const isMatching = createMatcher(query.selector)
      return changes.upserts.some(item => ids.has(item.id) || isMatching(item))
    })
    if (affectedQueries.length === 0) return // no active queries affected

    await Promise.all(affectedQueries.map(async (query) => {
      const { selector, options } = query
      const previous = query.items
      const incremental = previous == null || query.stale
        ? null
        : incrementalQueryUpdate(previous, selector, options, changes)

      if (incremental != null) {
        // Answered from the previous result, without touching the store — so there is no window in
        // which the query is stale, and nothing to announce with an `'active'` state either.
        const delta = diffQueryResults(previous as T[], incremental)
        if (isEmptyQueryDelta(delta)) return
        this.setQueryItems(query, incremental)
        this.emitQueryUpdate(
          collectionName,
          selector,
          options,
          'complete',
          null,
          undefined,
          delta,
        )
        return
      }

      this.emitQueryUpdate(collectionName, selector, options, 'active', null)
      let queryItems: T[]
      try {
        queryItems = await this.executeQuery(collectionName, selector, options)
      } catch (error) {
        // The `'active'` above has to be answered, and a failed re-read is an answer. Left to
        // reject, it went back as the *write's* error — a write that had in fact succeeded — while
        // the query stayed `'active'` on every adapter holding it, so `Cursor#isLoading()` reported
        // a result still pending for the rest of the session and every screen gated on it showed
        // its loading state until the app was restarted. The previous result is kept: it is the
        // last one the store vouched for, and the next write that touches the query tries again.
        query.stale = true
        this.onError(error as Error)
        this.emitQueryUpdate(collectionName, selector, options, 'error', error as Error)
        return
      }
      if (previous == null) {
        this.setQueryItems(query, queryItems)
        this.emitQueryUpdate(collectionName, selector, options, 'complete', null, queryItems)
        return
      }
      const delta = diffQueryResults(previous as T[], queryItems)
      this.setQueryItems(query, queryItems)
      this.emitQueryUpdate(
        collectionName,
        selector,
        options,
        'complete',
        null,
        undefined,
        delta,
      )
    }))
  }

  /**
   * Serves one more `WorkerDataAdapter` from this host, for instance a second tab connected to a
   * `SharedWorker` or a second window of an Electron app. Every connection works on the same
   * storage: a write through one of them reaches the live queries of all others. The adapter on
   * the other end is told the host is ready as soon as it is connected.
   * @param endpoint - The endpoint of the additional `WorkerDataAdapter`.
   * @returns A function that disconnects the endpoint again. It releases the collections and
   * queries that connection registered and resolves once that is done.
   */
  public connect(endpoint: WorkerDataAdapterHostEndpoint): () => Promise<void> {
    if (!this.connections.has(endpoint)) {
      const listener = async (event: MessageEvent) => {
        try {
          const { workerId, id, method, args } = event.data as {
            id: string,
            workerId: string,
            method: keyof CollectionMethods<T, I>,
            args: any[],
          }
          await this.handleMessage(workerId, id, method, args, endpoint)
        } catch (error) {
          this.onError(error as Error)
        }
      }
      this.connections.set(endpoint, listener)
      endpoint.addEventListener('message', listener)
      this.send(endpoint, 'ready', null, null, 'ready')
    }
    return () => this.disconnect(endpoint)
  }
}
