import { db } from '../db/db.ts'
import { BACKED_UP_TABLE_NAMES, type TableData } from './format.ts'

async function readAll(): Promise<TableData> {
  const rows = await Promise.all(BACKED_UP_TABLE_NAMES.map((name) => db.table(name).toArray()))
  return Object.fromEntries(BACKED_UP_TABLE_NAMES.map((name, i) => [name, rows[i]])) as TableData
}

/**
 * Every backed-up table, read in ONE read-only transaction so an edit from
 * another tab can't land between tables. Records come back exactly as stored:
 * no projection, so nothing can be dropped on the way out.
 */
export function readSnapshot(): Promise<TableData> {
  return db.transaction('r', BACKED_UP_TABLE_NAMES.map((name) => db.table(name)), readAll)
}

/** Every backed-up table, inside the caller's open transaction (commit re-reads with this). */
export function readAllInTransaction(): Promise<TableData> {
  return readAll()
}
