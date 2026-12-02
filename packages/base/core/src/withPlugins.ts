import type Collection from './Collection'
import type { CollectionPluginContext } from './utils/pluginRegistry'
import pluginRegistry from './utils/pluginRegistry'

export type { CollectionPluginContext } from './utils/pluginRegistry'

/**
 * What a plugin returns once it is installed on a collection.
 * @template Methods - The methods the plugin adds to the collection.
 */
export interface CollectionPluginInstance<Methods extends object> {
  /**
   * The methods to add to the collection. A method that needs the collection's item type
   * declares it through a `this` parameter, e.g.
   * `search<C extends Collection<any, any, any, any>>(this: C, term: string)`.
   */
  methods: Methods,
  /**
  Called when the collection is disposed, before its data adapter is.
   */
  dispose?: () => void | Promise<void>,
}

/**
 * A plugin that adds methods to a collection. It is called once per collection by `withPlugins`.
 * @template Methods - The methods the plugin adds to the collection.
 */
export type CollectionPlugin<Methods extends object> = (
  collection: Collection<any, any, any, any>,
  context: CollectionPluginContext,
) => CollectionPluginInstance<Methods>

type UnionToIntersection<U> = (U extends unknown ? (value: U) => void : never) extends (
  (value: infer I) => void
) ? I : never

/**
 * Installs plugins on a collection and returns the same collection, typed with the methods the
 * plugins added. Use the returned value: it is the collection you passed in, but only its type
 * knows about the new methods.
 * @example
 * ```ts
 * const Posts = withPlugins(
 *   new Collection<Post>('posts', dataAdapter, { reactivity }),
 *   search({ adapter: searchAdapter, fields: { title: 1 } }),
 * )
 * Posts.search('offline').fetch()
 * ```
 * @template C - The type of the collection.
 * @template Methods - The methods of each plugin, in order.
 * @param collection - The collection to install the plugins on.
 * @param plugins - The plugins to install, in order.
 * @returns The collection, typed with the plugins' methods.
 * @throws {Error} If a plugin adds a method the collection already has, either as one of its own
 * members or from a plugin installed before.
 */
export default function withPlugins<
  C extends Collection<any, any, any, any>,
  Methods extends object[],
>(
  collection: C,
  ...plugins: { [K in keyof Methods]: CollectionPlugin<Methods[K]> }
): C & UnionToIntersection<Methods[number]> {
  const context: CollectionPluginContext = { reactivity: pluginRegistry.reactivity.get(collection) }
  for (const plugin of plugins) {
    const { methods, dispose } = plugin(collection, context)
    const names = Object.keys(methods)
    const conflict = names.find(name => Reflect.has(collection, name))
    if (conflict != null) {
      void dispose?.()
      throw new Error(`A plugin tried to add '${conflict}' to collection '${collection.name}', which already has a member of that name`)
    }
    for (const name of names) {
      Object.defineProperty(collection, name, {
        value: methods[name as keyof typeof methods],
        configurable: true,
        enumerable: false,
        writable: false,
      })
    }
    if (!dispose) continue
    const disposers = pluginRegistry.disposers.get(collection) ?? []
    disposers.push(dispose)
    pluginRegistry.disposers.set(collection, disposers)
  }
  return collection as C & UnionToIntersection<Methods[number]>
}
