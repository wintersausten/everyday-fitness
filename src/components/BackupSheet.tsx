import { prepareBackup } from '../backup/export.ts'
import { recordLastBackup } from '../backup/lastBackup.ts'
import ExportSheet, { type PreparedExport } from './ExportSheet.tsx'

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

/** The Back up sheet (BACKUP.md §10.1): builds and checks the file, saves it, records "Last backup". */
export default function BackupSheet({ onClose }: { onClose: () => void }) {
  return (
    <ExportSheet
      title="Back up"
      prepare={prepareBackupExport}
      onDelivered={({ method, confirmed }) => {
        recordLastBackup({ at: Date.now(), method, confirmed })
        onClose()
      }}
      onClose={onClose}
    />
  )
}
