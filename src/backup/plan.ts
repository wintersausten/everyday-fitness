/**
 * The restore planner (BACKUP.md §8). PURE: given this device's records, the
 * validated records from a backup, and the user's choices, decide what happens
 * to every incoming record. Nothing here touches IndexedDB, so the whole merge
 * matrix is unit-testable, and commit.ts can recompute the identical plan
 * inside its write transaction.
 *
 * Rules, per record:
 * - same content (timestamps ignored) → unchanged; nothing is written
 * - only in the backup → insert (unless it duplicates or conflicts, below)
 * - in both, different → the newer `updatedAt` wins wholesale; a tie keeps this
 *   device's. For user-choosable tables (settings) the user can override.
 * - only on this device → untouched. A restore never deletes.
 * Tables with a constraint (initiative overlap) run a greedy pass in a fixed
 * order — updates before inserts — and every acceptance is checked against the
 * merged set, so the result always satisfies the constraint.
 */
import { canonicalEqual } from './canonical.ts'
import { BACKED_UP_TABLE_NAMES, type BackedUpTableName, type TableData } from './format.ts'
import { specFor } from './registry.ts'

export type PlanAction = 'insert' | 'update' | 'unchanged' | 'keepLocal' | 'conflict' | 'duplicate'

export interface PlannedRecord {
  table: BackedUpTableName
  key: string
  action: PlanAction
  /** The backup's record. */
  incoming: unknown
  /** This device's record under the same key, if any. */
  local?: unknown
  /** conflict: the record on this device (or already accepted) it can't coexist with. */
  conflictWith?: unknown
  /** duplicate: the existing record with the same content under another key. */
  duplicateOf?: unknown
  /** keepLocal because both sides carry the same updatedAt with different content. */
  tie?: boolean
  /** The action reflects a user choice that differs from newer-wins. */
  overridden?: boolean
}

export type Choice = 'local' | 'backup'
/** User choices for choosable records, keyed `${table}:${key}`. */
export type Choices = Record<string, Choice>

/** A record the user decides (settings, §8.3): both versions, newer-wins default, current pick. */
export interface ChoicePoint {
  table: BackedUpTableName
  key: string
  local: unknown
  incoming: unknown
  defaultChoice: Choice
  selected: Choice
}

export type TableSummary = Record<PlanAction, number>

export interface ImportPlan {
  records: PlannedRecord[]
  /** Records to put, per table (inserts and updates, the backup's version). */
  writes: TableData
  summary: Record<BackedUpTableName, TableSummary>
  choicePoints: ChoicePoint[]
  /** Updates: records already on this device that the restore would replace. */
  replaced: PlannedRecord[]
  /** Incoming records stamped more than a day after `now` (a device clock far ahead). */
  futureStamped: PlannedRecord[]
  /** Inserts + updates. */
  changeCount: number
  /** Identifies the decision set; commit.ts aborts if a fresh plan differs. */
  fingerprint: string
}

export function choiceKey(table: BackedUpTableName, key: string): string {
  return `${table}:${key}`
}

const DAY_MS = 86_400_000

function updatedAtOf(record: unknown): number {
  const v = (record as { updatedAt?: unknown } | null)?.updatedAt
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function emptySummary(): TableSummary {
  return { insert: 0, update: 0, unchanged: 0, keepLocal: 0, conflict: 0, duplicate: 0 }
}

/**
 * @param local this device's records, as stored (may be old-shape)
 * @param incoming validated, de-duplicated records from the backup
 * @param choices user picks for choosable records; absent → newer-wins
 * @param now clock for the future-stamp warning only (injectable for tests)
 */
export function planImport(
  local: TableData,
  incoming: TableData,
  choices: Choices = {},
  now: number = Date.now(),
): ImportPlan {
  const records: PlannedRecord[] = []
  const writes: TableData = { entries: [], initiatives: [], settings: [] }
  const choicePoints: ChoicePoint[] = []
  const summary = {} as Record<BackedUpTableName, TableSummary>

  for (const table of BACKED_UP_TABLE_NAMES) {
    const spec = specFor(table)
    summary[table] = emptySummary()
    const localByKey = new Map(local[table].map((r) => [spec.keyOf(r), r]))
    // Records as they'd stand after this restore; constraint checks run against it.
    const merged = new Map(localByKey)
    const sorted = [...incoming[table]].sort((a, b) => spec.compare(a, b))
    const existing = sorted.filter((r) => localByKey.has(spec.keyOf(r)))
    const fresh = sorted.filter((r) => !localByKey.has(spec.keyOf(r)))

    const push = (rec: PlannedRecord) => {
      records.push(rec)
      summary[table][rec.action]++
      if (rec.action === 'insert' || rec.action === 'update') writes[table].push(rec.incoming)
    }

    // Pass 1: keys present on both sides (updates first, so a shrunk range can make room).
    for (const r of existing) {
      const key = spec.keyOf(r)
      const l = localByKey.get(key)
      if (canonicalEqual(spec.content(l), spec.content(r))) {
        push({ table, key, action: 'unchanged', incoming: r, local: l })
        continue
      }
      const backupNewer = updatedAtOf(r) > updatedAtOf(l)
      const tie = updatedAtOf(r) === updatedAtOf(l)
      const defaultChoice: Choice = backupNewer ? 'backup' : 'local'
      let selected = defaultChoice
      if (spec.userChoosable) {
        selected = choices[choiceKey(table, key)] ?? defaultChoice
        choicePoints.push({ table, key, local: l, incoming: r, defaultChoice, selected })
      }
      const overridden = selected !== defaultChoice
      if (selected === 'local') {
        push({ table, key, action: 'keepLocal', incoming: r, local: l, tie: tie && !overridden, overridden })
        continue
      }
      const conflictWith = spec.conflictOf?.(r, [...merged.values()])
      if (conflictWith) {
        push({ table, key, action: 'conflict', incoming: r, local: l, conflictWith })
        continue
      }
      merged.set(key, r)
      push({ table, key, action: 'update', incoming: r, local: l, overridden })
    }

    // Pass 2: keys only in the backup.
    for (const r of fresh) {
      const key = spec.keyOf(r)
      const duplicateOf = spec.isDuplicate
        ? [...merged.values()].find((m) => spec.isDuplicate!(m, r))
        : undefined
      if (duplicateOf) {
        push({ table, key, action: 'duplicate', incoming: r, duplicateOf })
        continue
      }
      const conflictWith = spec.conflictOf?.(r, [...merged.values()])
      if (conflictWith) {
        push({ table, key, action: 'conflict', incoming: r, conflictWith })
        continue
      }
      merged.set(key, r)
      push({ table, key, action: 'insert', incoming: r })
    }
  }

  const replaced = records.filter((r) => r.action === 'update')
  return {
    records,
    writes,
    summary,
    choicePoints,
    replaced,
    futureStamped: records.filter((r) => updatedAtOf(r.incoming) > now + DAY_MS),
    changeCount: records.filter((r) => r.action === 'insert' || r.action === 'update').length,
    fingerprint: records.map((r) => `${r.table}\t${r.key}\t${r.action}`).join('\n'),
  }
}
