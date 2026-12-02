import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Collection, WorkerDataAdapter, WorkerDataAdapterHost } from '../src'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'

/**
 * Connects a real worker host to a collection with controllable storage setup.
 * @returns The collection and its storage setup controls.
 */
function createPendingCollection() {
  const setup = Promise.withResolvers<void>()
  const storage = memoryStorageAdapter([])
  const prepare = vi.spyOn(storage, 'setup').mockReturnValue(setup.promise)
  const { port1, port2 } = new MessageChannel()
  port1.start()
  port2.start()
  new WorkerDataAdapterHost(port1, { storage: () => storage })
  const collection = new Collection('items', new WorkerDataAdapter(port2, {}))
  onTestFinished(async () => {
    setup.resolve()
    await collection.dispose()
    port1.close()
    port2.close()
  })
  return { setup, prepare, collection }
}

describe('worker collection registration readiness', () => {
  it('waits for registration before reporting readiness', async () => {
    const { setup, prepare, collection } = createPendingCollection()
    let isReady = false
    const ready = collection.ready()
    void ready.then(() => {
      isReady = true
    })
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce())
    expect(isReady).toBe(false)
    setup.resolve()
    await ready
    expect(isReady).toBe(true)
  })

  it('rejects readiness when setup fails and still permits disposal', async () => {
    const { setup, prepare, collection } = createPendingCollection()
    const ready = collection.ready()
    const outcome = Promise.allSettled([ready])
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce())
    setup.reject(new Error('setup failed'))
    expect(await outcome).toEqual([{
      status: 'rejected',
      reason: expect.objectContaining({ message: 'setup failed' }),
    }])
  })
})
