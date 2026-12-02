import { describe, it, expect, beforeEach, vi, beforeAll, afterAll } from 'vitest'
import WorkerDataAdapterHost from '../src/WorkerDataAdapterHost'
import queryId from '../src/utils/queryId'
import memoryStorageAdapter from './helpers/memoryStorageAdapter'

interface TestItem {
  id: string,
  name?: string,
  age?: number,
  status?: string,
  value?: number,
}

type WorkerHostMessage = {
  id: string,
  workerId: string,
  type: string,
  data: unknown,
  error: unknown,
}

class MockWorkerContext {
  private handler: ((event: MessageEvent) => void) | null = null

  responses: WorkerHostMessage[] = []
  postMessage = vi.fn((payload: WorkerHostMessage) => {
    this.responses.push(payload)
  })

  addEventListener(type: 'message', listener: (event: MessageEvent) => any) {
    if (type !== 'message') return
    this.handler = listener
  }

  emit(data: unknown) {
    this.handler?.({ data } as MessageEvent)
  }

  clearResponses() {
    this.responses = []
    this.postMessage.mockClear()
  }

  getResponse(id: string) {
    return this.responses.find(r => r.id === id)
  }

  getQueryUpdates(collectionName: string) {
    return this.responses.filter(r =>
      r.type === 'queryUpdate'
      && (r.data as any)?.collectionName === collectionName,
    )
  }
}

