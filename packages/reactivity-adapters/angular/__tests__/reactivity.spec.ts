import { vi, describe, it, expect } from 'vitest'
import type { Watch, WatchCleanupFn } from '@angular/core/primitives/signals'
import { createWatch } from '@angular/core/primitives/signals'
import type { EnvironmentInjector } from '@angular/core'
import {
  computed,
  createEnvironmentInjector,
  effect as angularEffect,
  Injector,
  signal,
  untracked,
  ɵChangeDetectionScheduler as ChangeDetectionScheduler,
  ɵEffectScheduler as EffectScheduler,
  ɵINJECTOR_SCOPE as INJECTOR_SCOPE,
} from '@angular/core'
import { Collection } from '@signaldb/core'
import angularReactivityAdapter, { effect } from '../src'

/**
 * Creates a root injector that lets Angular's `effect` run outside of an application.
 * @returns The injector and a function that runs the pending effects.
 */
function createEffectEnvironment() {
  const injector = createEnvironmentInjector([
    { provide: INJECTOR_SCOPE, useValue: 'root' },
    { provide: ChangeDetectionScheduler, useValue: { notify: () => {}, runningTick: false } },
  ], Injector.NULL as EnvironmentInjector)
  return {
    injector,
    flush: () => injector.get(EffectScheduler).flush(),
  }
}

/**
 * Counts the observers of a collection that are alive.
 * @param collection - The collection to watch.
 * @returns A function that returns the number of live observers.
 */
function countObservers(collection: Collection<any>) {
  let count = 0
  collection.on('observer.created', () => {
    count += 1
  })
  collection.on('observer.disposed', () => {
    count -= 1
  })
  return () => count
}

/**
 * Waits until pending timers and microtasks have run.
 * @returns A promise that resolves afterwards.
 */
function tick() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

// borrowed from https://github.com/angular/angular/blob/80f472f9f4c09af33f41f7e8dd656eff0b74d03f/packages/core/test/signals/effect_util.ts
const queue = new Set<Watch>()
/**
 * Creates and runs a watch effect.
 * @param effectFunction - The effect function to run.
 */
function testingEffect(
  effectFunction: (onCleanup: (cleanupFunction: WatchCleanupFn) => void) => void,
): void {
  const w = createWatch(effectFunction, queue.add.bind(queue), true)

  // Effects start dirty.
  w.notify()
}
/**
 * Flushes and runs all queued effects.
 */
function flushEffects(): void {
  for (const watch of queue) {
    queue.delete(watch)
    watch.cleanup()
    watch.run()
  }
}

describe('angular', () => {
  it('should be reactive with angular signals', async () => {
    const collection = new Collection({ reactivity: angularReactivityAdapter })
    const callback = vi.fn()
    const cleanup = vi.fn()

    testingEffect((onCleanup) => {
      const cursor = collection.find({ name: 'John' })
      callback(cursor.count())
      cleanup.mockImplementation(() => cursor.cleanup())
      onCleanup(() => cleanup())
    })
    flushEffects()
    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenLastCalledWith(0)
    await collection.insert({ id: '1', name: 'John' })
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
    flushEffects()
    expect(callback).toHaveBeenCalledTimes(2)
    expect(callback).toHaveBeenLastCalledWith(1)
  })

  it('should report whether it is called from a reactive context', () => {
    const isInScope = () => angularReactivityAdapter.isInScope?.()
    let inEffect: boolean | undefined

    testingEffect(() => {
      inEffect = isInScope()
    })
    flushEffects()

    expect(isInScope()).toBe(false)
    expect(computed(() => isInScope())()).toBe(true)
    expect(computed(() => untracked(() => isInScope()))()).toBe(false)
    expect(inEffect).toBe(true)
  })

  it('should not register a dependency for a query outside of a reactive context', async () => {
    const collection = new Collection({ reactivity: angularReactivityAdapter })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const cursor = collection.find({ name: 'John' })
    expect(cursor.count()).toBe(0)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('outside of a reactive scope'))
    warn.mockRestore()

    const count = computed(() => collection.find({ name: 'John' }).count())
    expect(count()).toBe(0)
    await collection.insert({ id: '1', name: 'John' })
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
    expect(count()).toBe(1)
  })

  it('should clean up queries run in the effect wrapper when it reruns and when it is destroyed', async () => {
    const { injector, flush } = createEffectEnvironment()
    const collection = new Collection({ reactivity: angularReactivityAdapter })
    const observers = countObservers(collection)
    const callback = vi.fn()
    const firstCleanup = vi.fn()
    const secondCleanup = vi.fn()

    const reference = effect((onCleanup) => {
      callback(collection.find({ name: 'John' }).count())
      onCleanup(firstCleanup)
      onCleanup(secondCleanup)
    }, { injector })
    flush()
    expect(callback).toHaveBeenLastCalledWith(0)
    expect(observers()).toBe(1)

    await collection.insert({ id: '1', name: 'John' })
    await tick()
    flush()
    await tick()
    expect(callback).toHaveBeenLastCalledWith(1)
    expect(firstCleanup).toHaveBeenCalledTimes(1)
    expect(secondCleanup).toHaveBeenCalledTimes(1)
    expect(observers()).toBe(1)

    reference.destroy()
    await tick()
    expect(firstCleanup).toHaveBeenCalledTimes(2)
    expect(secondCleanup).toHaveBeenCalledTimes(2)
    expect(observers()).toBe(0)
  })

  it('should leave queries of a computed read by the effect wrapper to the computed', async () => {
    const { injector, flush } = createEffectEnvironment()
    const collection = new Collection({ reactivity: angularReactivityAdapter })
    const trigger = signal(0)
    const count = computed(() => collection.find({ name: 'John' }).count())
    const callback = vi.fn()

    const reference = effect(() => {
      trigger()
      callback(count())
    }, { injector })
    flush()
    trigger.set(1)
    flush()
    await tick()

    await collection.insert({ id: '1', name: 'John' })
    await tick()
    flush()
    expect(callback).toHaveBeenLastCalledWith(1)
    reference.destroy()
  })

  it('should not clean up queries run in a plain Angular effect', async () => {
    const { injector, flush } = createEffectEnvironment()
    const collection = new Collection({ reactivity: angularReactivityAdapter })
    const observers = countObservers(collection)

    const reference = angularEffect(() => {
      collection.find({ name: 'John' }).count()
    }, { injector })
    flush()
    reference.destroy()
    await tick()
    expect(observers()).toBe(1)
  })
})
