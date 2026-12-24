import type {
  BaseItem,
  DataAdapter,
  ReactivityAdapter,
  Changeset,
  Modifier,
  Selector,
} from '@signaldb/core'
import { DefaultDataAdapter, Collection, isEqual, randomId, serializeValue } from '@signaldb/core'
import debounce from './utils/debounce'
import PromiseQueue from './utils/PromiseQueue'
import createSignal from './utils/createSignal'
import sync from './sync'
import type { SyncCoordinator } from './createSyncCoordinator'
import type { Change, LoadResponse, Snapshot, SyncOperation } from './types'

type SyncOptions<T extends Record<string, any>> = {
  name: string,
} & T

type CleanupFunction = (() => void | Promise<void>) | void

const registrations = new WeakMap<Collection<any, any, any>, {
  syncManager: SyncManager<any, any, any>,
  name: string,
}>()

interface SyncListeners<ItemType extends BaseItem<IdType>, IdType = any> {
  added: (item: ItemType) => void,
  changed: (item: ItemType, modifier: Modifier<ItemType>) => void,
  removed: (item: ItemType) => void,
}

interface Options<
  CollectionOptions extends Record<string, any>,
  ItemType extends BaseItem<IdType> = BaseItem,
  IdType = any,
> {
  pull: (
    collectionOptions: SyncOptions<CollectionOptions>,
    pullParameters: {
      lastFinishedSyncStart?: number,
      lastFinishedSyncEnd?: number,
    },
  ) => Promise<LoadResponse<ItemType>>,
  push: (
    collectionOptions: SyncOptions<CollectionOptions>,
    pushParameters: {
      rawChanges: Omit<Change, 'id' | 'collectionName'>[],
      changes: Changeset<ItemType> & {
        modifiedFields: Map<IdType, string[]>,
      },
    },
  ) => Promise<void>,
  registerRemoteChange?: (
    collectionOptions: SyncOptions<CollectionOptions>,
    onChange: (data?: LoadResponse<ItemType>) => Promise<void>,
  ) => CleanupFunction | Promise<CleanupFunction>,

  id?: string,
  dataAdapter?: DataAdapter,
  reactivity?: ReactivityAdapter,
  onError?: (collectionOptions: SyncOptions<CollectionOptions>, error: Error) => void,

  autostart?: boolean,
  debounceTime?: number,
  coordinator?: SyncCoordinator,
}

/**
 * Class to manage syncing of collections.
 * @template CollectionOptions
 * @template ItemType
 * @template IdType
 * @example
 * const syncManager = new SyncManager({
 *    pull: async (collectionOptions) => {
 *      const response = await fetch(`/api/collections/${collectionOptions.name}`)
 *      return await response.json()
 *    },
 *    push: async (collectionOptions, { changes }) => {
 *      await fetch(`/api/collections/${collectionOptions.name}`, {
 *        method: 'POST',
 *        body: JSON.stringify(changes),
 *      })
 *    },
 *  })
 *
 *  const collection = new Collection()
 *  syncManager.addCollection(collection, {
 *    name: 'todos',
 *  })
 *
 *  syncManager.sync('todos')
 */
export default class SyncManager<
  CollectionOptions extends Record<string, any>,
  ItemType extends BaseItem<IdType> = BaseItem,
  IdType = any,
