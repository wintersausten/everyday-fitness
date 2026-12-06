import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { csvFileName, toCsv } from '../backup/csv.ts'
import { prepareBackup } from '../backup/export.ts'
import { parseLastBackup, readLastBackupRaw, recordLastBackup, subscribeLastBackup } from '../backup/lastBackup.ts'
import { readBackupFile, type IncomingBackup } from '../backup/parse.ts'
import { countEntriesChangedSince, listEntriesAsc } from '../db/entries.ts'
import { getSettings } from '../db/settings.ts'
import type { Unit } from '../db/types.ts'
import { daysAgoLabel, formatLocalDay } from '../lib/dates.ts'
import ExportSheet, { type PreparedExport } from './ExportSheet.tsx'
import RestorePreview from './RestorePreview.tsx'

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

// Module-level so ExportSheet gets a stable `prepare` and runs it once per opening.
async function prepareBackupExport(): Promise<PreparedExport> {
  const backup = await prepareBackup()
  const { entries, initiatives, settings } = backup.counts
  const contents = [
    plural(entries, 'entry', 'entries'),
    plural(initiatives, 'initiative', 'initiatives'),
    settings > 0 && 'settings',
  ].filter(Boolean)
  return {
    file: new File([backup.text], backup.fileName, { type: 'application/json' }),
    summary: `Ready: ${contents.join(' · ')}`,
    note: 'Checked: restoring this file brings back everything on this device.',
    problems: backup.problems,
  }
}

async function prepareCsvExport(): Promise<PreparedExport> {
  const [entries, settings] = await Promise.all([listEntriesAsc(), getSettings()])
  const unit = settings.displayUnit
  return {
    file: new File([toCsv(entries, unit)], csvFileName(new Date()), { type: 'text/csv' }),
    summary: `Ready: ${plural(entries.length, 'entry', 'entries')} in ${unit}`,
    note: 'A spreadsheet can’t be restored. Use Back up for that.',
  }
}

function useStoragePersisted(): boolean | undefined {
  const [persisted, setPersisted] = useState<boolean>()
  useEffect(() => {
    let live = true
    navigator.storage?.persisted?.().then(
      (value) => live && setPersisted(value),
      () => {},
    )
    return () => {
      live = false
    }
  }, [])
  return persisted
}

/** Settings → Data (BACKUP.md §12.1). */
export default function DataSection({ unit }: { unit: Unit }) {
  const [sheet, setSheet] = useState<'backup' | 'csv' | null>(null)
  const [restoring, setRestoring] = useState<IncomingBackup | null>(null)
  const [reading, setReading] = useState(false)
  const [fileError, setFileError] = useState<string>()
  const fileInput = useRef<HTMLInputElement>(null)

  const last = parseLastBackup(useSyncExternalStore(subscribeLastBackup, readLastBackupRaw, () => null))
  const lastAt = last?.at
  const changedSince = useLiveQuery(
    () => (lastAt === undefined ? null : countEntriesChangedSince(lastAt)),
    [lastAt],
  )
  const persisted = useStoragePersisted()

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // so picking the same file again still fires
    if (!file) return
    setFileError(undefined)
    setReading(true)
    readBackupFile(file)
      .then(
        (result) => {
          if (result.ok) setRestoring(result.backup)
          else setFileError(`Couldn’t restore ${file.name}: ${result.error.message}`)
        },
        (err: unknown) =>
          setFileError(`Couldn’t read ${file.name}: ${err instanceof Error ? err.message : String(err)}`),
      )
      .finally(() => setReading(false))
  }

  let status = 'Not backed up on this device yet.'
  if (last) {
    const when = daysAgoLabel(formatLocalDay(new Date(last.at)))
    status = last.confirmed ? `Last backup: ${when}` : `Last backup started ${when}`
    if (changedSince === 0) status += ' · no changes since'
    else if (changedSince) status += ` · ${plural(changedSince, 'entry', 'entries')} changed since`
  }

  return (
    <section className="settings-section">
      <h2 className="settings-heading">Data</h2>
      <p className="settings-hint">
        Back up to keep a copy of your data or move it to another device. Backups don’t keep two
        devices in sync.
      </p>
      <div className="data-actions">
        <button type="button" className="add-button" onClick={() => setSheet('backup')}>
          Back up
        </button>
        <button
          type="button"
          className="history-row data-row"
          disabled={reading}
          onClick={() => fileInput.current?.click()}
        >
          {reading ? 'Reading…' : 'Restore from backup'}
        </button>
        {/* No `accept` filter: some pickers grey out a .json file they don't
            recognize, which would block restoring. The parser rejects other files. */}
        <input
          ref={fileInput}
          type="file"
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={onPick}
        />
        <button type="button" className="history-row data-row" onClick={() => setSheet('csv')}>
          Export spreadsheet (CSV)
        </button>
      </div>
      {fileError && (
        <p className="input-error data-error" role="alert">
          {fileError}
        </p>
      )}
      <ul className="data-status">
        <li>{status}</li>
        {persisted === true && <li>Storage: protected</li>}
        {persisted === false && <li>Your browser may clear this data. Back up regularly.</li>}
      </ul>

      {restoring && (
        <RestorePreview
          backup={restoring}
          unit={unit}
          onBackUpFirst={() => setSheet('backup')}
          onClose={() => setRestoring(null)}
        />
      )}
      {/* After the preview, so "Back up this device first" opens on top of it. */}
      {sheet === 'backup' && (
        <ExportSheet
          title="Back up"
          prepare={prepareBackupExport}
          onDelivered={({ method, confirmed }) => {
            recordLastBackup({ at: Date.now(), method, confirmed })
            setSheet(null)
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'csv' && (
        <ExportSheet
          title="Export spreadsheet"
          prepare={prepareCsvExport}
          onDelivered={() => setSheet(null)}
          onClose={() => setSheet(null)}
        />
      )}
    </section>
  )
}
