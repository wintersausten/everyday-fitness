/**
 * Restore: preview, then one atomic write (BACKUP.md §7.4).
 *
 * The preview is a plan computed against this device's records. Commit runs
 * in ONE read-write transaction that re-reads the records, recomputes the
 * plan with the same choices, and writes only if it matches what the user
 * saw (fingerprint). Another tab writing in between → PlanChangedError and
 * nothing is written. Any throw inside the transaction (quota included)
 * aborts it and IndexedDB rolls everything back.
 *
 * Only Dexie calls and synchronous code run inside the transaction: awaiting
 * anything else would let IndexedDB auto-commit mid-flight.
 */
import { db } from '../db/db.ts'
import { BACKED_UP_TABLE_NAMES } from './format.ts'
import type { IncomingBackup } from './parse.ts'
import { planImport, type Choices, type ImportPlan } from './plan.ts'
import { readAllInTransaction, readSnapshot } from './snapshot.ts'

export class PlanChangedError extends Error {
  /** The plan as it stands now, for a fresh preview. */
  readonly plan: ImportPlan

  constructor(plan: ImportPlan) {
    super('Your data changed while you were reviewing this restore. Review it again.')
    this.name = 'PlanChangedError'
    this.plan = plan
  }
}

/** What a restore of `backup` would do to this device right now. Writes nothing. */
export async function previewRestore(backup: IncomingBackup, choices: Choices = {}): Promise<ImportPlan> {
  return planImport(await readSnapshot(), backup.tables, choices)
}

/**
 * Apply exactly the previewed plan, atomically. Resolves with the plan that
 * was written; rejects with PlanChangedError (or the database's error) having
 * written nothing.
 */
export function commitRestore(
  backup: IncomingBackup,
  previewed: ImportPlan,
  choices: Choices = {},
): Promise<ImportPlan> {
  const tables = BACKED_UP_TABLE_NAMES.map((name) => db.table(name))
  return db.transaction('rw', tables, async () => {
    const plan = planImport(await readAllInTransaction(), backup.tables, choices)
    if (plan.fingerprint !== previewed.fingerprint) throw new PlanChangedError(plan)
    for (const name of BACKED_UP_TABLE_NAMES) {
      if (plan.writes[name].length > 0) await db.table(name).bulkPut(plan.writes[name])
    }
    return plan
  })
}