> {
  protected options: Options<CollectionOptions, ItemType, IdType>
  protected collections: Map<string, {
    collection: Collection<ItemType, IdType, any>,
    options: SyncOptions<CollectionOptions>,
    readyPromise: Promise<void>,
    syncPaused: boolean,
    cleanupFunction?: CleanupFunction,
    syncListeners?: SyncListeners<ItemType, IdType>,
  }> = new Map()

  protected changes: Collection<Change<ItemType>, string>
  protected snapshots: Collection<Snapshot<ItemType>, string>
  protected syncOperations: Collection<SyncOperation, string>
  protected scheduledPushes: Set<string> = new Set()
  protected remoteChanges = new Map<string, Map<IdType, Set<Change['type']>>>()
  protected remoteUpdates = new WeakSet<object>()
  protected syncQueues: Map<string, PromiseQueue> = new Map()
  protected collectionsReady: Promise<void>
  protected isDisposed = false
  protected instanceId = randomId()
  protected id: string
  protected debouncedFlush: () => void
  protected isLeading: ReturnType<typeof createSignal<boolean>>
  protected hasFollowed = false
  protected leaveElection?: () => void
  protected leaderObservers: (() => void)[] = []
  protected pendingRequests = new Set<(operation?: SyncOperation) => void>()
  protected listeningCollections = new Set<string>()

  /**
   * @param options Collection options
   * @param options.pull Function to pull data from remote source.
   * @param options.push Function to push data to remote source.
   * @param [options.registerRemoteChange] Function to register a callback for remote changes.
   * The callback takes no data to trigger a sync, or data shaped like the result of `pull`.
   * Changes passed before the collection's first sync has finished are discarded in favor of a
   * full `pull`. Items in `changes.added` and `changes.modified` must be complete items.
   * @param [options.id] Unique identifier for this sync manager. Only nessesary if you have multiple sync managers.
   * @param [options.dataAdapter] Data adapter for the collections holding changes, snapshots and sync operations. Defaults to an in-memory `DefaultDataAdapter`.
   * @param [options.reactivity] Reactivity adapter to use for reactivity.
   * @param [options.onError] Function to handle errors that occur async during syncing.
   * @param [options.autostart] Whether to automatically start syncing new collections.
   * @param [options.debounceTime] The time in milliseconds to debounce push operations.
   * @param [options.coordinator] Coordinates the sync managers of several instances working on the
   * same data, created with `createSyncCoordinator`. Only the elected instance pulls, pushes and
   * listens for remote changes; every instance records its own changes. Requires a `dataAdapter`
   * that all instances share.
   * @throws {Error} Will throw an error if `coordinator` is passed without a `dataAdapter`
   */
  constructor(options: Options<CollectionOptions, ItemType, IdType>) {
    this.options = {
      autostart: true,
      ...options,
    }
    if (this.options.coordinator && !this.options.dataAdapter) {
      throw new Error('A SyncManager with a coordinator needs a dataAdapter that all instances share. Without it, every instance keeps its pending changes to itself, and the changes of the instances that are not elected to sync are never pushed.')
    }
    this.id = this.options.id || 'default-sync-manager'
    const { reactivity } = this.options
    const dataAdapter = this.options.dataAdapter ?? new DefaultDataAdapter()
    this.changes = new Collection(`${this.id}-changes`, dataAdapter, {
      indices: ['collectionName'],
      reactivity,
    })
    this.snapshots = new Collection(`${this.id}-snapshots`, dataAdapter, {
      indices: ['collectionName'],
      reactivity,
    })
    this.syncOperations = new Collection(`${this.id}-sync-operations`, dataAdapter, {
      indices: ['collectionName', 'status'],
      reactivity,
    })

    const readiness = [
      this.syncOperations.ready(),
      this.changes.ready(),
      this.snapshots.ready(),
    ]
    // eslint-disable-next-line unicorn/prefer-await -- the constructor is synchronous
    this.collectionsReady = Promise.all(readiness).then(() => { /* noop */ })
    // The data adapter has reported the failure; `isReady()` and `sync()` still reject with it.
    // eslint-disable-next-line unicorn/prefer-await -- only marks the rejection as handled
    this.collectionsReady.catch(() => { /* reported by the data adapter */ })

    this.changes.setMaxListeners(1000)
    this.snapshots.setMaxListeners(1000)
    this.syncOperations.setMaxListeners(1000)

    this.debouncedFlush = debounce(this.flushScheduledPushes, this.options.debounceTime ?? 100)

    const { coordinator } = this.options
    this.isLeading = createSignal(reactivity, !coordinator)
    if (coordinator) {
      this.leaveElection = coordinator.elect(isLeader => this.setLeading(isLeader))
    }
  }

  /**
   * Checks whether this sync manager is the one that pulls, pushes and listens for remote
   * changes. Without a `coordinator`, it always is.
   * ⚡️ this function is reactive!
   * @returns True if this sync manager leads, false if the sync manager of another instance does.
   */
  public isLeader() {
    return this.isLeading.get()
  }

  /**
   * Applies the result of the election.
   * @param isLeader Whether this sync manager leads now.
   */
  protected setLeading(isLeader: boolean) {
    if (this.isDisposed || this.isLeading.peek() === isLeader) {
      if (!isLeader) this.hasFollowed = true
      return
    }
    this.isLeading.set(isLeader)
    if (!isLeader) {
      this.hasFollowed = true
      void this.stopLeading()
      return
    }
    void this.startLeadingAndReport()
  }

  /**
   * Starts leading and reports a failure to `onError` for every collection.
   */
  protected async startLeadingAndReport() {
    try {
      await this.startLeading()
    } catch (error) {
      for (const { options } of this.collections.values()) {
        this.options.onError?.(options, error as Error)
      }
    }
  }

  /**
   * Takes over pulling, pushing and listening for remote changes after this sync manager was
   * elected, including the changes the other instances recorded and the syncs they requested.
   */
  protected async startLeading() {
    const isTakeover = this.hasFollowed
    await this.isReady()
    if (this.isDisposed || !this.isLeading.peek()) return

    // a sync manager that led before and was closed left its syncs behind as active
    await this.syncOperations.updateMany({
      status: 'active',
      instanceId: { $ne: this.instanceId },
    }, {
      $set: {
        status: 'error',
        end: Date.now(),
        error: 'The sync manager running this sync was closed',
      },
    })
    await this.syncOperations.removeMany({
      status: { $in: ['fulfilled', 'failed'] },
      end: { $lt: Date.now() - 60_000 },
    })
    if (this.isDisposed || !this.isLeading.peek()) return

    const changesCursor = this.changes.find({}, { fields: { collectionName: 1 } })
    const requestsCursor = this.syncOperations.find({ status: 'requested' })
    this.leaderObservers.push(
      changesCursor.observeChanges({
        added: ({ collectionName }) => {
          const collectionParameters = this.collections.get(collectionName)
          if (!collectionParameters || collectionParameters.syncPaused) return
          this.schedulePush(collectionName)
        },
      }),
      requestsCursor.observeChanges({
        added: (request) => {
          void this.fulfillSyncRequest(request)
        },
      }),
    )

    await Promise.all(Array.from(this.collections, async ([name, { syncPaused }]) => {
      if (syncPaused) return
      await this.listenForRemoteChanges(name)
      if (!isTakeover) return
      // catch up on what may have changed while no instance was listening
      try {
        await this.sync(name)
      } catch {
        // `sync` reported the error to `onError` already
      }
    }))
  }

  /**
   * Gives up pulling, pushing and listening for remote changes after another instance was elected.
   */
  protected async stopLeading() {
    for (const stop of this.leaderObservers.splice(0)) stop()
    this.listeningCollections.clear()
    await Promise.all(Array.from(this.collections, async ([name, parameters]) => {
      if (!parameters.cleanupFunction) return
      this.collections.set(name, { ...parameters, cleanupFunction: undefined })
      await parameters.cleanupFunction()
    }))
  }

  /**
   * Runs a sync that the sync manager of another instance requested and reports its outcome back.
   * @param request The sync operation describing the request.
   */
  protected async fulfillSyncRequest(request: SyncOperation) {
    if (request.status !== 'requested') return
    let error: Error | undefined
    try {
      await this.sync(request.collectionName, { onlyWithChanges: request.onlyWithChanges })
    } catch (syncError) {
      error = syncError as Error
    }
    if (this.isDisposed) return
    await this.syncOperations.updateOne({ id: request.id, status: 'requested' }, {
      $set: error
        ? { status: 'failed', end: Date.now(), error: error.message }
        : { status: 'fulfilled', end: Date.now() },
    })
  }

  /**
   * Asks the leading sync manager to sync a collection and waits until it did.
   * @param name Name of the collection
   * @param isOnlyWithChanges Whether to sync only if there are changes
   */
  protected async requestSync(name: string, isOnlyWithChanges?: boolean) {
    const requestId = await this.syncOperations.insert({
      start: Date.now(),
      collectionName: name,
      instanceId: this.instanceId,
      status: 'requested',
      ...(isOnlyWithChanges && { onlyWithChanges: true }),
    })
    const outcome = await new Promise<SyncOperation | undefined>((resolve) => {
      let isSettled = false
      const observer = { stop: () => { /* replaced once observing */ } }
      const settle = (operation?: SyncOperation) => {
        if (isSettled) return
        isSettled = true
        this.pendingRequests.delete(settle)
        resolve(operation)
      }
      const onUpdate = (operation: SyncOperation) => {
        if (operation.status !== 'fulfilled' && operation.status !== 'failed') return
        settle(operation)
        observer.stop()
      }
      this.pendingRequests.add(settle)
      observer.stop = this.syncOperations.find({ id: requestId }).observeChanges({
        added: onUpdate,
        changed: onUpdate,
      })
      if (isSettled) observer.stop()
    })
    if (!outcome || this.isDisposed) throw new Error('SyncManager is disposed')
    await this.syncOperations.removeOne({ id: requestId })
    if (outcome.status === 'failed') throw new Error(outcome.error)
  }

  /**
   * Starts listening for remote changes of a collection through `registerRemoteChange`.
   * @param name Name of the collection
   */
  protected async listenForRemoteChanges(name: string) {
    const { registerRemoteChange } = this.options
    if (!registerRemoteChange || this.listeningCollections.has(name)) return
    this.listeningCollections.add(name)
    let cleanupFunction: CleanupFunction
    try {
      cleanupFunction = await registerRemoteChange(
        this.getCollectionProperties(name).options,
        async (data) => {
          if (this.isDisposed || !this.isLeading.peek()) return
          await (data == null ? this.sync(name) : this.syncWithReceivedData(name, data))
        },
      )
    } catch (error) {
      this.listeningCollections.delete(name)
      throw error
    }
    const collectionParameters = this.collections.get(name)
    if (!collectionParameters || collectionParameters.syncPaused || !this.isLeading.peek()) {
      this.listeningCollections.delete(name)
      await cleanupFunction?.()
      return
    }
    this.collections.set(name, { ...collectionParameters, cleanupFunction })
  }

  protected getSyncQueue(name: string) {
    if (!this.syncQueues.has(name)) {
      this.syncQueues.set(name, new PromiseQueue())
    }
    return this.syncQueues.get(name) as PromiseQueue
  }

  /**
   * Removes the event listeners this sync manager attached to a registered collection.
   * The collection itself is left untouched, including listeners registered by the user.
   * @param name Name of the collection
   */
  protected detachSyncListeners(name: string) {
    const collectionParameters = this.collections.get(name)
    if (collectionParameters == null) return
    const { collection, syncListeners } = collectionParameters
    const registration = registrations.get(collection)
    if (registration?.syncManager === this && registration.name === name) {
      registrations.delete(collection)
    }
    if (syncListeners == null) return
    collection.off('added', syncListeners.added)
    collection.off('changed', syncListeners.changed)
    collection.off('removed', syncListeners.removed)
  }

  /**
   * Removes a collection from the sync manager. Pauses the sync process for the collection
   * and detaches all event listeners the sync manager attached to it. The collection itself
   * won't be disposed and stays usable afterwards.
   * @param name Name of the collection
   */
  public async removeCollection(name: string) {
    if (!this.collections.has(name)) return
    await this.pauseSync(name)
    this.detachSyncListeners(name)
    this.collections.delete(name)
    this.syncQueues.delete(name)
    this.scheduledPushes.delete(name)
  }

  /**
   * Clears all internal data structures
   */
  public async dispose() {
    this.isDisposed = true
    this.leaveElection?.()
    for (const stop of this.leaderObservers.splice(0)) stop()
    for (const settle of this.pendingRequests) settle()
    // detach the listeners from the user provided collections before disposing the
    // internal collections. Otherwise the listeners would stay attached and reference
    // the disposed internal collections of this sync manager forever.
    for (const name of this.collections.keys()) {
      this.detachSyncListeners(name)
    }
    this.listeningCollections.clear()
    await Promise.all(Array.from(this.collections, async ([name, parameters]) => {
      if (!parameters.cleanupFunction) return
      this.collections.set(name, { ...parameters, cleanupFunction: undefined })
      try {
        await parameters.cleanupFunction()
      } catch (error) {
        this.options.onError?.(parameters.options, error as Error)
      }
    }))
    this.collections.clear()
    this.syncQueues.clear()
    this.scheduledPushes.clear()
    this.remoteChanges.clear()
    await Promise.all([
      this.changes.dispose(),
      this.snapshots.dispose(),
      this.syncOperations.dispose(),
    ])
  }

  /**
   * Gets a collection with it's options by name
   * @deprecated Use getCollectionProperties instead.
   * @param name Name of the collection
   * @throws {Error} Will throw an error if the name wasn't found
   * @returns Tuple of collection and options
   */
  public getCollection(name: string) {
    const { collection, options } = this.getCollectionProperties(name)
    return [collection, options]
  }

  /**
   * Gets collection options by name
   * @param name Name of the collection
   * @throws {Error} Will throw an error if the name wasn't found
   * @returns An object of all properties of the collection
   */
  public getCollectionProperties(name: string) {
    const collectionParameters = this.collections.get(name)
    if (collectionParameters == null) throw new Error(`Collection with id '${name}' not found`)
    return collectionParameters
  }

  /**
   * Adds a collection to the sync manager.
   * @param collection Collection to add
   * @param options Options for the collection. The object needs at least a `name` property.
   * @param options.name Unique name of the collection
   * @throws {Error} Will throw an error if the collection is already registered under another
   * name or in another sync manager that hasn't been disposed
   */
  public addCollection<
    CollectionItem extends ItemType = ItemType,
  >(
    collection: Collection<CollectionItem, IdType, any>,
    options: SyncOptions<CollectionOptions>,
  ) {
    if (this.isDisposed) throw new Error('SyncManager is disposed')

    // Set by a data adapter that decides itself which items exist, such as the
    // AutoFetchDataAdapter, which stores fetched items and purges them without writes on the
    // collection. Read through `Symbol.for` so that no specific core version has to be imported.
    if (Object.getOwnPropertyDescriptor(collection, Symbol.for('signaldb.adapterOwnedData'))?.value === true) {
      throw new Error(`The collection '${options.name}' cannot be synced. Its data adapter fetches and purges items on its own, which conflicts with the SyncManager owning the collection's data. Use a collection backed by a DefaultDataAdapter or an AsyncDataAdapter for synced data.`)
    }

    // A second active registration would treat the other one's pulled data as local changes
    // and push and pull it back and forth forever.
    const registration = registrations.get(collection)
    if (registration && (registration.syncManager !== this || registration.name !== options.name)) {
      const owner = registration.syncManager === this ? 'this' : 'another'
      throw new Error(`The collection is already registered as '${registration.name}' in ${owner} SyncManager. A collection can only be synced by one registration at a time. Call removeCollection('${registration.name}') or dispose() on that SyncManager before adding the collection again.`)
    }

    // detach listeners of a previous registration under the same name,
    // otherwise every re-registration would add another set of listeners
    this.detachSyncListeners(options.name)

    // eslint-disable-next-line unicorn/consistent-boolean-name -- removes the change, not a pure check
    const consumeRemoteChange = (type: Change['type'], id: IdType) => {
      const collectionChanges = this.remoteChanges.get(options.name)
      if (!collectionChanges?.get(id)?.has(type)) return false
      collectionChanges.delete(id)
      if (collectionChanges.size === 0) this.remoteChanges.delete(options.name)
      return true
    }

    /**
     * Persists a local change and schedules a push for it, reporting failures to `onError`
     * @param change The change to persist
     */
    const persistChange = async (change: Omit<Change, 'id'>) => {
      const releaseHold = this.options.coordinator?.hold()
      try {
        await this.changes.insert(change)
        if (this.getCollectionProperties(options.name).syncPaused) return
        this.schedulePush(options.name)
      } catch (error) {
        if (!this.options.onError) return
        this.options.onError(this.getCollectionProperties(options.name).options, error as Error)
      } finally {
        releaseHold?.()
      }
    }

    const onAdded: SyncListeners<CollectionItem, IdType>['added'] = (item) => {
      // skip the change if it was a remote change
      if (this.isDisposed || consumeRemoteChange('insert', item.id)) return
      void persistChange({
        collectionName: options.name,
        time: Date.now(),
        type: 'insert',
        data: item,
      })
    }
    const onChanged: SyncListeners<CollectionItem, IdType>['changed'] = ({ id }, modifier) => {
      if (this.isDisposed) return
      const data = { id, modifier }
      // Skip the change if it was a remote change. The id alone doesn't tell: a local change of the
      // same item may still have been on its way to the storage when the remote one was written.
      if (this.remoteUpdates.delete(modifier.$set ?? modifier)) {
        consumeRemoteChange('insert', id)
        return
      }
      void persistChange({
        collectionName: options.name,
        time: Date.now(),
        type: 'update',
        data,
      })
    }
    const onRemoved: SyncListeners<CollectionItem, IdType>['removed'] = ({ id }) => {
      // skip the change if it was a remote change
      if (this.isDisposed || consumeRemoteChange('remove', id)) return
      void persistChange({
        collectionName: options.name,
        time: Date.now(),
        type: 'remove',
        data: id,
      })
    }

    collection.on('added', onAdded)
    collection.on('changed', onChanged)
    collection.on('removed', onRemoved)
    registrations.set(collection, { syncManager: this, name: options.name })

    const syncListeners = {
      added: onAdded,
      changed: onChanged,
      removed: onRemoved,
    } as unknown as SyncListeners<ItemType, IdType>

    const readyPromise = collection.ready()
    // A collection that failed to load has reported it itself; `sync()` rejects with it.
    // eslint-disable-next-line unicorn/prefer-await -- only marks the rejection as handled
    readyPromise.catch(() => { /* reported by the data adapter */ })
    this.collections.set(options.name, {
      collection: collection as unknown as Collection<ItemType, IdType, any>,
      options,
      readyPromise,
      syncPaused: true, // always start paused as the autostart will start it
      syncListeners,
    })

    if (this.options.autostart) {
      this.startSync(options.name)
        // eslint-disable-next-line unicorn/prefer-await -- addCollection is synchronous
        .catch((error: Error) => {
          if (!this.options.onError) return
          this.options.onError(this.getCollectionProperties(options.name).options, error)
        })
    }
  }

  /**
   * Tracks remote write notifications without retaining or scanning their item payloads.
   * @param collectionName - The collection receiving the writes.
   * @param id - The ID of the remote item.
   * @param types - The notifications the write can produce.
   */
  protected addRemoteChanges(collectionName: string, id: IdType, ...types: Change['type'][]) {
    let collectionChanges = this.remoteChanges.get(collectionName)
    if (!collectionChanges) {
      collectionChanges = new Map()
      this.remoteChanges.set(collectionName, collectionChanges)
    }
    let pendingTypes = collectionChanges.get(id)
    if (!pendingTypes) {
      pendingTypes = new Set()
      collectionChanges.set(id, pendingTypes)
    }
    for (const type of types) pendingTypes.add(type)
  }

  /**
   * Tracks a remote write that inserts the item or, if it exists already, updates it.
   * @param collectionName - The collection receiving the write.
   * @param id - The ID of the remote item.
   * @param written - The object handed to the collection, which its `changed` event passes on.
   */
  protected addRemoteWrite(collectionName: string, id: IdType, written: object) {
    this.addRemoteChanges(collectionName, id, 'insert')
    this.remoteUpdates.add(written)
  }

  protected flushScheduledPushes() {
    this.scheduledPushes.forEach((name) => {
      // eslint-disable-next-line unicorn/prefer-await -- flushScheduledPushes is synchronous
      this.pushChanges(name).catch(() => { /* error handler is called in sync */ })
    })
    this.scheduledPushes.clear()
  }

  protected schedulePush(name: string) {
    if (!this.isLeading.peek()) return
    this.scheduledPushes.add(name)
    this.debouncedFlush()
  }

  /**
   * Setup all collections to be synced with remote changes
   * and enable automatic pushing changes to the remote source.
   */
  public async startAll() {
    await Promise.all(Array.from(this.collections.keys(), id =>
      this.startSync(id)))
  }

  /**
   * Setup a collection to be synced with remote changes
   * and enable automatic pushing changes to the remote source.
   * @param name Name of the collection
   */
  public async startSync(name: string) {
    const collectionParameters = this.getCollectionProperties(name)
    if (!collectionParameters.syncPaused) return // already started

    this.collections.set(name, { ...collectionParameters, syncPaused: false })
    // only the leading sync manager pushes and listens for remote changes
    if (!this.isLeading.peek()) return

    this.schedulePush(name) // push changes that were made while paused
    try {
      await this.listenForRemoteChanges(name)
    } catch (error) {
      const current = this.collections.get(name)
      if (current) this.collections.set(name, { ...current, syncPaused: true })
      throw error
    }
  }

  /**
   * Syncs a collection with data that `registerRemoteChange` passed instead of pulling.
   * @param name Name of the collection
   * @param data The data received
   */
  protected async syncWithReceivedData(name: string, data: LoadResponse<ItemType>) {
    await this.getSyncQueue(name).add(async () => {
      const syncTime = Date.now()
      const syncId = await this.syncOperations.insert({
        start: syncTime,
        collectionName: name,
        instanceId: this.instanceId,
        status: 'active',
      })
      try {
        await this.syncWithData(name, data)
        if (this.isDisposed) return
        await this.removeFinishedSyncOperations(name, syncId, syncTime)

        // update sync operation status to done after everthing was finished
        await this.syncOperations.updateOne({ id: syncId }, {
          $set: { status: 'done', end: Date.now() },
        })
      } catch (error) {
        const syncError = error as Error
        if (this.options.onError) {
          this.options.onError(this.getCollectionProperties(name).options, syncError)
        }
        await this.syncOperations.updateOne({ id: syncId }, {
          $set: {
            status: 'error',
            end: Date.now(),
            error: syncError.stack || syncError.message,
          },
        })
        throw error
      }
    })
  }

  /**
   * Removes the sync operations of a collection that a finished sync replaces. Requests of other
   * instances are left to the instance that made them.
   * @param name Name of the collection
   * @param syncId The id of the finished sync operation, which is kept
   * @param syncTime The time the finished sync started
   */
  protected async removeFinishedSyncOperations(name: string, syncId: string, syncTime: number) {
    await this.syncOperations.removeMany({
      id: { $ne: syncId },
      collectionName: name,
      $or: [
        { end: { $lte: syncTime }, status: { $in: ['done', 'error'] } },
        { status: 'active' },
      ],
    })
  }

  /**
   * Pauses the sync process for all collections.
   * This means that the collections will not be synced with remote changes
   * and changes will not automatically be pushed to the remote source.
   */
  public async pauseAll() {
    await Promise.all(Array.from(this.collections.keys(), id =>
      this.pauseSync(id)))
  }

  /**
   * Pauses the sync process for a collection.
   * This means that the collection will not be synced with remote changes
   * and changes will not automatically be pushed to the remote source.
   * @param name Name of the collection
   */
  public async pauseSync(name: string) {
    const collectionParameters = this.getCollectionProperties(name)
    if (collectionParameters.syncPaused) return // already paused
    this.listeningCollections.delete(name)
    if (collectionParameters.cleanupFunction) await collectionParameters.cleanupFunction()
    this.collections.set(name, {
      ...collectionParameters,
      cleanupFunction: undefined,
      syncPaused: true,
    })
  }

  /**
   * Starts the sync process for all collections
   */
  public async syncAll() {
    if (this.isDisposed) throw new Error('SyncManager is disposed')
    const errors: { id: string, error: Error }[] = []
    await Promise.all(Array.from(this.collections.keys(), id =>
      // eslint-disable-next-line unicorn/prefer-await -- collects the error per collection
      this.sync(id).catch((error: Error) => {
        errors.push({ id, error })
      })))
    if (errors.length > 0) throw new Error(`Error while syncing collections:\n${errors.map(error => `${error.id}: ${error.error.message}`).join('\n\n')}`)
  }

  /**
   * Checks if a collection is currently beeing synced
   * ⚡️ this function is reactive!
   * @param [name] Name of the collection. If not provided, it will check if any collection is currently beeing synced.
   * @param [async] If true, it will check for active syncs in the database. This is useful if you have multiple instances of the application running.
   * @returns True if the collection is currently beeing synced, false otherwise. If async is true, it will return a promise that resolves to true or false.
   */
  public isSyncing(
    name: string | undefined,
    // eslint-disable-next-line unicorn/consistent-boolean-name -- documented public parameter name
    async: true,
  ): Promise<boolean>

  public isSyncing(
    name?: string,
    // eslint-disable-next-line unicorn/consistent-boolean-name -- documented public parameter name
    async?: false,
  ): boolean

  public isSyncing<Async extends boolean = false>(
    name?: string,
    async?: Async,
  ): Promise<boolean> | boolean {
    const itemOrPromise = this.syncOperations.findOne({
      ...(name && { collectionName: name }),
      status: 'active',
    }, { fields: { status: 1 }, async })
    return itemOrPromise instanceof Promise
      ? itemOrPromise
        // eslint-disable-next-line unicorn/prefer-await -- answers synchronously unless async is set
        .then(item => item != null)
      : (itemOrPromise != null)
  }

  /**
   * Checks if the sync manager is ready to sync.
   * @returns A promise that resolves when the sync manager is ready to sync.
   */
  public async isReady() {
    await this.collectionsReady
  }

  /**
   * Starts the sync process for a collection
   * @param name Name of the collection
   * @param options Options for the sync process.
   * @param options.force If true, the sync process will be started even if there are no changes and onlyWithChanges is true.
   * @param options.onlyWithChanges If true, the sync process will only be started if there are changes.
   */
  public async sync(name: string, options: { force?: boolean, onlyWithChanges?: boolean } = {}) {
    if (this.isDisposed) throw new Error('SyncManager is disposed')
    await this.isReady()
    const { options: collectionOptions, readyPromise } = this.getCollectionProperties(name)
    await readyPromise
    if (!this.isLeading.peek()) {
      await this.requestSync(name, options.onlyWithChanges)
      return
    }

    const hasActiveSyncs = await this.syncOperations.find({
      collectionName: name,
      instanceId: this.instanceId,
      status: 'active',
    }, {
      reactive: false,
      async: true,
    }).count() > 0
    const syncTime = Date.now()
    let syncId: string | null = null

    // schedule for next tick to allow other tasks to run first
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
    const doSync = async () => {
      const lastFinishedSync = await this.syncOperations.findOne({
        collectionName: name,
        status: 'done',
      }, {
        sort: { end: -1 },
        reactive: false,
        async: true,
      })
      if (options?.onlyWithChanges) {
        const currentChanges = await this.changes.find({
          collectionName: name,
          time: { $lte: syncTime },
        }, {
          sort: { time: 1 },
          reactive: false,
          async: true,
        }).count()
        if (currentChanges === 0) return
      }

      if (!hasActiveSyncs) {
        syncId = await this.syncOperations.insert({
          start: syncTime,
          collectionName: name,
          instanceId: this.instanceId,
          status: 'active',
        })
      }
      const data = await this.options.pull(collectionOptions, {
        lastFinishedSyncStart: lastFinishedSync?.start,
        lastFinishedSyncEnd: lastFinishedSync?.end,
      })

      await this.syncWithData(name, data)
    }

    try {
      await (options?.force ? doSync() : this.getSyncQueue(name).add(doSync))
    } catch (error) {
      const syncError = error as Error
      if (syncId != null) {
        if (this.options.onError) this.options.onError(collectionOptions, syncError)
        await this.syncOperations.updateOne({ id: syncId }, {
          $set: { status: 'error', end: Date.now(), error: syncError.stack || syncError.message },
        })
      }
      throw error
    }

    if (syncId == null) {
      return
    }

    await this.removeFinishedSyncOperations(name, syncId, syncTime)

    // update sync operation status to done after everthing was finished
    await this.syncOperations.updateOne({ id: syncId }, {
      $set: { status: 'done', end: Date.now() },
    })
  }

  /**
   * Starts the push process for a collection (sync process but only if there are changes)
   * @param name Name of the collection
   */
  public async pushChanges(name: string) {
    await this.sync(name, {
      onlyWithChanges: true,
    })
  }

  protected async syncWithData(
    name: string,
    data: LoadResponse<ItemType>,
  ) {
    if (this.isDisposed) return
    const { collection, options: collectionOptions } = this.getCollectionProperties(name)

    const syncTime = Date.now()

    const lastFinishedSync = await this.syncOperations.findOne({
      collectionName: name,
      status: 'done',
    }, {
      sort: { end: -1 },
      reactive: false,
      async: true,
    })
    const lastSnapshot = await this.snapshots.findOne({
      collectionName: name,
    } as Selector<Snapshot<any>>, {
      sort: { time: -1 },
      reactive: false,
      async: true,
    })
    const currentChanges = await this.changes.find({
      collectionName: name,
      time: { $lte: syncTime },
    }, {
      sort: { time: 1 },
      reactive: false,
      async: true,
    }).fetch()

    // a delta can only be applied on top of a snapshot, so without one we start from a full pull
    const syncData = lastSnapshot == null && data.changes != null
      ? await this.options.pull(collectionOptions, {})
      : data

    const snapshot = await sync<ItemType, ItemType['id']>({
      changes: currentChanges,
      lastSnapshot: lastSnapshot?.items,
      data: syncData,
      pull: () => this.options.pull(collectionOptions, {
        lastFinishedSyncStart: lastFinishedSync?.start,
        lastFinishedSyncEnd: lastFinishedSync?.end,
      }),
      push: changes => this.options.push(collectionOptions, {
        changes,
        rawChanges: currentChanges,
      }),
      pendingChanges: () => this.changes.find({
        collectionName: name,
        id: { $nin: currentChanges.map(change => change.id) },
      }, {
        sort: { time: 1 },
        reactive: false,
        async: true,
      }).fetch(),
      insert: async (item) => {
        this.addRemoteWrite(name, item.id, item)

        // replace the item
        await collection.replaceOne({ id: item.id } as Selector<any>, item, { upsert: true })
      },
      update: async (itemId, modifier) => {
        this.addRemoteWrite(name, itemId, modifier.$set ?? modifier)

        await collection.updateOne({ id: itemId } as Selector<any>, {
          ...modifier,
          $setOnInsert: { id: itemId } as Partial<ItemType>,
        }, { upsert: true })
      },
      remove: async (itemId) => {
        const isItemExists = await collection.find({
          id: itemId,
        } as Selector<any>, { reactive: false, async: true }).count() > 0
        if (!isItemExists) return
        this.addRemoteChanges(name, itemId, 'remove')
        await collection.removeOne({ id: itemId } as Selector<any>)
      },
      batch: async (fn) => {
        return collection.batch(async () => {
          await fn()
        })
      },
      exclusive: this.options.coordinator?.exclusive,
    })

    if (this.isDisposed) return

    // clean up old snapshots
    await this.snapshots.removeMany({
      collectionName: name,
      time: { $lte: syncTime },
    } as Selector<any>)

    // clean up processed changes
    await this.changes.removeMany({
      collectionName: name,
      id: { $in: currentChanges.map(c => c.id) },
    })

    // insert new snapshot
    await this.snapshots.insert({
      time: syncTime,
      collectionName: name,
      items: snapshot,
    })

    // delay sync operation update to next tick to allow other tasks to run first
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })

    const exclusive = this.options.coordinator?.exclusive
      ?? (<T>(callback: () => Promise<T>) => callback())
    // other instances must not record changes between checking for them and applying the snapshot
    const hasChanges = await exclusive(async () => {
      const hasPendingChanges = await this.changes.find({
        collectionName: name,
      }, { reactive: false, async: true }).count() > 0
      if (hasPendingChanges) return true

      // if there are no unsynced changes apply the last snapshot
      // to make sure that collection and snapshot are in sync

      const currentItems = await collection.find({}, { reactive: false, async: true }).fetch()
      const currentItemsById = new Map(currentItems.map(item => [serializeValue(item.id), item]))
      const snapshotIds = new Set(snapshot.map(item => serializeValue(item.id)))

      // A write costs a round trip to the storage, so only the items that differ are written. A
      // transform can hide a difference from us, so its collections are written completely.
      const { transform, transformAll } = collection['options']
      const itemsToWrite = transform || transformAll
        ? snapshot
        : snapshot.filter(item => !isEqual(currentItemsById.get(serializeValue(item.id)), item))
      const nonExistingItemIds = currentItems
        .map(item => item.id as IdType)
        .filter(id => !snapshotIds.has(serializeValue(id)))
      if (itemsToWrite.length === 0 && nonExistingItemIds.length === 0) return false

      await collection.batch(async () => {
        // update the items that are in the snapshot
        await Promise.all(itemsToWrite.map(async (item) => {
          this.addRemoteWrite(name, item.id, item)

          // replace the item
          await collection.replaceOne({ id: item.id } as Selector<any>, item, { upsert: true })
        }))

        // remove all items that are not in the snapshot
        await Promise.all(nonExistingItemIds.map(async (id) => {
          this.addRemoteChanges(name, id, 'remove')
          await collection.removeOne({ id } as Selector<any>)
        }))
      })
      return false
    })

    if (hasChanges) {
      // check if there are unsynced changes to push
      // and sync again if there are any
      await this.sync(name, {
        force: true,
        onlyWithChanges: true,
      })
    }
  }
}
