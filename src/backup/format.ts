/**
 * Backup file format. See BACKUP.md §4–§5.
 *
 * FORMAT_VERSION is independent of the Dexie schema version. Bump it whenever
 * the fields, their meaning, or the key of any backed-up record change —
 * including a new optional field — and add an upgrade step (upgrade.ts) plus a
 * frozen fixture (tests/fixtures/backups/). Shipped fixtures are never edited.
 */
export const APP_ID = 'everyday-fitness'
export const BACKUP_KIND = 'backup'
export const FORMAT_VERSION = 1

/** Files above this are refused unread. Ten years of daily entries is < 1 MB. */
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024

export const CHECKSUM_ALGORITHM = 'SHA-256'
export const CHECKSUM_OF = 'canonical-json(data)'

export const ABOUT_TEXT =
  'Everyday Fitness backup. Restore it in the app: Settings → Data → Restore from backup. ' +
  "weightKg is the canonical weight; 'entered' is exactly what was typed."

/** The tables a backup carries, in the order they appear in the file. */
export const BACKED_UP_TABLE_NAMES = ['entries', 'initiatives', 'settings'] as const
export type BackedUpTableName = (typeof BACKED_UP_TABLE_NAMES)[number]

/** Raw records per table, exactly as stored or as read from a file. */
export type TableData = Record<BackedUpTableName, unknown[]>

export interface BackupEnvelope {
  app: typeof APP_ID
  kind: typeof BACKUP_KIND
  formatVersion: number
  exportedAt: string
  exportedBy: { build: string }
  about: string
  counts: Record<BackedUpTableName, number>
  checksum: { algorithm: typeof CHECKSUM_ALGORITHM; of: typeof CHECKSUM_OF; value: string }
  data: TableData
}

export function emptyTableData(): TableData {
  return { entries: [], initiatives: [], settings: [] }
}
