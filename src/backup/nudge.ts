/**
 * The backup reminder (BACKUP.md §14-F): a dismissible banner once a backup is
 * both old and missing real work. PURE, so the thresholds are unit-testable.
 *
 * Baseline = the latest of: the last backup, the last "Not now", the last
 * completed restore (that data is already in a file). With none of those, the
 * oldest entry's creation time: when this device started holding data.
 */
export const NUDGE_AFTER_DAYS = 30
export const NUDGE_AFTER_CHANGES = 7

const DAY_MS = 86_400_000

export type BackupNudge =
  | { kind: 'never'; entries: number }
  | { kind: 'stale'; lastBackupAt: number; changedSinceBackup: number }

interface Stamped {
  createdAt?: unknown
  updatedAt?: unknown
}

function stamp(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/** When the record last changed; old-shape records may lack either stamp. */
function changedAt(e: Stamped): number | undefined {
  return stamp(e.updatedAt) ?? stamp(e.createdAt)
}

export function backupNudge(input: {
  now: number
  entries: readonly Stamped[]
  lastBackupAt?: number
  /** Last "Not now" or completed restore. */
  quietSince?: number
}): BackupNudge | null {
  const { now, entries, lastBackupAt, quietSince } = input
  if (entries.length === 0) return null

  let baseline = Math.max(lastBackupAt ?? -Infinity, quietSince ?? -Infinity)
  if (baseline === -Infinity) {
    const created = entries.map((e) => stamp(e.createdAt) ?? changedAt(e)).filter((t) => t !== undefined)
    // No usable stamps at all: old data of unknown age, so it's due.
    baseline = created.length > 0 ? Math.min(...created) : -Infinity
  }
  if (now - baseline < NUDGE_AFTER_DAYS * DAY_MS) return null

  const changed = entries.filter((e) => (changedAt(e) ?? Infinity) >= baseline).length
  if (changed < NUDGE_AFTER_CHANGES) return null

  if (lastBackupAt === undefined) return { kind: 'never', entries: entries.length }
  return {
    kind: 'stale',
    lastBackupAt,
    changedSinceBackup: entries.filter((e) => (changedAt(e) ?? Infinity) > lastBackupAt).length,
  }
}
