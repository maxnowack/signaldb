import type { BaseItem } from './Collection'
import type Collection from './Collection'
import type DataAdapter from './DataAdapter'
import type { CollectionBackend, QueryOptions, StateChangeCallback, WriteResult } from './DataAdapter'
import type Modifier from './types/Modifier'
import type Selector from './types/Selector'
import queryId from './utils/queryId'
import randomId from './utils/randomId'
import batchOnNextTick from './utils/batchOnNextTick'
import { mergeChangesetIntoResult } from './utils/incrementalQueryUpdate'
import {
  applyQueryDelta,
  callWithDelta,
  canApplyQueryDelta,
  diffQueryResults,
  isEmptyQueryDelta,
} from './utils/queryDelta'
import type { QueryDelta } from './utils/queryDelta'
import { createMatcher } from './utils/match'
import modify from './utils/modify'
import deepClone from './utils/deepClone'

interface WorkerDataAdapterOptions {
  /**
   * Identifies this adapter's messages; must match the `id` of the `WorkerDataAdapterHost`
   * (default: `'default-worker-data-adapter'`).
   */
  id?: string,
  /**
  Receives a log line for every response, query update and failed request.
   */
  log?: (message: string, ...args: any[]) => void,
}

/**
 * The main-thread side of the channel to the worker that runs the `WorkerDataAdapterHost`: a
 * `Worker`, or anything with the same messaging methods.
 */
export interface WorkerDataAdapterEndpoint {
  /**
  Subscribes to messages from the host.
   */
  addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void,
  /**
  Unsubscribes from messages from the host.
   */
  removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void,
  /**
  Sends a message to the host.
   */
  postMessage: (message: unknown) => void,
  /**
  Terminates the worker; called, if present, once the last collection backend is disposed.
   */
  terminate?: () => void,
}

// The ids a selector confines its matches to, or `null` when it does not confine them to known
// ids. Deliberately strict about the `id` condition: a primitive or a lone `$in`; any other operator
// on `id` falls back to matching everything, because guessing wrong here would silently drop a row
// from a write. Other top-level keys beside it are fine — all of them have to hold, so they can only
// narrow further — and the caller still tests the items against them.
/**
 * Extracts the ids a selector confines its matches to.
 * @param selector - The selector to inspect.
 * @returns The ids every match is among, or `null` when the selector names none.
 */
function selectorIds(selector: Selector<any>): any[] | null {
  if (selector == null || typeof selector !== 'object' || !Object.hasOwn(selector, 'id')) return null
  const value = (selector as Record<string, unknown>).id
  if (value == null) return null
  if (typeof value !== 'object') return [value]
  const valueKeys = Object.keys(value)
  if (valueKeys.length !== 1 || valueKeys[0] !== '$in') return null
  const inValues = (value as { $in: unknown }).$in
  return Array.isArray(inValues) ? inValues : null
}

interface QueryRecord {
  selector: Selector<any>,
  matcher?: (item: BaseItem) => boolean,
  options?: QueryOptions<any>,
  state: 'active' | 'complete' | 'error',
  error: Error | null,
  items: BaseItem[],
  // Lazily built from `items`, dropped whenever they are replaced. Every question this adapter
  // asks about a pending write — does this query hold that id, what is the current item for it —
  // is a lookup by id, and answering those by scanning `items` made each write cost the size of
  // every active query's result.
  itemsById?: Map<any, BaseItem>,
  stateChangeCallbacks: StateChangeCallback<any>[],
  // The last answer `servedResult` gave, together with the two things that can invalidate it: the
  // stored result it was derived from, and the state of the collection's pending writes. A query is
  // read far more often than it is written to — every cursor read goes through here, and the
  // adapter asks several times per write — and layering the pending writes on costs the size of
  // those writes each time. Keeping the answer also gives readers a stable array to compare.
  served?: { items: BaseItem[], fromItems: BaseItem[], pendingVersion: number },
}

// One collection's in-flight writes. The collapsed view used to be rebuilt — the whole pending set
// copied into an array, sorted, and folded into fresh Maps — on every call that needed it, on the
// stated assumption that a pending set is a write or two. A caller that issues a burst without
// awaiting it (a bulk import, a rebuild of a derived index) turns that assumption quadratic: write
// k of N pays O(k log k), the burst pays O(N² log N) synchronously before any of it settles, and it
// pays the same again as the writes drop out one by one. Maintaining the view instead costs each
// write the size of that write.
interface PendingWriteState {
  // Every in-flight write by its `seq`, which is what a settling write consults to learn which ids
  // it has to take back out of the two structures below.
  writes: Map<number, { upserts: Map<any, BaseItem>, deletes: Set<any> }>,
  // Per id, the in-flight writes touching it in ascending `seq` order — `item: null` for a delete.
  // The last entry is what readers see. Keeping the ones underneath is what makes an out-of-order
  // settle correct: dropping a write from the middle restores whatever the write below it said,
  // rather than dropping the id entirely.
  byId: Map<any, { seq: number, item: BaseItem | null }[]>,
  // The collapsed newest-wins view, derived from `byId` and updated in step with it. Handed to
  // readers as-is, so it must be treated as read-only.
  flat: { upserts: Map<any, BaseItem>, deletes: Set<any> },
  // The ids the most recent change to this state touched, and the version it produced. A query
  // whose served result is current for the version just before it can be brought up to date from
  // these ids alone, instead of being rebuilt from every pending write — see `advanceServedResult`.
  lastChange: { version: number, ids: any[] } | null,
}

