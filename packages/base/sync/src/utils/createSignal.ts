import type { ReactivityAdapter } from '@signaldb/core'

/**
 * Creates a value that registers a dependency when read inside a reactive scope and notifies
 * it when it changes.
 * @param reactivity - The reactivity adapter, if any.
 * @param initialValue - The initial value.
 * @returns An object to read the value reactively, read it without a dependency, and set it.
 */
export default function createSignal<T>(
  reactivity: ReactivityAdapter | undefined,
  initialValue: T,
) {
  let value = initialValue
  const dependency = reactivity?.create()
  return {
    get() {
      if (dependency && (!reactivity?.isInScope || reactivity.isInScope())) dependency.depend()
      return value
    },
    peek() {
      return value
    },
    set(newValue: T) {
      if (Object.is(value, newValue)) return
      value = newValue
      dependency?.notify()
    },
  }
}
