import { useState, useSyncExternalStore } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  parseLastBackup,
  parseNudgeQuiet,
  quietBackupNudge,
  readLastBackupRaw,
  readNudgeQuietRaw,
  subscribeLastBackup,
} from '../backup/lastBackup.ts'
import { backupNudge } from '../backup/nudge.ts'
import { listEntriesAsc } from '../db/entries.ts'
import { daysAgoLabel, formatLocalDay } from '../lib/dates.ts'
import BackupSheet from './BackupSheet.tsx'

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * Dismissible banner (BACKUP.md §14-F) once a backup is 30+ days old and 7+
 * entries have changed since. "Not now" restarts the clock; so does backing up.
 */
export default function BackupReminder() {
  const [sheetOpen, setSheetOpen] = useState(false)
  const last = parseLastBackup(useSyncExternalStore(subscribeLastBackup, readLastBackupRaw, () => null))
  const quietSince = parseNudgeQuiet(useSyncExternalStore(subscribeLastBackup, readNudgeQuietRaw, () => null))
  const entries = useLiveQuery(listEntriesAsc, [])

  // Date.now() at render: the banner only needs day resolution, and a live
  // entry write re-renders it anyway.
  const nudge = entries
    ? backupNudge({ now: Date.now(), entries, lastBackupAt: last?.at, quietSince })
    : null

  if (!nudge && !sheetOpen) return null
  return (
    <>
      {nudge && (
        <aside className="backup-reminder" aria-label="Backup reminder">
          <p>
            {nudge.kind === 'never'
              ? `Your ${plural(nudge.entries, 'entry is', 'entries are')} only saved in this browser. Back up to keep a copy.`
              : `Last backup ${daysAgoLabel(formatLocalDay(new Date(nudge.lastBackupAt)))} · ${plural(nudge.changedSinceBackup, 'entry', 'entries')} changed since.`}
          </p>
          <div className="backup-reminder-actions">
            <button type="button" className="secondary-button" onClick={() => setSheetOpen(true)}>
              Back up
            </button>
            <button type="button" className="cancel-button" onClick={() => quietBackupNudge()}>
              Not now
            </button>
          </div>
        </aside>
      )}
      {sheetOpen && <BackupSheet onClose={() => setSheetOpen(false)} />}
    </>
  )
}
