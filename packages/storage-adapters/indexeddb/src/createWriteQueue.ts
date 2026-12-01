type Operation<T> = { type: 'put' | 'remove' | 'clear', items: T[] }

/**
 * Commits one ordered group of storage operations in a single transaction.
 * @param databasePromise - The adapter's shared database connection.
 * @param storeName - The collection's object store.
 * @param operations - Writes in their original call order.
 * @returns A promise that resolves only after commit and rejects on abort.
 */
async function commitWrites<T extends { id: IDBValidKey }>(
  databasePromise: Promise<IDBDatabase>,
  storeName: string,
  operations: Operation<T>[],
): Promise<void> {
  const database = await databasePromise
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite')
    transaction.addEventListener('complete', () => resolve())
    transaction.addEventListener('abort', () => {
      reject(transaction.error ?? new Error('IndexedDB write transaction aborted'))
    })
    try {
      const store = transaction.objectStore(storeName)
      for (const operation of operations) {
        if (operation.type === 'clear') store.clear()
        else for (const item of operation.items) {
          if (operation.type === 'remove') store.delete(item.id)
          else store.put(item)
        }
      }
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      transaction.abort()
    }
  })
}

/**
 * Groups concurrent writes to one collection without acknowledging uncommitted data.
 * @param databasePromise - The adapter's shared database connection.
 * @param storeName - The collection's object store.
 * @returns Ordered write submission and a barrier for subsequent reads and teardown.
 */
export default function createWriteQueue<T extends { id: IDBValidKey }>(
  databasePromise: Promise<IDBDatabase>,
  storeName: string,
) {
  let pending: { operations: Operation<T>[], promise: Promise<void> } | undefined
  let settled = Promise.resolve()

  return {
    wait: () => settled,
    write(type: Operation<T>['type'], items: T[] = []): Promise<void> {
      if (type !== 'clear' && items.length === 0) return Promise.resolve()
      if (!pending) {
        const operations: Operation<T>[] = []
        const previous = settled
        const promise = (async () => {
          await previous
          pending = undefined
          await commitWrites(databasePromise, storeName, operations)
        })()
        pending = { operations, promise }
        settled = (async () => {
          try {
            await promise
          } catch {
            // Only the barrier recovers; callers still receive the rejecting write promise.
          }
        })()
      }
      pending.operations.push({ type, items })
      return pending.promise
    },
  }
}
