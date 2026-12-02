interface Request {
  mode: LockMode,
  grant: () => void,
}

/**
 * A minimal in-memory implementation of the Web Locks API, for Node versions that have none.
 * It grants shared and exclusive locks in request order, and supports `ifAvailable` and
 * `signal` — what the sync coordinator uses.
 * @returns An object standing in for `navigator.locks`.
 */
export default function createLockManager() {
  const holders = new Map<string, { mode: LockMode, count: number }>()
  const queues = new Map<string, Request[]>()

  const canGrant = (name: string, mode: LockMode) => {
    const holder = holders.get(name)
    return !holder || (mode === 'shared' && holder.mode === 'shared')
  }

  const process = (name: string) => {
    const queue = queues.get(name) ?? []
    while (queue.length > 0) {
      const [next] = queue
      if (!canGrant(name, next.mode)) return
      queue.shift()
      next.grant()
    }
  }

  const request = (
    name: string,
    optionsOrCallback: LockOptions | LockGrantedCallback<unknown>,
    maybeCallback?: LockGrantedCallback<unknown>,
  ) => {
    const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback
    const callback = (maybeCallback ?? optionsOrCallback) as LockGrantedCallback<unknown>
    const mode = options.mode ?? 'exclusive'
    return new Promise((resolve, reject) => {
      const run = () => {
        const holder = holders.get(name)
        holders.set(name, { mode, count: (holder?.count ?? 0) + 1 })
        void (async () => {
          try {
            resolve(await callback({ name, mode }))
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)))
          } finally {
            const current = holders.get(name)
            if (current && current.count > 1) current.count -= 1
            else holders.delete(name)
            process(name)
          }
        })()
      }
      const queue = queues.get(name) ?? []
      queues.set(name, queue)
      const isFree = queue.length === 0 && canGrant(name, mode)
      if (isFree) {
        run()
        return
      }
      if (options.ifAvailable) {
        void (async () => {
          try {
            resolve(await callback(null))
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)))
          }
        })()
        return
      }
      const entry: Request = { mode, grant: run }
      queue.push(entry)
      options.signal?.addEventListener('abort', () => {
        const index = queue.indexOf(entry)
        if (index === -1) return
        queue.splice(index, 1)
        reject(new DOMException('The request was aborted.', 'AbortError'))
      })
    })
  }

  return { request } as unknown as LockManager
}
