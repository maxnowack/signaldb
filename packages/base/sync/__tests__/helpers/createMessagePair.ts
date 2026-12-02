import type { WorkerDataAdapterEndpoint, WorkerDataAdapterHostEndpoint } from '@signaldb/core'

/**
 * A pair of endpoints that pass messages to each other the way a worker and a page do: cloned
 * and asynchronously, so ordering is preserved but nothing is observed synchronously.
 * @param delayToHost - Returns how many milliseconds a message from the page takes to the host.
 * @returns The endpoint for the host and the endpoint for the page.
 */
export default function createMessagePair(delayToHost: (message: any) => number = () => 0) {
  const hostListeners = new Set<(event: MessageEvent) => void>()
  const clientListeners = new Set<(event: MessageEvent) => void>()

  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value, (key, entry: unknown) =>
    (entry instanceof Error ? { message: entry.message } : entry))) as T

  const deliver = (listeners: Set<(event: MessageEvent) => void>, data: unknown) => {
    const payload = clone(data)
    queueMicrotask(() => {
      for (const listener of listeners) listener({ data: payload } as MessageEvent)
    })
  }

  const hostEndpoint: WorkerDataAdapterHostEndpoint = {
    addEventListener: (type, listener) => {
      hostListeners.add(listener as (event: MessageEvent) => void)
    },
    removeEventListener: (type, listener) => {
      hostListeners.delete(listener as (event: MessageEvent) => void)
    },
    postMessage: (message: unknown) => {
      deliver(clientListeners, message)
    },
  }

  const clientEndpoint: WorkerDataAdapterEndpoint = {
    addEventListener: (type, listener) => {
      clientListeners.add(listener)
    },
    removeEventListener: (type, listener) => {
      clientListeners.delete(listener)
    },
    postMessage: (message: unknown) => {
      const delay = delayToHost(message)
      if (delay === 0) {
        deliver(hostListeners, message)
        return
      }
      setTimeout(() => deliver(hostListeners, message), delay)
    },
  }

  return { hostEndpoint, clientEndpoint }
}
