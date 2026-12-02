import type { CreateEffectOptions, EffectCleanupRegisterFn, EffectRef } from '@angular/core'
import {
  assertNotInReactiveContext,
  effect as angularEffect,
  signal,
  untracked,
} from '@angular/core'
import { getActiveConsumer } from '@angular/core/primitives/signals'
import { createReactivityAdapter } from '@signaldb/core'

type CleanupScope = {
  consumer: ReturnType<typeof getActiveConsumer>,
  register: (cleanup: () => void) => void,
}

const cleanupScopes: CleanupScope[] = []

/**
 * Checks whether the caller runs inside an Angular reactive context, such as an
 * `effect`, a `computed` or a template.
 * @returns `true` if a reactive context is active, otherwise `false`.
 */
function isInScope() {
  try {
    assertNotInReactiveContext(isInScope)
    return false
  } catch {
    return true
  }
}

/**
 * Drop-in replacement for Angular's `effect` that cleans up the SignalDB queries run in it
 * automatically, before the effect runs again and when it is destroyed. Angular's `effect`
 * gives SignalDB no way to do that, so queries run in it need a manual `cursor.cleanup()`.
 * Queries run in a `computed` or a template still need it.
 * @param effectFunction - The effect to run. It receives an `onCleanup` function that can be
 * called any number of times, on every Angular version.
 * @param options - The options passed on to Angular's `effect`.
 * @returns The `EffectRef` of the created effect.
 */
export function effect(
  effectFunction: (onCleanup: EffectCleanupRegisterFn) => void,
  options?: CreateEffectOptions,
): EffectRef {
  return angularEffect((onCleanup) => {
    const cleanups: (() => void)[] = []
    onCleanup(() => {
      for (const cleanup of cleanups) cleanup()
    })
    const register = (cleanup: () => void) => {
      cleanups.push(cleanup)
    }
    cleanupScopes.push({ consumer: getActiveConsumer(), register })
    try {
      effectFunction(register)
    } finally {
      cleanupScopes.pop()
    }
  }, options)
}

const angularReactivityAdapter = createReactivityAdapter({
  create: () => {
    const dependency = signal(0)
    return {
      depend: () => {
        dependency()
      },
      notify: () => {
        dependency.set(untracked(() => dependency() + 1))
      },
    }
  },
  isInScope,
  onDispose: (callback) => {
    // A query in a `computed` read by the effect belongs to the `computed`, which may outlive
    // this run of the effect, so only queries run by the effect itself are cleaned up with it.
    const scope = cleanupScopes.at(-1)
    if (!scope || scope.consumer !== getActiveConsumer()) return
    scope.register(callback)
  },
})

export default angularReactivityAdapter
