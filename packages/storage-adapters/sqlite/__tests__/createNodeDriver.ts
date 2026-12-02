import { DatabaseSync } from 'node:sqlite'
import type { SQLiteDriver } from '../src'

/**
 * Creates a driver over an in-memory `node:sqlite` database, the way an
 * application maps its own SQLite library onto `SQLiteDriver`.
 * @param location - The database file, or `:memory:`.
 * @returns The driver and the underlying database.
 */
export default function createNodeDriver(location = ':memory:') {
  const database = new DatabaseSync(location)
  const driver: SQLiteDriver = {
    execute: (sql, parameters) => {
      database.prepare(sql).run(...parameters)
      return Promise.resolve()
    },
    select: <R>(sql: string, parameters: (string | number | null)[]) => (
      Promise.resolve(database.prepare(sql).all(...parameters) as R[])
    ),
  }
  return { driver, database }
}
