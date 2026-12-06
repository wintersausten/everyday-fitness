/**
 * One descriptor per backed-up table (BACKUP.md §13.1). Export order,
 * validation, keys, merge hooks and the completeness check all come from here,
 * so a new table is one entry — and tests/backup-registry.test.ts fails until
 * every Dexie table is either listed here or in DEVICE_LOCAL_TABLES.
 */
import type { Entry, Initiative, Settings } from '../db/types.ts'
import { validateNoOverlap } from '../db/initiatives.ts'
import { canonicalEqual } from './canonical.ts'
import type { BackedUpTableName } from './format.ts'
import { validateEntry, validateInitiative, validateSettings, type Validated } from './validate.ts'

export interface TableSpec<T> {
  name: BackedUpTableName
  /** Primary key, as Dexie stores it. */
  keyOf(record: T): string
  validate(raw: unknown): Validated<T>
  /** Deterministic order for export and planning. */
  compare(a: T, b: T): number
  /** The record minus bookkeeping (timestamps): what a user would call its content. */
  content(record: T): unknown
  /** Same content under a different key (an initiative created by hand on two devices). */
  isDuplicate?(a: T, b: T): boolean
  /** An accepted record the candidate can't coexist with, if any (initiative overlap). */
  conflictOf?(candidate: T, accepted: T[]): T | undefined
  /** When local and backup differ in content, the user chooses which to keep (§8.3). */
  userChoosable?: boolean
}

function byString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

const entries: TableSpec<Entry> = {
  name: 'entries',
  keyOf: (e) => e.date,
  validate: validateEntry,
  compare: (a, b) => byString(a.date, b.date),
  content: (e) => ({ date: e.date, weightKg: e.weightKg, entered: e.entered }),
}

function initiativeContent(i: Initiative) {
  return { name: i.name, startDate: i.startDate, endDate: i.endDate, goal: i.goal }
}

const initiatives: TableSpec<Initiative> = {
  name: 'initiatives',
  keyOf: (i) => i.id,
  validate: validateInitiative,
  compare: (a, b) => byString(a.startDate, b.startDate) || byString(a.id, b.id),
  content: (i) => ({ id: i.id, ...initiativeContent(i) }),
  isDuplicate: (a, b) => a.id !== b.id && canonicalEqual(initiativeContent(a), initiativeContent(b)),
  conflictOf: (candidate, accepted) => validateNoOverlap(candidate, accepted),
}

const settings: TableSpec<Settings> = {
  name: 'settings',
  keyOf: (s) => s.id,
  validate: validateSettings,
  compare: (a, b) => byString(a.id, b.id),
  content: ({ updatedAt: _updatedAt, ...rest }) => rest,
  userChoosable: true,
}

export const TABLE_SPECS = { entries, initiatives, settings } as const

/** Look up a spec without caring about its record type (generic engine code). */
export function specFor(name: BackedUpTableName): TableSpec<unknown> {
  return TABLE_SPECS[name] as unknown as TableSpec<unknown>
}

/**
 * Dexie tables deliberately NOT in backups, with the reason. Empty for now;
 * an importJournal table joins when undo ships (BACKUP.md §9).
 */
export const DEVICE_LOCAL_TABLES: Record<string, string> = {}