/**
 * A data adapter that runs storage and queries in a web worker. It forwards every operation to a
 * `WorkerDataAdapterHost` inside the worker and keeps only the results of the active queries on
 * the main thread, which the host updates with deltas. Writes that are still in flight are
 * applied optimistically to those results until the worker confirms or rejects them.
 * Collection readiness waits for registration and storage setup, and rejects if either fails.
 * Collection batches defer optimistic query notifications until that collection's batch ends;
 * explicit reads within the batch still see the current pending writes.
 */
export default class WorkerDataAdapter implements DataAdapter {
  // Records one id's contribution from the write being registered. `seq` only ever grows, so the
  // new entry is by construction the newest one for this id and therefore the one that wins.
  private static pushPendingEntry(
    state: PendingWriteState,
    id: any,
    item: BaseItem | null,
    seq: number,
  ) {
    const stack = state.byId.get(id)
    if (stack) stack.push({ seq, item })
    else state.byId.set(id, [{ seq, item }])
    this.writeFlatEntry(state, id, item)
  }

  // Takes one id's contribution back out as its write settles, and restores whatever the write
  // below it said — or removes the id entirely when that was the only one.
  private static dropPendingEntry(state: PendingWriteState, id: any, seq: number) {
    const stack = state.byId.get(id)
    if (!stack) return
    const index = stack.findIndex(entry => entry.seq === seq)
    if (index !== -1) stack.splice(index, 1)
    const top = stack.at(-1)
    if (!top) {
      state.byId.delete(id)
      state.flat.upserts.delete(id)
      state.flat.deletes.delete(id)
      return
    }
    this.writeFlatEntry(state, id, top.item)
  }

  private static writeFlatEntry(state: PendingWriteState, id: any, item: BaseItem | null) {
    if (item === null) {
      state.flat.deletes.add(id)
      state.flat.upserts.delete(id)
      return
    }
    state.flat.upserts.set(id, item)
    state.flat.deletes.delete(id)
  }

  // Whether a query's result is the items themselves rather than a projection of them. A write is
  // resolved locally by applying its modifier to the item this adapter holds, and applying it to an
  // item that has had fields removed produces something that is not the item — one that a selector
  // naming a projected-away field no longer matches, so the row would vanish from every other
  // query until the store answered. An item known only through a projection is therefore treated as
  // not known at all: the write still happens, it simply is not shown before the store confirms it.
  private static providesFullItems(query: { options?: QueryOptions<any> }) {
    return query.options?.fields == null
  }

  private id: string
  private isDisposed = false
  private workerReady: Promise<void>
  private log: (message: string, ...args: any[]) => void = () => {}
  private collectionReady: Map<string, Promise<void>> = new Map()
  private batchExecutionHelpers: Map<string, ReturnType<typeof batchOnNextTick<string>>> = new Map()
  private queries: Record<string, Map<string, QueryRecord>> = {}
  private collections = new Map<string, Collection<any, any, any, any>>()
  private deferredQueryNotifications = new Map<string, {
    queries: Set<string>,
    flush: () => void,
  }>()

  // Resolvers for `exec` calls that are still waiting for their response, keyed by message id.
  // Together with the query registry above this is everything the shared dispatcher needs to route
  // a message, which is why there is no longer a listener per request or per query.
  private pendingRequests: Map<string, {
    resolve: (value: any) => void,
    reject: (error: Error) => void,
  }> = new Map()

  // Writes that have been issued but not yet confirmed by the worker. Their
  // effect is layered on top of each active query's last authoritative result
  // in `getQueryResult`, so a cursor reflects a write immediately instead of
  // waiting out the postMessage → SQLite write → re-executed query →
  // postMessage round trip. Deliberately scoped to items that active queries
  // already hold: this adapter must not turn into a full in-memory mirror of
  // the backing store, and anything no active query holds isn't observable
  // anyway. Dropped again once the write settles — on success the worker's
  // own `queryUpdate` has already landed (it is posted before the write's
  // response, and message order is preserved), on failure dropping it is the
  // rollback.
  //
  // Held in three shapes, because each answers a different question cheaply and none of them
  // answers all three: `writes` says which ids a settling write touched, `byId` says what an id
  // looked like before the newest write touched it, and `flat` is the collapsed view every reader
  // actually wants. They are maintained together, as writes arrive and settle.
  private pendingWrites: Map<string, PendingWriteState> = new Map()

  private pendingWriteSeq = 0

  // Bumped whenever a collection's pending writes change, in either direction. Anything derived
  // from them is stale from that moment on.
  private pendingWriteVersions: Map<string, number> = new Map()

  private resolveWorkerReady: () => void = () => {}

