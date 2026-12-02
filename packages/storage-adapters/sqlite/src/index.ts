import { createStorageAdapter, get, serializeValue } from '@signaldb/core'

/**
 * A value SQLite can bind as a statement parameter.
 */
export type SQLiteValue = string | number | null

/**
 * The part of a SQLite connection the adapter uses. Map it onto your driver —
 * `expo-sqlite`, `op-sqlite`, `node:sqlite`, `better-sqlite3` or any other.
 */
export type SQLiteDriver = {
  /**
   * Runs a statement that returns no rows.
   * @param sql - The statement, with `?` placeholders.
   * @param parameters - The values bound to the placeholders.
   */
  execute: (sql: string, parameters: SQLiteValue[]) => Promise<unknown>,
  /**
   * Runs a query and returns its rows as objects keyed by column name.
   * @param sql - The query, with `?` placeholders.
   * @param parameters - The values bound to the placeholders.
   */
  select: <R>(sql: string, parameters: SQLiteValue[]) => Promise<R[]>,
}

// One connection runs one transaction at a time, so every write of every
// collection on the same driver is queued behind the one before it.
const writeQueues = new WeakMap<SQLiteDriver, Promise<unknown>>()

/**
 * Runs a piece of work once every write queued on the driver before it has settled.
 * @param driver - The driver whose queue to join.
 * @param work - The work to run.
 * @returns The result of the work.
 */
function enqueue<R>(driver: SQLiteDriver, work: () => Promise<R>): Promise<R> {
  const previous = writeQueues.get(driver) ?? Promise.resolve()
  const result = (async () => {
    await previous
    return work()
  })()
  writeQueues.set(driver, (async () => {
    try {
      await result
    } catch {
      // A failed write is reported to its own caller and must not hold up the next one.
    }
  })())
  return result
}

/**
 * Waits until every write queued on the driver has settled, so a read never
 * sees half of a transaction.
 * @param driver - The driver whose queue to wait for.
 * @returns A promise that resolves once the queue is empty.
 */
async function settled(driver: SQLiteDriver) {
  await writeQueues.get(driver)
}

/**
 * Runs a piece of work inside a transaction, rolling it back if the work fails.
 * @param driver - The driver to run the transaction on.
 * @param work - The statements of the transaction.
 * @returns A promise that resolves once the transaction has committed.
 */
async function inTransaction(driver: SQLiteDriver, work: () => Promise<void>) {
  await driver.execute('BEGIN IMMEDIATE', [])
  try {
    await work()
  } catch (error) {
    await driver.execute('ROLLBACK', [])
    throw error
  }
  await driver.execute('COMMIT', [])
}

/**
 * Quotes a name for use as a SQLite identifier.
 * @param name - The name to quote.
 * @returns The quoted identifier.
 */
function quote(name: string) {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * Whether a selector value can be looked up in an index. Mirrors the values
 * SignalDB itself looks an index up with: a plain string, finite number or
 * boolean. Everything else — operators, `null`, objects — is left to SignalDB.
 * @param value - The value from the selector.
 * @returns `true` when the value names exactly one index key.
 */
function isIndexableValue(value: unknown): value is string | number | boolean {
  return typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value))
}

/**
 * Creates a storage adapter that persists a SignalDB collection in SQLite.
 *
 * Each collection gets its own table holding every document as JSON, a table
 * with the entries of its indices, and a table recording which fields are
 * indexed. Writes run in transactions, one at a time per driver, and every
 * read waits for the writes queued before it.
 * @template T - The type of the items in the collection.
 * @template I - The type of the unique identifier for the items.
 * @param driver - The SQLite connection to use. Share one driver between all collections.
 * @param tableName - The name of the collection's table. Usually the collection's name.
 * @returns A SignalDB storage adapter backed by SQLite.
 */
export default function createSQLiteAdapter<
  T extends { id: I } & Record<string, any>,
  I extends string | number = string,
