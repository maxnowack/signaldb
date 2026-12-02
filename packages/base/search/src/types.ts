import type { BaseItem, Collection, FieldSpecifier } from '@signaldb/core'

/**
 * Connects a search library to SignalDB. Every member may answer synchronously or return a
 * promise; calls are made one at a time, in the order the changes happened.
 * @template T - The type of the items the collection stores.
 * @template I - The type of the items' `id`.
 */
export interface SearchAdapter<T extends BaseItem<I> = BaseItem, I = any> {
  /**
   * Indexes an item under its `id`. Items from the initial build carry only the fields the
   * plugin's `fields` option projects them to, items from writes are complete.
   */
  add(item: T): void | Promise<void>,
  /**
  Removes an id from the index. An id that is not indexed is ignored.
   */
  remove(id: I): void | Promise<void>,
  /**
   * Returns the ids of the items matching `term`, most relevant first, at most `limit` of them.
   */
  search(term: string, options: { limit: number }): I[] | Promise<I[]>,
  /**
  Removes every entry from the index; called before a rebuild.
   */
  clear(): void | Promise<void>,
  /**
   * Restores a saved index. Resolve to `true` when one was restored, which replaces the initial
   * build, or to `false` to build the index from the collection.
   */
  load?(): boolean | Promise<boolean>,
  /**
  Saves the index, so that `load` can restore it next time. Called debounced after changes.
   */
  save?(): void | Promise<void>,
}

/**
 * Options of the `search` plugin.
 * @template T - The type of the items the collection stores.
 * @template I - The type of the items' `id`.
 */
export interface SearchPluginOptions<T extends BaseItem<I> = BaseItem, I = any> {
  /**
  The search library to keep in sync with the collection.
   */
  adapter: SearchAdapter<T, I>,
  /**
   * The fields the initial build reads, as a projection (`{ title: 1, body: 1 }`). Reading only
   * the searched fields keeps the build cheap, above all across the worker boundary of a
   * `WorkerDataAdapter`. Default: every field.
   */
  fields?: FieldSpecifier<T>,
  /**
  How many results a search returns when it does not pass `limit` (default: `20`).
   */
  limit?: number,
  /**
   * How many items the initial build indexes before it yields to the event loop, so that a large
   * collection does not block input while it is indexed (default: `1000`).
   */
  chunkSize?: number,
  /**
  How long to wait after the last change before `adapter.save` is called, in ms (default: `1000`).
   */
  saveDelay?: number,
  /**
  Receives errors from the adapter. Without it, they are logged with `console.error`.
   */
  onError?: (error: Error) => void,
}

/**
 * Options of a single search.
 * @template Async - Whether the search is read with `await` instead of reactively.
 */
export interface SearchOptions<Async extends boolean = false> {
  /**
  The maximum number of results (default: the plugin's `limit`).
   */
  limit?: number,
  /**
  Read the result with `await` instead of reactively, outside of a reactive scope.
   */
  async?: Async,
}

/**
 * The result of a search, read like a `Cursor`.
 * @template U - The type of the items as the collection returns them.
 * @template Async - Whether the result is read with `await`.
 */
export interface SearchCursor<U, Async extends boolean = false> {
  /**
   * Returns the matching items, most relevant first. While the index is being built or the search
   * has not been answered yet, a reactive read returns an empty list; `isLoading()` tells the two
   * apart.
   * ⚡️ this function is reactive!
   */
  fetch(): Async extends true ? Promise<U[]> : U[],
  /**
   * Returns the number of matching items.
   * ⚡️ this function is reactive!
   */
  count(): Async extends true ? Promise<number> : number,
  /**
   * Returns whether the result is still being determined: the index is being built, the search
   * library has not answered yet, or the matching items have not been read yet.
   * ⚡️ this function is reactive!
   */
  isLoading(): boolean,
}

type AnyCollection = Collection<any, any, any, any>
type ItemOf<C> = C extends Collection<any, any, any, infer U> ? U : never

/**
 * The methods the `search` plugin adds to a collection.
 */
export interface SearchMethods {
  /**
   * Searches the collection.
   * ⚡️ this function is reactive!
   */
  search<C extends AnyCollection>(
    this: C,
    term: string,
    options?: SearchOptions<false>,
  ): SearchCursor<ItemOf<C>, false>,
  search<C extends AnyCollection>(
    this: C,
    term: string,
    options: SearchOptions<true>,
  ): SearchCursor<ItemOf<C>, true>,
  /**
   * Clears the index and builds it again from the collection, e.g. after the data changed in a
   * way the collection's events do not report (another tab, a reload from storage).
   */
  rebuildSearchIndex(): Promise<void>,
}