  // The one and only message listener this adapter installs. Every response and every query update
  // is routed from here by a map lookup. Listening per request and per query instead meant each
  // incoming message was offered to every listener in turn, and each of them re-serialized its own
  // selector to decide the message was not for it — turning a write that touches N queries into
  // N² selector serializations before any of the actual work started.
  private handleWorkerMessage = (event: MessageEvent) => {
    const message = event.data as {
      id?: string,
      workerId?: string,
      type?: 'ready' | 'response' | 'queryUpdate',
      data?: any,
      error?: Error,
    } | null
    if ((message == null) || (message.workerId !== this.id)) return

    if (message.type === 'ready') {
      this.resolveWorkerReady()
      return
    }

    if (message.type === 'response') {
      if (message.id == null) return
      const pending = this.pendingRequests.get(message.id)
      if (!pending) return
      this.pendingRequests.delete(message.id)
      this.log('response', message.data ?? message.error)
      if (message.error) {
        pending.reject(message.error)
      } else {
        pending.resolve(message.data)
      }
      return
    }

    if (message.type === 'queryUpdate') this.handleQueryUpdate(message.data, message.error ?? null)
  }

  /**
   * Creates a `WorkerDataAdapter` and starts listening for the host's messages. The host must
   * report itself ready within 5 seconds, otherwise every operation of this adapter rejects.
   * @param worker - The endpoint to communicate with the worker.
   * @param options - Configuration of the adapter.
   * @param options.id - Must match the host's `id` (default: `'default-worker-data-adapter'`).
   * @param options.log - Receives a log line for every response, query update and failed request.
   */
  constructor(
    private worker: WorkerDataAdapterEndpoint,
    private options: WorkerDataAdapterOptions,
  ) {
    this.id = this.options.id || 'default-worker-data-adapter'
    if (this.options.log) this.log = this.options.log
    this.workerReady = new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        reject(new Error('WorkerDataAdapter initialization timed out'))
      }, 5000)
      this.resolveWorkerReady = () => {
        clearTimeout(timeoutId)
        resolve()
      }
    })
    this.worker.addEventListener('message', this.handleWorkerMessage)
  }

  private bumpPendingWriteVersion(collectionName: string) {
    const current = this.pendingWriteVersions.get(collectionName) ?? 0
    this.pendingWriteVersions.set(collectionName, current + 1)
  }

  private handleQueryUpdate(data: any, error: Error | null) {
    if (data == null) return
    const {
      collectionName,
      qid,
      selector,
      options,
      state,
      items,
      delta,
    } = data as {
      collectionName?: string,
      qid?: string,
      selector?: Selector<any>,
      options?: QueryOptions<any>,
      state: 'active' | 'complete' | 'error',
      items?: BaseItem[],
      delta?: QueryDelta<any>,
    }
    if (collectionName == null) return
    const collectionQueries = this.queries[collectionName]
    if (!collectionQueries) return

    // The host names the query outright; deriving the id from the selector is only for messages
    // that predate that (and for tests that hand-roll one).
    const id = qid ?? (selector === undefined ? undefined : queryId(selector, options))
    if (id == null) return
    const query = collectionQueries.get(id)
    if (!query) return

    this.log('queryUpdate', query.selector, query.options, state, data ?? error)

    let nextItems = items
    let deltaToPublish: QueryDelta<any> | undefined
    if (delta != null) {
      // A delta only makes sense against the result it was computed from. If this adapter is
      // holding something else — a message lost, a query re-registered underneath, a host and an
      // adapter that disagree — applying it anyway would leave a result that silently drifts from
      // the store. Refusing it keeps the last coherent result instead, and the next full answer
      // puts things right. A delta describing no change at all is refused for the simpler reason
      // that there is nothing to apply.
      //
      // The *state* the message carries is not part of that judgement, and used to be dropped
      // along with the delta. A host that cannot answer a query from its previous result announces
      // `'active'`, re-executes, and answers with a delta — which is empty whenever the write left
      // this query's result as it was. The query then stayed `'active'` here for good, because no
      // further message was coming to correct it: `Cursor#isLoading()` reported a first result
      // still pending forever, and every screen gated on it showed its loading state forever.
      const canApply = canApplyQueryDelta(query.items, delta)
      if (!canApply || isEmptyQueryDelta(delta)) {
        if (state === query.state) return
        this.updateQuery(collectionName, {
          selector: query.selector,
          options: query.options,
        }, { state, error })
        const settled = collectionQueries.get(id)
        if (!settled) return
        // An empty delta is passed on as it came: it settles the query without asking anyone to
        // recompute a result that did not change. One that could not be applied is not, so the
        // consumer re-reads and the disagreement ends there.
        for (const callback of settled.stateChangeCallbacks) {
          callWithDelta(callback, state, canApply ? delta : undefined)
        }
        return
      }

      const pendingBefore = this.flattenPendingWrites(collectionName)
      const servedBefore = pendingBefore == null
        ? null
        : this.servedResult(collectionName, query)
      nextItems = applyQueryDelta(query.items, delta)

      if (servedBefore == null) {
        // Nothing is layered on top of the stored result, so what the host described is exactly
        // what a reader of this query will see change.
        deltaToPublish = delta
      } else {
        // A write is still in flight, and its effect has been shown to readers all along. What
        // they see change is the difference between the two layered results — which, for the
        // ordinary case of the host confirming the write that is in flight, is nothing at all.
        this.updateQuery(collectionName, {
          selector: query.selector,
          options: query.options,
        }, { state, error, items: nextItems })
        const stored = collectionQueries.get(id)
        if (!stored) return
        const servedDelta = diffQueryResults(
          servedBefore,
          this.servedResult(collectionName, stored),
        )
        if (isEmptyQueryDelta(servedDelta) && state === query.state) return
        for (const callback of stored.stateChangeCallbacks) {
          callWithDelta(callback, state, servedDelta)
        }
        return
      }
    }

    this.updateQuery(collectionName, {
      selector: query.selector,
      options: query.options,
    }, { state, error, items: nextItems })

    const updated = collectionQueries.get(id)
    if (!updated) return
    for (const callback of updated.stateChangeCallbacks) {
      callWithDelta(callback, state, deltaToPublish)
    }
  }

  private async exec<T>(method: string, collectionName: string, ...args: any[]): Promise<T> {
    await this.workerReady
    if (this.isDisposed) {
      throw new Error('WorkerDataAdapter is disposed')
    }
    if (method !== 'isReady' && method !== 'registerCollection') {
      const collectionReady = this.collectionReady.get(collectionName)
      if (!collectionReady) throw new Error(`Collection "${collectionName}" is not registered in WorkerDataAdapter`)
      if (method === 'unregisterCollection') {
        try {
          await collectionReady
        } catch { /* failed registration still needs cleanup */ }
      } else {
        await collectionReady
      }
    }
    return new Promise((resolve, reject) => {
      const messageId = randomId()
      this.pendingRequests.set(messageId, { resolve, reject })
      this.worker.postMessage({
        id: messageId,
        workerId: this.id,
        method,
        args: [collectionName, ...args],
      })
    })
  }

  /**
   * Issues a call whose result nobody is waiting for, and makes sure a failure has somewhere to
   * go. A bare rejection here would surface as an uncaught error — which is what a disposed
   * collection produced every time a cursor was cleaned up after it.
   * @param method - The method to call on the worker.
   * @param collectionName - The collection it applies to.
   * @param args - The remaining arguments.
   * @param onError - Called when the call fails, in place of merely logging it.
   */
  private execInBackground(
    method: string,
    collectionName: string,
    args: unknown[],
    onError?: (error: Error) => void,
  ) {
    void (async () => {
      try {
        await this.exec(method, collectionName, ...args)
      } catch (error) {
        if (onError) {
          onError(error as Error)
          return
        }
        this.log(method, 'failed', error)
      }
    })()
  }

  private queryItemsById(
    query: { items: BaseItem[], itemsById?: Map<any, BaseItem> },
  ): Map<any, BaseItem> {
    if (!query.itemsById) {
      query.itemsById = new Map(query.items.map(item => [item.id, item] as [any, BaseItem]))
    }
    return query.itemsById
  }

  // The pending writes of a collection collapsed into one upsert/delete view, newest write winning.
  // `null` when there are none, which is the overwhelmingly common case and the one every caller
  // below short-circuits on. Maintained by the two helpers under it rather than rebuilt here, so
  // this is a lookup whatever the size of the pending set — see `PendingWriteState`. The returned
  // view is the live one: callers read it, never mutate it.
  private flattenPendingWrites(
    collectionName: string,
  ): { upserts: Map<any, BaseItem>, deletes: Set<any> } | null {
    const state = this.pendingWrites.get(collectionName)
    return !state || state.writes.size === 0 ? null : state.flat
  }

  // The items an active query currently holds, deduplicated by id, plus whatever the pending writes
  // add or remove — the only items this adapter knows about, and the set a selector-based write is
  // resolved against locally. One pass over the queries rather than a merge per query.
  private observableItems(collectionName: string): BaseItem[] {
    const byId = new Map<any, BaseItem>()
    this.queries[collectionName]?.forEach((query) => {
      if (!WorkerDataAdapter.providesFullItems(query)) return
      for (const item of query.items) byId.set(item.id, item)
    })
    const pending = this.flattenPendingWrites(collectionName)
    if (pending) {
      pending.upserts.forEach((item, id) => byId.set(id, item))
      pending.deletes.forEach(id => byId.delete(id))
    }
    return [...byId.values()]
  }

  // The same answer as `observableItems` restricted to known ids — for the selector shapes that
  // name them (`{ id }`, `{ id: { $in } }`), which is what an ordinary `updateOne`/`removeOne`
  // carries. Costs a handful of map lookups instead of materialising every active query's result
  // and running the matcher over all of it.
  private observableItemsByIds(collectionName: string, ids: readonly any[]): BaseItem[] {
    const pending = this.flattenPendingWrites(collectionName)
    const found = new Map<any, BaseItem>()
    const collect = (id: any) => {
      if (pending?.deletes.has(id)) return
      const pendingItem = pending?.upserts.get(id)
      if (pendingItem) {
        found.set(id, pendingItem)
        return
      }
      const queries = this.queries[collectionName]
      if (!queries) return
      for (const query of queries.values()) {
        if (!WorkerDataAdapter.providesFullItems(query)) continue
        const item = this.queryItemsById(query).get(id)
        if (item) {
          found.set(id, item)
          return
        }
      }
    }
    for (const id of ids) collect(id)
    return [...found.values()]
  }

  // Whether any pending write changes what this query would return. Answered against the pending
  // set (small) and the query's id index, never by walking its items: a query no in-flight write
  // touches — nearly all of them, nearly always — keeps its own array, so its readers skip both the
  // merge and the re-filtering that would follow it.
  // What `getQueryResult` answers: the query's last confirmed result with whatever writes are still
  // in flight folded into it. Only the items those writes touch are examined — the rest matched
  // when the store produced them and are carried over untouched, which is both what makes this cost
  // the size of the pending writes rather than the size of the result, and what keeps a projected
  // result from being re-matched against fields its projection has already dropped.
  private servedResult(collectionName: string, query: QueryRecord): BaseItem[] {
    const pendingVersion = this.pendingWriteVersions.get(collectionName) ?? 0
    if (query.served
      && query.served.fromItems === query.items
      && query.served.pendingVersion === pendingVersion) {
      return query.served.items
    }

    const items = this.advanceServedResult(collectionName, query, pendingVersion)
      ?? this.computeServedResult(collectionName, query)
    query.served = { items, fromItems: query.items, pendingVersion }
    return items
  }

  // One step forward from the answer this query already had, instead of rebuilding it from every
  // pending write. Only the ids the newest change touched are looked at, so a burst of writes costs
  // each of them the size of that write — where rebuilding re-matched and re-projected the whole
  // pending set per write, which is quadratic in the burst and was measured at twelve seconds for
  // four thousand unsettled inserts against a single matching query.
  //
  // `null` means the step is not available and the caller has to rebuild: nothing to step from, a
  // gap of more than one version, or a query shape whose result cannot be derived from itself — a
  // projection cannot be re-matched against a selector naming fields it dropped, and a limited
  // query is a window whose content can depend on rows it does not hold.
  private advanceServedResult(
    collectionName: string,
    query: QueryRecord,
    pendingVersion: number,
  ): BaseItem[] | null {
    const served = query.served
    if (
      !served
      || served.fromItems !== query.items
      || (served.pendingVersion !== pendingVersion - 1)
      || !WorkerDataAdapter.providesFullItems(query)
      || query.options?.limit != null
    ) return null
    const state = this.pendingWrites.get(collectionName)
    return state?.lastChange == null || state.lastChange.version !== pendingVersion
      ? null
      : mergeChangesetIntoResult(
        served.items,
        query.selector,
        query.options,
        this.changesetForIds(collectionName, query, state.lastChange.ids),
      )
  }

  // What the named ids look like now — the pending value if one is still in flight for them, and
  // otherwise whatever the last confirmed result said, which is what a settling write reverts to.
  // The same rule answers a write arriving and a write settling, so both take the step above.
  private changesetForIds(
    collectionName: string,
    query: QueryRecord,
    ids: readonly any[],
  ): { upserts: BaseItem[], deletes: any[] } {
    const pending = this.flattenPendingWrites(collectionName)
    const stored = this.queryItemsById(query)
    const upserts: BaseItem[] = []
    const deletes: any[] = []
    for (const id of ids) {
      const pendingItem = pending?.upserts.get(id)
      if (pendingItem) {
        upserts.push(pendingItem)
        continue
      }
      if (pending?.deletes.has(id)) {
        deletes.push(id)
        continue
      }
      const storedItem = stored.get(id)
      if (storedItem) upserts.push(storedItem)
      else deletes.push(id)
    }
    return { upserts, deletes }
  }

  private computeServedResult(collectionName: string, query: QueryRecord): BaseItem[] {
    const pending = this.flattenPendingWrites(collectionName)
    if (!pending) return query.items
    const byId = this.queryItemsById(query)
    let isAffected = false
    pending.deletes.forEach((id) => {
      if (byId.has(id)) isAffected = true
    })
    if (!isAffected) {
      const isMatching = query.selector == null ? () => false : createMatcher(query.selector)
      pending.upserts.forEach((item, id) => {
        if (isAffected) return
        if (byId.has(id) || isMatching(item)) {
          isAffected = true
        }
      })
    }
    if (!isAffected) return query.items

    return mergeChangesetIntoResult(query.items, query.selector, query.options, {
      upserts: [...pending.upserts.values()],
      deletes: [...pending.deletes],
    })
  }

  /**
   * Registers a write's effect locally and notifies every active query it
   * touches, then returns a function that drops it again once the write
   * settles.
   * @param collectionName - The collection the write targets.
   * @param upserts - Items inserted or updated by the write.
   * @param deletes - Ids removed by the write.
   * @returns A function that drops the pending write and re-notifies.
   */
  private applyPendingWrite(
    collectionName: string,
    upserts: BaseItem[],
    deletes: any[],
  ): () => void {
    if (upserts.length === 0 && deletes.length === 0) return () => {}
    const affectedIds = new Set([...upserts.map(item => item.id), ...deletes])
    const affected = this.affectedQueries(collectionName, upserts, affectedIds)
    // Captured before the write is registered, so the notification below can say what actually
    // changed for a reader rather than just that something did.
    const servedBefore = this.deferQueryNotifications(collectionName, affected)
      ? null
      : this.servedResults(collectionName, affected)

    const seq = this.pendingWriteSeq += 1
    const state = this.pendingWrites.get(collectionName)
      ?? {
        writes: new Map(),
        byId: new Map(),
        flat: { upserts: new Map(), deletes: new Set() },
        lastChange: null,
      }
    const write = {
      upserts: new Map(upserts.map(item => [item.id, item] as [any, BaseItem])),
      deletes: new Set(deletes),
    }
    state.writes.set(seq, write)
    // Upserts first, then deletes, so a write naming the same id in both ends as a delete — the
    // order the collapsed view was folded in when it was still rebuilt from scratch.
    write.upserts.forEach((item, id) => WorkerDataAdapter.pushPendingEntry(state, id, item, seq))
    write.deletes.forEach(id => WorkerDataAdapter.pushPendingEntry(state, id, null, seq))
    this.pendingWrites.set(collectionName, state)
    this.bumpPendingWriteVersion(collectionName)
    const addedVersion = this.pendingWriteVersions.get(collectionName) ?? 0
    state.lastChange = { version: addedVersion, ids: [...affectedIds] }
    if (servedBefore) this.notifyWithDeltas(collectionName, affected, servedBefore)

    return () => {
      const current = this.pendingWrites.get(collectionName)
      if (!current) return
      const settled = current.writes.get(seq)
      // Already dropped: settling twice must not take a *later* write's contribution back out.
      if (!settled) return
      const affectedOnDrop = this.affectedQueries(collectionName, upserts, affectedIds)
      const beforeDrop = this.deferQueryNotifications(collectionName, affectedOnDrop)
        ? null
        : this.servedResults(collectionName, affectedOnDrop)
      current.writes.delete(seq)
      settled.upserts.forEach((item, id) => WorkerDataAdapter.dropPendingEntry(current, id, seq))
      settled.deletes.forEach(id => WorkerDataAdapter.dropPendingEntry(current, id, seq))
      // With nothing left in flight the state is dropped entirely, and a query's served result is
      // its stored one again — which `computeServedResult` answers without looking at anything.
      if (current.writes.size === 0) this.pendingWrites.delete(collectionName)
      this.bumpPendingWriteVersion(collectionName)
      if (current.writes.size > 0) {
        const droppedVersion = this.pendingWriteVersions.get(collectionName) ?? 0
        current.lastChange = { version: droppedVersion, ids: [...affectedIds] }
      }
      // By the time a write settles the host's own answer has usually already landed, so dropping
      // the optimistic copy changes nothing a reader can see and produces no notification at all.
      if (beforeDrop) this.notifyWithDeltas(collectionName, affectedOnDrop, beforeDrop)
    }
  }

  // The queries whose result the write can have changed — either because a written item matches
  // their selector, or because they already hold one of the affected items (an update that moves
  // an item out of a query, or a removal).
  private affectedQueries(
    collectionName: string,
    upserts: BaseItem[],
    affectedIds: Set<any>,
  ) {
    const affected: QueryRecord[] = []
    this.queries[collectionName]?.forEach((query) => {
      const byId = this.queryItemsById(query)
      let wasHolding = false
      affectedIds.forEach((id) => {
        if (byId.has(id)) wasHolding = true
      })
      const isNowMatches = !wasHolding && query.selector != null && upserts.some(item =>
        (query.matcher ??= createMatcher(query.selector))(item))
      if (!wasHolding && !isNowMatches) return
      affected.push(query)
    })
    return affected
  }

  private servedResults(collectionName: string, queries: QueryRecord[]) {
    return new Map(queries.map(query => [query, this.servedResult(collectionName, query)]))
  }

  /**
   * Defers optimistic query notifications until the owning collection's batch ends.
   * Explicit reads still materialize the current pending writes. The final notification omits
   * a delta because an explicit read may have changed the consumer's comparison baseline.
   * @param collectionName - The collection receiving the writes.
   * @param queries - Queries affected by this write.
   * @returns Whether notifications were deferred.
   */
  private deferQueryNotifications(collectionName: string, queries: QueryRecord[]): boolean {
    const collection = this.collections.get(collectionName)
    if (queries.length === 0 || !collection?.isBatchOperationInProgress()) return false
    let pending = this.deferredQueryNotifications.get(collectionName)
    if (!pending) {
      const queryIds = new Set<string>()
      pending = {
        queries: queryIds,
        flush: () => {
          this.deferredQueryNotifications.delete(collectionName)
          for (const id of queryIds) {
            const query = this.queries[collectionName]?.get(id)
            if (!query) continue
            for (const callback of query.stateChangeCallbacks) callback(query.state)
          }
        },
      }
      this.deferredQueryNotifications.set(collectionName, pending)
    }
    for (const query of queries) pending.queries.add(queryId(query.selector, query.options))
    collection.onPostBatch(pending.flush)
    return this.deferredQueryNotifications.has(collectionName)
  }

  // Tells each query what changed for someone reading it, and says nothing to a query where the
  // answer is the same as before. A reader that has to re-run the query to find that out pays for
  // the whole result to learn nothing.
  private notifyWithDeltas(
    collectionName: string,
    queries: QueryRecord[],
    servedBefore: Map<QueryRecord, BaseItem[]>,
  ) {
    for (const query of queries) {
      const before = servedBefore.get(query)
      if (before == null) continue
      const delta = diffQueryResults(before, this.servedResult(collectionName, query))
      if (isEmptyQueryDelta(delta)) continue
      for (const callback of query.stateChangeCallbacks) callWithDelta(callback, query.state, delta)
    }
  }

  private matchObservableItems(
    collectionName: string,
    selector: Selector<any>,
    isFirstOnly: boolean,
  ): BaseItem[] {
    if (selector == null) return []
    // `updateOne({ id })` and `removeOne({ id })` are what an application writes most of the time,
    // and they name exactly the rows they touch — no reason to materialise every active query's
    // result and run the matcher over all of it to find them.
    // A selector naming ids narrows to those, whatever else it says: top-level conditions all have
    // to hold, so an item outside the ids cannot match. What else it says is then tested on just
    // those — `{ id, version: { $lt } }` is a primary-key write with a guard, and testing every
    // observed item against it made each such write cost the size of every active query's result.
    const ids = selectorIds(selector)
    const isIdOnly = ids != null && Object.keys(selector as Record<string, unknown>).length === 1
    const candidates = ids == null
      ? this.observableItems(collectionName)
      : this.observableItemsByIds(collectionName, ids)
    const matches = isIdOnly ? candidates : candidates.filter(createMatcher(selector))
    return isFirstOnly ? matches.slice(0, 1) : matches
  }

  private resolveUpdate(
    collectionName: string,
    selector: Selector<any>,
    modifier: Modifier<any>,
    isFirstOnly: boolean,
  ): { upserts: BaseItem[], deletes: any[] } {
    const { $setOnInsert, ...restModifier } = modifier
    const upserts: BaseItem[] = []
    const deletes: any[] = []
    for (const item of this.matchObservableItems(collectionName, selector, isFirstOnly)) {
      const modifiedItem = modify(deepClone(item), restModifier)
      upserts.push(modifiedItem)
      if (modifiedItem.id !== item.id) deletes.push(item.id)
    }
    return { upserts, deletes }
  }

  private resolveRemoval(
    collectionName: string,
    selector: Selector<any>,
    isFirstOnly: boolean,
  ): any[] {
    return this.matchObservableItems(collectionName, selector, isFirstOnly).map(item => item.id)
  }

  private resolveReplacement(
    item: BaseItem,
    replacement: Record<string, any>,
  ): { upserts: BaseItem[], deletes: any[] } {
    const modifiedItem = { ...replacement, id: replacement.id ?? item.id } as BaseItem
    return {
      upserts: [modifiedItem],
      deletes: modifiedItem.id === item.id ? [] : [item.id],
    }
  }

  // Makes a write's effect visible to active queries for the duration of the
  // round trip, and drops it again once the worker has spoken — see
  // `pendingWrites`.
  private async withPendingWrite<T>(
    collectionName: string,
    delta: { upserts: BaseItem[], deletes: any[] },
    run: () => Promise<T>,
  ): Promise<T> {
    const dropPendingWrite = this.applyPendingWrite(
      collectionName,
      delta.upserts,
      delta.deletes,
    )
    try {
      return await run()
    } finally {
      dropPendingWrite()
    }
  }

  private enqueueBatched<T>(collectionName: string, method: string, args: any[]): Promise<T> {
    if (this.isDisposed) throw new Error('WorkerDataAdapter is disposed')
    const helper = this.batchExecutionHelpers.get(collectionName)
    if (!helper) throw new Error(`Collection "${collectionName}" is not registered in WorkerDataAdapter`)
    // The host answers a batch with one entry per write, and a write it refused (an insert of an
    // id that already exists, an update that would collide with another item) is an `Error` in
    // its slot rather than a rejection of the whole batch. Handed back as a value, that refusal
    // reached the caller as success: `insert` resolved for an item that was never written, so a
    // caller deciding "did I win this id?" by whether the insert threw — the usual way to claim
    // something exactly once — won it twice.
    // eslint-disable-next-line unicorn/prefer-await -- keeps the checks above throwing synchronously
    return helper.enqueue(method, args).then((result: unknown) => {
      if (result instanceof Error) throw result
      return result as T
    })
  }
  // ---------- end batching integration ----------

  private updateQuery(
    collectionName: string,
    query: { selector: Selector<any>, options?: QueryOptions<any> },
    update: {
      state?: 'active' | 'complete' | 'error',
      error?: Error | null,
      items?: BaseItem[],
      stateChangeCallbacks?: StateChangeCallback<any>[],
    },
  ) {
    const id = queryId(query.selector, query.options)
    const collectionQueries = this.queries[collectionName]
    if (!collectionQueries) return
    const existing = collectionQueries.get(id)
    const newState = {
      selector: query.selector,
      options: query.options,
      state: 'active' as const,
      error: null,
      stateChangeCallbacks: [],
      ...existing,
      ...update,
      // An update that says nothing about the items leaves them alone. A query going back to
      // `'active'` while it is recomputed is exactly that, and letting it blank the result would
      // leave every reader of this query with nothing to show until the recomputation lands.
      ...(update.items
        ? { items: update.items, itemsById: undefined }
        : { items: existing?.items ?? [] }),
    }
    collectionQueries.set(id, newState)
    this.queries[collectionName] = collectionQueries
  }

  public createCollectionBackend<T extends BaseItem<I>, I = any, E extends BaseItem = T, U = E>(
    collection: Collection<T, I, E, U>,
    indices: string[],
  ): CollectionBackend<T, I> {
    this.collections.set(collection.name, collection)
    this.queries[collection.name] = new Map()
    const registration = this.exec<void>('registerCollection', collection.name, indices)
    this.collectionReady.set(collection.name, registration)
    // eslint-disable-next-line unicorn/prefer-await -- marks initialization rejection handled synchronously
    registration.catch(error => this.log('registerCollection', 'failed', error))
    this.batchExecutionHelpers.set(
      collection.name,
      batchOnNextTick<string>(async (method, args) => this.exec(method, collection.name, args)),
    )
    return {
      insert: async (item) => {
        return this.withPendingWrite(
          collection.name,
          { upserts: [item], deletes: [] },
          () => this.enqueueBatched<T>(collection.name, 'insert', [item]),
        )
      },
      updateOne: async (selector, modifier) => {
        return this.withPendingWrite(
          collection.name,
          this.resolveUpdate(collection.name, selector, modifier, true),
          () => this.enqueueBatched<WriteResult<T>>(collection.name, 'updateOne', [selector, modifier]),
        )
      },
      updateMany: async (selector, modifier) => {
        return this.withPendingWrite(
          collection.name,
          this.resolveUpdate(collection.name, selector, modifier, false),
          () => this.enqueueBatched<WriteResult<T>>(collection.name, 'updateMany', [selector, modifier]),
        )
      },
      replaceOne: async (selector, replacement) => {
        const [item] = this.matchObservableItems(collection.name, selector, true)
        return this.withPendingWrite(
          collection.name,
          item == null
            ? { upserts: [], deletes: [] }
            : this.resolveReplacement(item, replacement),
          () => this.enqueueBatched<WriteResult<T>>(collection.name, 'replaceOne', [selector, replacement]),
        )
      },
      removeOne: async (selector) => {
        return this.withPendingWrite(
          collection.name,
          { upserts: [], deletes: this.resolveRemoval(collection.name, selector, true) },
          () => this.enqueueBatched<T[]>(collection.name, 'removeOne', [selector]),
        )
      },
      removeMany: async (selector) => {
        return this.withPendingWrite(
          collection.name,
          { upserts: [], deletes: this.resolveRemoval(collection.name, selector, false) },
          () => this.enqueueBatched<T[]>(collection.name, 'removeMany', [selector]),
        )
      },

      // methods for registering and unregistering queries that will be called from the collection during find/findOne
      registerQuery: (selector, options) => {
        this.updateQuery(collection.name, { selector, options }, { state: 'active', error: null, items: [] })
        // A query the worker could not register will never answer. Left as a bare rejection it
        // would surface as an uncaught error and the cursor would sit on its empty result forever,
        // indistinguishable from a query with nothing to show; published as an error it reaches
        // the collection's `query.error` event, which is what that event is for.
        this.execInBackground(
          'registerQuery',
          collection.name,
          [selector, options],
          (error) => {
            const query = this.queries[collection.name]?.get(queryId(selector, options))
            if (!query) return
            this.updateQuery(collection.name, { selector, options }, { state: 'error', error })
            for (const callback of query.stateChangeCallbacks) callback('error')
          },
        )
      },
      unregisterQuery: (selector, options) => {
        this.queries[collection.name]?.delete(queryId(selector, options))
        // Nothing holds the query any more, so a failure here has nobody to report to — but it
        // still must not escape as an uncaught error, which is what a disposed collection would
        // otherwise produce every time a cursor was cleaned up after it.
        this.execInBackground('unregisterQuery', collection.name, [selector, options])
      },
      getQueryState: (selector, options) => {
        const query = this.queries[collection.name]?.get(queryId(selector, options))
        return query?.state || 'active'
      },
      getQueryError: (selector, options) => {
        const query = this.queries[collection.name]?.get(queryId(selector, options))
        return query?.error || null
      },
      getQueryResult: (selector, options) => {
        const query = this.queries[collection.name]?.get(queryId(selector, options))
        return query ? (this.servedResult(collection.name, query) as T[]) : []
      },
      onQueryStateChange: (selector, options, callback) => {
        this.updateQuery(collection.name, { selector, options }, {
          stateChangeCallbacks: [
            ...(this.queries[collection.name]?.get(
              queryId(selector, options),
            )?.stateChangeCallbacks || []),
            callback,
          ],
        })

        return () => {
          const currentCallbacks = this.queries[collection.name]?.get(
            queryId(selector, options),
          )?.stateChangeCallbacks
          if (!currentCallbacks) return
          this.updateQuery(collection.name, { selector, options }, {
            stateChangeCallbacks: currentCallbacks
              .filter(existingCallback => existingCallback !== callback),
          })
        }
      },
      executeQuery: (selector, options) => this.exec('executeQuery', collection.name, selector, options),

      // lifecycle methods
      dispose: async () => {
        await this.exec('unregisterCollection', collection.name)
        this.collections.delete(collection.name)
        this.deferredQueryNotifications.delete(collection.name)
        this.collectionReady.delete(collection.name)
        this.batchExecutionHelpers.delete(collection.name)
        delete this.queries[collection.name]
        // The worker serves every collection of this adapter; it ends with the last of them.
        if (this.collectionReady.size > 0) return
        this.isDisposed = true
        this.worker.terminate?.()
      },
      // Awaits the promise `createCollectionBackend` already started rather
      // than asking the worker again. Readiness happens once and never goes
      // back, so a repeated question can only get the same answer — but it
      // still cost a full round trip each time, and callers ask often: a
      // repository helper that awaits `collection.ready()` before touching a
      // record turns a thousand-record sync into a thousand extra messages.
      // One app measured 2,273 `isReady` messages in a single session, more
      // than any other message type it produced.
      isReady: async () => {
        await this.collectionReady.get(collection.name)
      },
    }
  }
}
