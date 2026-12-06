import { describe, expect, it } from 'vitest'
import { backupNudge, NUDGE_AFTER_CHANGES, NUDGE_AFTER_DAYS } from '../src/backup/nudge.ts'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 6, 12)

/** `n` entries created and last changed at `at`. */
function stamped(n: number, at: number) {
  return Array.from({ length: n }, () => ({ createdAt: at, updatedAt: at }))
}

describe('backupNudge (BACKUP.md §14-F)', () => {
  it('stays quiet on an empty device', () => {
    expect(backupNudge({ now: NOW, entries: [] })).toBeNull()
  })

  it('never backed up: due once the oldest entry is 30 days old and 7 entries exist', () => {
    const old = NOW - NUDGE_AFTER_DAYS * DAY
    expect(backupNudge({ now: NOW, entries: stamped(NUDGE_AFTER_CHANGES, old) })).toEqual({
      kind: 'never',
      entries: 7,
    })
    // Too young, or too little data.
    expect(backupNudge({ now: NOW, entries: stamped(7, old + DAY) })).toBeNull()
    expect(backupNudge({ now: NOW, entries: stamped(6, old) })).toBeNull()
  })

  it('stale backup: needs both 30+ days and 7+ entries changed since', () => {
    const lastBackupAt = NOW - 40 * DAY
    const before = stamped(50, lastBackupAt - DAY)
    expect(backupNudge({ now: NOW, entries: [...before, ...stamped(6, NOW - DAY)], lastBackupAt })).toBeNull()
    expect(backupNudge({ now: NOW, entries: [...before, ...stamped(7, NOW - DAY)], lastBackupAt })).toEqual({
      kind: 'stale',
      lastBackupAt,
      changedSinceBackup: 7,
    })
    // Lots of changes, but the backup is recent.
    expect(
      backupNudge({ now: NOW, entries: stamped(20, NOW - DAY), lastBackupAt: NOW - 29 * DAY }),
    ).toBeNull()
  })

  it('"Not now" (or a restore) restarts the clock, but still reports changes since the backup', () => {
    const lastBackupAt = NOW - 90 * DAY
    const entries = [...stamped(10, NOW - 60 * DAY), ...stamped(3, NOW - DAY)]
    // Quieted 20 days ago: too recent.
    expect(backupNudge({ now: NOW, entries, lastBackupAt, quietSince: NOW - 20 * DAY })).toBeNull()
    // Quieted 31 days ago, but only 3 entries changed since then.
    expect(backupNudge({ now: NOW, entries, lastBackupAt, quietSince: NOW - 31 * DAY })).toBeNull()
    // Quieted 70 days ago: all 13 changed since, and the banner counts from the backup.
    expect(backupNudge({ now: NOW, entries, lastBackupAt, quietSince: NOW - 70 * DAY })).toEqual({
      kind: 'stale',
      lastBackupAt,
      changedSinceBackup: 13,
    })
  })

  it('reads old-shape records defensively', () => {
    // No stamps at all: data of unknown age, so it's due once there's enough of it.
    expect(backupNudge({ now: NOW, entries: Array.from({ length: 7 }, () => ({})) })).toEqual({
      kind: 'never',
      entries: 7,
    })
    // createdAt only.
    const createdOnly = Array.from({ length: 7 }, () => ({ createdAt: NOW - 31 * DAY }))
    expect(backupNudge({ now: NOW, entries: createdOnly })).toEqual({ kind: 'never', entries: 7 })
  })
})