describe('WorkerDataAdapterHost', () => {
  beforeAll(() => {
    vi.stubGlobal('addEventListener', () => {})
    vi.stubGlobal('postMessage', () => {})
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  let context: MockWorkerContext
  let host: WorkerDataAdapterHost<TestItem>
  let storageAdapters: Map<string, ReturnType<typeof memoryStorageAdapter<TestItem>>>

  beforeEach(() => {
    context = new MockWorkerContext()
    storageAdapters = new Map()
    host = new WorkerDataAdapterHost(context, {
      id: 'test-host',
      storage: (name) => {
        if (!storageAdapters.has(name)) {
          storageAdapters.set(name, memoryStorageAdapter<TestItem>([]))
        }
        return storageAdapters.get(name) as ReturnType<typeof memoryStorageAdapter<TestItem>>
      },
    })
  })

  /**
   * Sends a worker request and returns the generated message id.
   * @param method - Worker method to invoke.
   * @param args - Arguments forwarded to the host handler.
   * @returns Generated request id.
   */
  async function sendRequest(method: string, args: unknown[]) {
    const id = Math.random().toString(36).slice(2)
    await (host as any).handleMessage('test-host', id, method, args)
    return id
  }

  /**
   * Waits for the worker context to send a response.
   * @param id - Request identifier returned by sendRequest.
   * @returns The matching response payload.
   */
  async function waitForResponse(id: string) {
    await vi.waitFor(() => context.getResponse(id) != null, { timeout: 5000 })
    return context.getResponse(id)
  }

  describe('Initialization and Configuration', () => {
    it('sends ready message on construction', () => {
      expect(context.responses[0]).toEqual({
        id: 'ready',
        workerId: 'test-host',
        type: 'ready',
        data: null,
        error: null,
      })
    })

    it('uses default id when not provided', () => {
      const newContext = new MockWorkerContext()
      const newHost = new WorkerDataAdapterHost(newContext, {
        storage: () => memoryStorageAdapter<TestItem>(),
      })
      expect(newHost).toBeDefined()
      expect(newContext.responses[0].workerId).toBe('default-worker-data-adapter')
    })

    it('calls custom error handler when provided', async () => {
      const errorHandler = vi.fn()
      const newContext = new MockWorkerContext()
      new WorkerDataAdapterHost(newContext, {
        id: 'error-test',
        storage: () => memoryStorageAdapter<TestItem>(),
        onError: errorHandler,
      })

      newContext.emit(undefined)
      await vi.waitFor(() => expect(errorHandler).toHaveBeenCalled())
    })

    it('calls custom log function when provided', async () => {
      const logFunction = vi.fn()
      const newContext = new MockWorkerContext()
      const newHost = new WorkerDataAdapterHost(newContext, {
        id: 'log-test',
        storage: () => memoryStorageAdapter<TestItem>(),
        log: logFunction,
      })

      await (newHost as any).handleMessage('log-test', 'id', 'registerCollection', ['items', []])
      expect(logFunction).toHaveBeenCalled()
    })

    it('logs errors with the default onError handler', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const newContext = new MockWorkerContext()
      new WorkerDataAdapterHost(newContext, {
        id: 'default-error',
        storage: () => memoryStorageAdapter<TestItem>(),
      })

      newContext.emit(undefined)
      await vi.waitFor(() => expect(consoleSpy).toHaveBeenCalledWith(expect.any(Error)))
      consoleSpy.mockRestore()
    })

    it('uses the supplied endpoint when worker globals are missing', () => {
      const originalAdd = (globalThis as any).addEventListener
      const originalPost = (globalThis as any).postMessage
      delete (globalThis as any).addEventListener
      delete (globalThis as any).postMessage
      const context_ = new MockWorkerContext()

      try {
        expect(() => new WorkerDataAdapterHost(context_, {
          storage: () => memoryStorageAdapter<TestItem>(),
        })).not.toThrow()
      } finally {
        vi.stubGlobal('addEventListener', originalAdd)
        vi.stubGlobal('postMessage', originalPost)
      }
    })

    it('invokes onError when worker event handler fails', async () => {
      const errorHandler = vi.fn()
      const newContext = new MockWorkerContext()
      new WorkerDataAdapterHost(newContext, {
        id: 'event-error',
        storage: () => memoryStorageAdapter<TestItem>([]),
        onError: errorHandler,
      })

      newContext.emit(null)
      await vi.waitFor(() => expect(errorHandler).toHaveBeenCalledWith(expect.any(Error)))
    })

    it('responds with error when storage adapter is missing', async () => {
      const failingContext = new MockWorkerContext()
      const failingHost = new WorkerDataAdapterHost(failingContext, {
        id: 'missing-storage',
        storage: () => undefined as any,
      })
      const id = Math.random().toString(36).slice(2)

      await (failingHost as any).handleMessage('missing-storage', id, 'registerCollection', ['items', []])
      const response = failingContext.getResponse(id)
      expect(response?.error).toBeInstanceOf(Error)
    })
  })

  describe('Message Routing', () => {
    it('ignores messages from different worker IDs', async () => {
      await sendRequest('registerCollection', ['items', []])
      context.clearResponses()

      await (host as any).handleMessage('different-host', 'test-id', 'insert', ['items', [[{ id: '1', name: 'Test' }]]])

      expect(context.responses.length).toBe(0)
    })

    it('returns error for unknown method', async () => {
      const id = await sendRequest('unknownMethod', [])
      const response = await waitForResponse(id)
      expect(response?.error).toBeInstanceOf(Error)
    })

    it('handles message without throwing', () => {
      expect(() => (host as any).handleMessage('test-host', 'test-msg', 'unknownMethod', [])).not.toThrow()
    })

    it('dispatches operations via worker context events', async () => {
      const eventContext = new MockWorkerContext()
      const eventStorageAdapters = new Map<
        string,
        ReturnType<typeof memoryStorageAdapter<TestItem>>
      >()
      const eventHost = new WorkerDataAdapterHost(eventContext, {
        id: 'event-driven',
        storage: (name) => {
          if (!eventStorageAdapters.has(name)) {
            eventStorageAdapters.set(name, memoryStorageAdapter<TestItem>([]))
          }
          return eventStorageAdapters.get(name) as ReturnType<typeof memoryStorageAdapter<TestItem>>
        },
      })

      const messageId = 'evt-message'
      eventContext.emit({
        id: messageId,
        workerId: 'event-driven',
        method: 'registerCollection',
        args: ['items', []],
      })

      await vi.waitFor(() => {
        expect(eventContext.postMessage).toHaveBeenCalledWith(expect.objectContaining({
          id: messageId,
          type: 'response',
        }))
      })
      expect(eventHost).toBeDefined()
    })
  })

  describe('Collection Management', () => {
    it('registers collection with indices and sets up storage', async () => {
      const id = await sendRequest('registerCollection', ['items', ['name', 'age']])
      const response = await waitForResponse(id)

      expect(response).toBeDefined()
      expect(response?.type).toBe('response')
      expect(storageAdapters.has('items')).toBe(true)
    })

    it('unregisters collection and cleans up', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))

      const id = await sendRequest('unregisterCollection', ['items'])
      const response = await waitForResponse(id)

      expect(response).toBeDefined()
      expect(response?.type).toBe('response')
    })

    it.each([
      ['resolve', 'immediately'],
      ['resolve', 'after setup starts'],
      ['reject', 'immediately'],
      ['reject', 'after setup starts'],
    ])('waits for setup to %s when disposal starts %s', async (outcome, timing) => {
      let finish = () => {}
      const { promise: setupStarted, resolve: notifySetupStart } = Promise.withResolvers<void>()
      const adapter = memoryStorageAdapter<TestItem>([])
      adapter.setup = () => new Promise<void>((resolve, reject) => {
        notifySetupStart()
        finish = () => outcome === 'resolve' ? resolve() : reject(new Error('setup failed'))
      })
      storageAdapters.set('items', adapter)
      const registration = sendRequest('registerCollection', ['items', []])
      if (timing === 'after setup starts') {
        await setupStarted
      }
      let isUnregistered = false
      const disposal = (async () => {
        const id = await sendRequest('unregisterCollection', ['items'])
        isUnregistered = true
        return id
      })()
      try {
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(isUnregistered).toBe(false)
      } finally {
        finish()
        const [, id] = await Promise.all([registration, disposal])
        expect(context.getResponse(id)?.error).toBeNull()
      }
    })

    it('waits for storage adapter to be ready before operations', async () => {
      const id = await sendRequest('registerCollection', ['items', []])
      await waitForResponse(id)

      context.clearResponses()
      const readyId = await sendRequest('isReady', ['items'])
      const response = await waitForResponse(readyId)

      expect(response).toBeDefined()
      expect(response?.type).toBe('response')
    })

    it('still answers when the collection\'s storage setup failed', async () => {
      // The setup promise is kept per collection and awaited on the way into
      // *every* later message. Awaited outside the try/catch that answers, its
      // rejection escaped past the only `respond` call, leaving the caller
      // waiting for a message that was never going to come — and a client
      // cursor `'active'` for the rest of the session.
      const setupError = new Error('storage setup failed')
      const failingContext = new MockWorkerContext()
      const failingHost = new WorkerDataAdapterHost<TestItem>(failingContext, {
        id: 'test-host',
        onError: () => {},
        storage: () => ({
          ...memoryStorageAdapter<TestItem>([]),
          setup: () => Promise.reject(setupError),
        }),
      })
      const send = async (method: string, args: unknown[]) => {
        const id = Math.random().toString(36).slice(2)
        try {
          await (failingHost as any).handleMessage('test-host', id, method, args)
        } catch {
          // the failure is what the test provokes
        }
        return id
      }

      await send('registerCollection', ['items', []])
      failingContext.clearResponses()

      const queryRequestId = await send('registerQuery', ['items', {}, {}])

      expect(failingContext.getResponse(queryRequestId)).toBeDefined()
      expect(failingContext.getResponse(queryRequestId)?.error).toBe(setupError)
    })
  })

  describe('Insert Operations', () => {
    it('handles insert with batched items', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))

      context.clearResponses()
      const id = await sendRequest('insert', [
        'items',
        [[{ id: '1', name: 'Alice' }], [{ id: '2', name: 'Bob' }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ id: '1', name: 'Alice' }, { id: '2', name: 'Bob' }])
    })

    it('returns error when inserting item with existing id', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      context.clearResponses()
      const id = await sendRequest('insert', ['items', [[{ id: '1', name: 'Duplicate' }]]])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([expect.any(Error)])
    })

    it('returns error when inserting item without id', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))

      context.clearResponses()
      const id = await sendRequest('insert', ['items', [[{ name: 'No ID' } as any]]])
      const response = await waitForResponse(id)
      expect(response?.data).toEqual([expect.any(Error)])
    })
  })

  describe('Update Operations', () => {
    it('handles updateOne with modifier', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice', age: 30 }]]])

      context.clearResponses()
      const id = await sendRequest('updateOne', [
        'items',
        [[{ id: '1' }, { $set: { age: 31 } }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{
        items: [{ id: '1', name: 'Alice', age: 31 }],
        previousItems: [{ id: '1', name: 'Alice', age: 30 }],
      }])
    })

    it('updateOne reports nothing when no item matches', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))

      context.clearResponses()
      const id = await sendRequest('updateOne', [
        'items',
        [[{ id: 'nonexistent' }, { $set: { name: 'Updated' } }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ items: [], previousItems: [] }])
    })

    it('updateOne ignores $setOnInsert when item exists', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      context.clearResponses()
      const id = await sendRequest('updateOne', [
        'items',
        [[{ id: '1' }, { $set: { name: 'Updated' }, $setOnInsert: { age: 25 } }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{
        items: [{ id: '1', name: 'Updated' }],
        previousItems: [{ id: '1', name: 'Alice' }],
      }])
    })

    it('updateOne returns error when trying to change id to existing id', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }], [{ id: '2', name: 'Bob' }]]])

      context.clearResponses()
      const id = await sendRequest('updateOne', [
        'items',
        [[{ id: '1' }, { $set: { id: '2' } }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([expect.any(Error)])
    })

    it('handles updateMany with multiple matches', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', [
        'items',
        [[{ id: '1', status: 'pending' }], [{ id: '2', status: 'pending' }]],
      ])

      context.clearResponses()
      const id = await sendRequest('updateMany', [
        'items',
        [[{ status: 'pending' }, { $set: { status: 'done' } }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{
        items: [
          { id: '1', status: 'done' },
          { id: '2', status: 'done' },
        ],
        previousItems: [
          { id: '1', status: 'pending' },
          { id: '2', status: 'pending' },
        ],
      }])
    })

    it('updateMany reports nothing when no items match', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))

      context.clearResponses()
      const id = await sendRequest('updateMany', [
        'items',
        [[{ status: 'nonexistent' }, { $set: { status: 'updated' } }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ items: [], previousItems: [] }])
    })

    it('updateMany returns error when trying to change id to existing id', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }], [{ id: '2', name: 'Bob' }]]])

      context.clearResponses()
      const id = await sendRequest('updateMany', [
        'items',
        [[{ id: '1' }, { $set: { id: '2' } }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([expect.any(Error)])
    })
  })

  describe('Replace Operations', () => {
    it('handles replaceOne with replacement object', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice', age: 30 }]]])

      context.clearResponses()
      const id = await sendRequest('replaceOne', [
        'items',
        [[{ id: '1' }, { id: '1', name: 'Alicia' }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{
        items: [{ id: '1', name: 'Alicia' }],
        previousItems: [{ id: '1', name: 'Alice', age: 30 }],
      }])
    })

    it('replaceOne preserves id when not in replacement', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      context.clearResponses()
      const id = await sendRequest('replaceOne', [
        'items',
        [[{ id: '1' }, { name: 'Alicia' }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{
        items: [{ id: '1', name: 'Alicia' }],
        previousItems: [{ id: '1', name: 'Alice' }],
      }])
    })

    it('replaceOne reports nothing when no item matches', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))

      context.clearResponses()
      const id = await sendRequest('replaceOne', [
        'items',
        [[{ id: 'nonexistent' }, { name: 'New' }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ items: [], previousItems: [] }])
    })

    it('replaceOne returns error when trying to use existing id', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }], [{ id: '2', name: 'Bob' }]]])

      context.clearResponses()
      const id = await sendRequest('replaceOne', [
        'items',
        [[{ id: '1' }, { id: '2', name: 'Charlie' }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([expect.any(Error)])
    })
  })

  describe('Remove Operations', () => {
    it('handles removeOne', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }], [{ id: '2', name: 'Bob' }]]])

      context.clearResponses()
      const id = await sendRequest('removeOne', [
        'items',
        [[{ id: '1' }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([[{ id: '1', name: 'Alice' }]])
    })

    it('removeOne returns empty array when no item matches', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))

      context.clearResponses()
      const id = await sendRequest('removeOne', [
        'items',
        [[{ id: 'nonexistent' }]],
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([[]])
    })

    it('handles removeMany with multiple matches', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', status: 'old' }], [{ id: '2', status: 'old' }]]])

      context.clearResponses()
      const id = await sendRequest('removeMany', [
        'items',
        [[{ status: 'old' }]],
      ])
      const response = await waitForResponse(id)

      expect((response?.data as any[])[0]).toHaveLength(2)
    })
  })

  describe('Query Operations', () => {
    it('registers and tracks queries', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      context.clearResponses()
      const id = await sendRequest('registerQuery', ['items', { name: 'Alice' }, { limit: 1 }])
      await waitForResponse(id)

      const updates = context.getQueryUpdates('items')
      expect(updates.length).toBeGreaterThan(0)
    })

    it('throws error when registering query before collection setup', async () => {
      const id = await sendRequest('registerQuery', ['missing', { name: 'Test' }, {}])
      const response = await waitForResponse(id)
      expect(response?.error).toBeInstanceOf(Error)
    })

    it('unregisters queries', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('registerQuery', ['items', { name: 'Alice' }, {}])

      context.clearResponses()
      const id = await sendRequest('unregisterQuery', ['items', { name: 'Alice' }, {}])
      const response = await waitForResponse(id)

      expect(response).toBeDefined()
    })

    it('throws error when unregistering query from uninitialized collection', async () => {
      const id = await sendRequest('unregisterQuery', ['unknown', { name: 'Test' }, {}])
      const response = await waitForResponse(id)

      expect(response?.error).toBeInstanceOf(Error)
    })

    it('emits query updates when data changes affect registered queries', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('registerQuery', ['items', { name: 'Alice' }, {}])

      context.clearResponses()
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      await vi.waitFor(() => context.getQueryUpdates('items').length > 0)
      const updates = context.getQueryUpdates('items')
      expect(updates.length).toBeGreaterThan(0)
    })

    // Between registering a query and its first answer the host holds nothing for it, so there is
    // no previous result to describe a change against. A write landing in that window has to send
    // the whole result, the way the registration itself would have.
    it('sends the full result for a query a write reaches before its first answer', async () => {
      const storage = memoryStorageAdapter<TestItem>([])
      const { promise: gate, resolve: openGate } = Promise.withResolvers<void>()
      let isFirstRead = true
      const gatedContext = new MockWorkerContext()
      const gatedHost = new WorkerDataAdapterHost<TestItem>(gatedContext, {
        id: 'gated-host',
        storage: () => ({
          ...storage,
          readAll: async () => {
            if (isFirstRead) {
              isFirstRead = false
              await gate
            }
            return storage.readAll()
          },
        }),
      })

      /**
       * Sends a worker request to the gated host.
       * @param method - Worker method to invoke.
       * @param args - Arguments forwarded to the host handler.
       * @returns Generated request id.
       */
      async function send(method: string, args: unknown[]) {
        const id = Math.random().toString(36).slice(2)
        await (gatedHost as any).handleMessage('gated-host', id, method, args)
        return id
      }

      await send('registerCollection', ['items', []])
      const registration = send('registerQuery', ['items', { name: 'Alice' }, {}])
      await vi.waitFor(() => expect(isFirstRead).toBe(false))

      gatedContext.clearResponses()
      await send('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      const update = gatedContext.getQueryUpdates('items')
        .find(entry => (entry.data as any).state === 'complete')
      expect((update?.data as any).items).toEqual([{ id: '1', name: 'Alice' }])
      expect((update?.data as any).delta).toBeUndefined()

      openGate()
      await registration
    })

    it('responds with error when executing query on unknown collection', async () => {
      const id = await sendRequest('executeQuery', ['missing', { name: 'Unknown' }, undefined])
      const response = await waitForResponse(id)
      expect(response?.error).toBeInstanceOf(Error)
    })

    it('uses index optimization for id-based queries', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', { id: '1' }, undefined])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ id: '1', name: 'Alice' }])
    })

    it('resolves an $in on id without reading the whole collection', async () => {
      // Reported from an application: a sync ledger read with
      // `{ id: { $in: [...] } }` and no declared index took seconds, because
      // the id fast path only recognised a scalar id and everything else fell
      // through to readAll(). id is the one field every storage can look up
      // directly, so it never needs the whole collection.
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [
        [{ id: '1', name: 'Alice' }],
        [{ id: '2', name: 'Bob' }],
        [{ id: '3', name: 'Carol' }],
      ]])

      const storage = storageAdapters.get('items') as ReturnType<typeof memoryStorageAdapter<TestItem>>
      const readAll = vi.spyOn(storage, 'readAll')
      const readIds = vi.spyOn(storage, 'readIds')

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', { id: { $in: ['1', '3'] } }, undefined])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([
        { id: '1', name: 'Alice' },
        { id: '3', name: 'Carol' },
      ])
      expect(readIds).toHaveBeenCalledWith(['1', '3'])
      expect(readAll).not.toHaveBeenCalled()
    })

    it('uses index optimization for indexed field queries', async () => {
      await sendRequest('registerCollection', ['items', ['name']])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', { name: 'Alice' }, undefined])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ id: '1', name: 'Alice' }])
    })

    it('handles queries that target null indexed values', async () => {
      await sendRequest('registerCollection', ['items', ['status']])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [
        [{ id: '1', status: 'active' }],
        [{ id: '2', name: 'NoStatus' }],
        [{ id: '3', status: null as any }],
      ]])

      const id = await sendRequest('executeQuery', ['items', { status: null }, undefined])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([
        { id: '2', name: 'NoStatus' },
        { id: '3', status: null },
      ])
    })

    it('handles $ne null queries using index exclusion paths', async () => {
      await sendRequest('registerCollection', ['items', ['status']])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [
        [{ id: '1', status: 'active' }],
        [{ id: '2', name: 'NoStatus' }],
        [{ id: '3', status: null as any }],
      ]])

      const id = await sendRequest('executeQuery', [
        'items',
        { status: { $ne: null } as any },
        undefined,
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ id: '1', status: 'active' }])
    })

    it('handles query with sort option', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', [
        'items',
        [[{ id: '2', name: 'Bob' }], [{ id: '1', name: 'Alice' }]],
      ])

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', {}, { sort: { name: 1 } }])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([
        { id: '1', name: 'Alice' },
        { id: '2', name: 'Bob' },
      ])
    })

    it('handles query with skip and limit options', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', [
        'items',
        [[{ id: '1', name: 'Alice' }], [{ id: '2', name: 'Bob' }], [{ id: '3', name: 'Charlie' }]],
      ])

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', {}, { skip: 1, limit: 1 }])
      const response = await waitForResponse(id)

      expect((response?.data as any[]).length).toBe(1)
    })

    it('handles query with field projection', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice', age: 30 }]]])

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', { id: '1' }, { fields: { name: 1 } }])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ id: '1', name: 'Alice' }])
    })

    it('handles query with id field excluded', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', { id: '1' }, { fields: { id: 0, name: 1 } }])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ name: 'Alice' }])
    })

    it('filters indexed results when selector still has unmatched fields', async () => {
      await sendRequest('registerCollection', ['items', ['status']])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [
        [{ id: '1', status: 'active', value: 5 }],
        [{ id: '2', status: 'active', value: 20 }],
      ]])

      const id = await sendRequest('executeQuery', [
        'items',
        { status: 'active', value: { $gt: 10 } as any },
        undefined,
      ])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ id: '2', status: 'active', value: 20 }])
    })

    it('handles empty selector as match-all', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1' }]]])

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', {}, undefined])
      const response = await waitForResponse(id)

      expect(response?.data).toEqual([{ id: '1' }])
    })

    it('handles null selector as no matches', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1' }]]])

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', null, undefined])
      const response = await waitForResponse(id)
      expect(response?.data).toEqual([])
    })

    it('executes queries via executeQuery', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))
      await sendRequest('insert', ['items', [[{ id: '1', name: 'Alice' }]]])

      context.clearResponses()
      const id = await sendRequest('executeQuery', ['items', { name: 'Alice' }, undefined])
      const response = await waitForResponse(id)

      expect(response).toBeDefined()
      expect(response?.type).toBe('response')
      expect(response?.data).toEqual([{ id: '1', name: 'Alice' }])
    })

    it('names the query it updates so the adapter can route without re-deriving the id', async () => {
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))

      context.clearResponses()
      const id = await sendRequest('registerQuery', ['items', { name: 'Alice' }, { limit: 1 }])
      await waitForResponse(id)

      const [update] = context.getQueryUpdates('items')
      expect(update).toBeDefined()
      expect((update.data as any).qid).toBe(queryId({ name: 'Alice' }, { limit: 1 }))
    })

    it('answers a null selector with nothing', async () => {
      // A null selector matches nothing, which is what `incrementalQueryUpdate`
      // assumes too. The index-info shape this used to assert now lives in
      // `executeStorageQuery`, along with the rest of the read path.
      await sendRequest('registerCollection', ['items', []])
      await vi.waitFor(() => storageAdapters.has('items'))

      const result = await (host as any).executeQuery('items', null)
      expect(result).toEqual([])
    })
  })
})