>(driver: SQLiteDriver, tableName: string) {
  const itemsTable = quote(tableName)
  const indexTable = quote(`${tableName}__index`)
  const indexedFieldsTable = quote(`${tableName}__indexed_fields`)
  const indexedFields = new Set<string>()

  const parse = (rows: { data: string }[]) => rows.map(row => JSON.parse(row.data) as T)

  const readAll = async () => {
    await settled(driver)
    return parse(await driver.select<{ data: string }>(`SELECT data FROM ${itemsTable}`, []))
  }

  const insertIndexEntries = async (items: T[], fields: Iterable<string>) => {
    for (const field of fields) {
      for (const item of items) {
        await driver.execute(
          `INSERT INTO ${indexTable} (field, key, id) VALUES (?, ?, ?)`,
          [field, serializeValue(get(item, field)), item.id],
        )
      }
    }
  }

  const removeIndexEntries = async (items: T[]) => {
    for (const item of items) {
      await driver.execute(`DELETE FROM ${indexTable} WHERE id = ?`, [item.id])
    }
  }

  const write = (items: T[], mode: 'insert' | 'replace') => enqueue(driver, () => (
    inTransaction(driver, async () => {
      const verb = mode === 'insert' ? 'INSERT' : 'INSERT OR REPLACE'
      for (const item of items) {
        await driver.execute(
          `${verb} INTO ${itemsTable} (id, data) VALUES (?, ?)`,
          [item.id, JSON.stringify(item)],
        )
      }
      if (mode === 'replace') await removeIndexEntries(items)
      await insertIndexEntries(items, indexedFields)
    })
  ))

  return createStorageAdapter<T, I>({
    setup: () => enqueue(driver, async () => {
      await driver.execute(`CREATE TABLE IF NOT EXISTS ${itemsTable} (id PRIMARY KEY NOT NULL, data TEXT NOT NULL)`, [])
      await driver.execute(`CREATE TABLE IF NOT EXISTS ${indexTable} (field TEXT NOT NULL, key TEXT, id NOT NULL)`, [])
      await driver.execute(`CREATE INDEX IF NOT EXISTS ${quote(`${tableName}__index_by_key`)} ON ${indexTable} (field, key)`, [])
      await driver.execute(`CREATE INDEX IF NOT EXISTS ${quote(`${tableName}__index_by_id`)} ON ${indexTable} (id)`, [])
      await driver.execute(`CREATE TABLE IF NOT EXISTS ${indexedFieldsTable} (field TEXT PRIMARY KEY NOT NULL)`, [])
      const rows = await driver.select<{ field: string }>(`SELECT field FROM ${indexedFieldsTable}`, [])
      for (const row of rows) indexedFields.add(row.field)
    }),
    teardown: () => settled(driver),

    readAll,
    readIds: async (ids) => {
      await settled(driver)
      const items: T[] = []
      for (let start = 0; start < ids.length; start += 500) {
        const chunk = ids.slice(start, start + 500)
        const placeholders = chunk.map(() => '?').join(', ')
        items.push(...parse(await driver.select<{ data: string }>(
          `SELECT data FROM ${itemsTable} WHERE id IN (${placeholders})`,
          chunk,
        )))
      }
      return items
    },
    /**
     * Narrows a read to one equality SQLite can answer with an index lookup:
     * on `id`, or on an indexed field.
     *
     * An equality on `id` is exact, so it is removed from the selector. An
     * indexed field is looked up by `serializeValue(value)`, under which `3`
     * and `'3'` share a key, so the selector is handed back whole for SignalDB
     * to confirm. Nothing is reported as sorted, windowed or projected: SQLite
     * compares text by bytes and JavaScript by UTF-16 code units, so an order
     * produced in SQL is not the order SignalDB would produce.
     * @param query - The query to answer.
     * @param query.selector - The selector to narrow on.
     * @returns The narrowed items and the part of the selector left to apply.
     */
    query: async ({ selector }) => {
      await settled(driver)
      const entries: [string, unknown][] = Object.entries(selector ?? {})
      // Narrowed in a loop rather than with `find`: a predicate's type guard
      // does not narrow the tuple it was called on.
      let idValue: string | number | null = null
      let indexEquality: { field: string, value: string | number | boolean } | null = null
      for (const [field, value] of entries) {
        const isIdValue = typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
        if (field === 'id' && isIdValue) {
          idValue = value
          break
        }
        if (indexEquality == null && indexedFields.has(field) && isIndexableValue(value)) {
          indexEquality = { field, value }
        }
      }

      if (idValue != null) {
        const items = parse(await driver.select<{ data: string }>(
          `SELECT data FROM ${itemsTable} WHERE id = ?`,
          [idValue],
        ))
        const residual = Object.fromEntries(entries.filter(([field]) => field !== 'id'))
        return { items, residualSelector: residual as typeof selector }
      }

      if (!indexEquality) {
        const items = parse(await driver.select<{ data: string }>(`SELECT data FROM ${itemsTable}`, []))
        return { items, residualSelector: selector }
      }

      const { field, value } = indexEquality
      const items = parse(await driver.select<{ data: string }>(
        `SELECT items.data FROM ${itemsTable} AS items JOIN ${indexTable} AS entries ON entries.id = items.id WHERE entries.field = ? AND entries.key = ?`,
        [field, serializeValue(value)],
      ))
      return { items, residualSelector: selector }
    },

    createIndex: field => enqueue(driver, async () => {
      if (indexedFields.has(field)) return
      await inTransaction(driver, async () => {
        await driver.execute(`INSERT INTO ${indexedFieldsTable} (field) VALUES (?)`, [field])
        const items = parse(await driver.select<{ data: string }>(`SELECT data FROM ${itemsTable}`, []))
        await insertIndexEntries(items, [field])
      })
      indexedFields.add(field)
    }),
    dropIndex: field => enqueue(driver, async () => {
      await inTransaction(driver, async () => {
        await driver.execute(`DELETE FROM ${indexTable} WHERE field = ?`, [field])
        await driver.execute(`DELETE FROM ${indexedFieldsTable} WHERE field = ?`, [field])
      })
      indexedFields.delete(field)
    }),
    readIndex: async (field) => {
      await settled(driver)
      if (!indexedFields.has(field)) throw new Error(`Index on field "${field}" does not exist`)
      const rows = await driver.select<{ key: string | null, id: I }>(
        `SELECT key, id FROM ${indexTable} WHERE field = ?`,
        [field],
      )
      const index = new Map<string | null, Set<I>>()
      for (const row of rows) {
        const ids = index.get(row.key) ?? new Set<I>()
        ids.add(row.id)
        index.set(row.key, ids)
      }
      return index
    },

    insert: items => write(items, 'insert'),
    replace: items => write(items, 'replace'),
    remove: items => enqueue(driver, () => inTransaction(driver, async () => {
      for (const item of items) {
        await driver.execute(`DELETE FROM ${itemsTable} WHERE id = ?`, [item.id])
      }
      await removeIndexEntries(items)
    })),
    removeAll: () => enqueue(driver, () => inTransaction(driver, async () => {
      await driver.execute(`DELETE FROM ${itemsTable}`, [])
      await driver.execute(`DELETE FROM ${indexTable}`, [])
    })),
  })
}
