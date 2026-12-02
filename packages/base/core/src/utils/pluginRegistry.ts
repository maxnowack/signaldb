import type ReactivityAdapter from '../types/ReactivityAdapter'

/**
 * What a collection hands to the plugins installed on it.
 */
export interface CollectionPluginContext {
  /**
  The collection's reactivity adapter, for plugins that offer reactive methods of their own.
   */
  reactivity?: ReactivityAdapter,
}

/**
 * Per-collection state shared between `Collection` and `withPlugins`, kept out of the class so
 * that installing plugins does not need any public member on `Collection`.
 */
const pluginRegistry = {
  reactivity: new WeakMap<object, ReactivityAdapter>(),
  disposers: new WeakMap<object, (() => void | Promise<void>)[]>(),
}

export default pluginRegistry
