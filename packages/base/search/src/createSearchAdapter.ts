import type { BaseItem } from '@signaldb/core'
import type { SearchAdapter } from './types'

/**
 * Creates a search adapter that connects a search library to the `search` plugin.
 * @example
 * ```ts
 * const miniSearch = new MiniSearch({ fields: ['title', 'body'] })
 * const searchAdapter = createSearchAdapter({
 *   add: post => miniSearch.add(post),
 *   remove: id => miniSearch.has(id) && miniSearch.discard(id),
 *   search: (term, { limit }) => miniSearch.search(term).slice(0, limit).map(result => result.id),
 *   clear: () => miniSearch.removeAll(),
 * })
 * ```
 * @template T - The type of the items the collection stores.
 * @template I - The type of the items' `id`.
 * @param definition - The adapter's members.
 * @returns The search adapter.
 */
export default function createSearchAdapter<T extends BaseItem<I> = BaseItem, I = any>(
  definition: SearchAdapter<T, I>,
): SearchAdapter<T, I> {
  return definition
}
