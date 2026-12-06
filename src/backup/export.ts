/**
 * Export pipeline (BACKUP.md §6): snapshot → serialize → self-verify.
 * Delivery (save / share / download) and the "Last backup" marker live in the
 * UI layer; nothing here writes anything.
 */
import { formatLocalDay } from '../lib/dates.ts'
import { canonicalEqual, canonicalJson, sha256Hex } from './canonical.ts'
import {
  ABOUT_TEXT,
  APP_ID,
  BACKED_UP_TABLE_NAMES,
  BACKUP_KIND,
  CHECKSUM_ALGORITHM,
  CHECKSUM_OF,
  FORMAT_VERSION,
  emptyTableData,
  type BackedUpTableName,
  type BackupEnvelope,
  type TableData,
} from './format.ts'
import { parseBackupText } from './parse.ts'
import { planImport } from './plan.ts'
import { specFor } from './registry.ts'
import { readSnapshot } from './snapshot.ts'

export interface PreparedBackup {
  text: string
  fileName: string
  exportedAt: string
  counts: Record<BackedUpTableName, number>
  /** Self-check findings, one line each. Empty means the file restores this device exactly. */
  problems: string[]
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** everyday-fitness-backup-2026-12-05-1804.json, in local time. */
export function backupFileName(now: Date): string {
  return `everyday-fitness-backup-${formatLocalDay(now)}-${pad2(now.getHours())}${pad2(now.getMinutes())}.json`
}

/** Deterministic file text for a snapshot: tables sorted, checksum over canonical data. */
export function serializeBackup(
  snapshot: TableData,
  now: Date,
  build: string = __BUILD_ID__,
): { text: string; envelope: BackupEnvelope } {
  const data = emptyTableData()
  const counts = {} as Record<BackedUpTableName, number>
  for (const table of BACKED_UP_TABLE_NAMES) {
    const spec = specFor(table)
    data[table] = [...snapshot[table]].sort((a, b) => spec.compare(a, b))
    counts[table] = data[table].length
  }
  const envelope: BackupEnvelope = {
    app: APP_ID,
    kind: BACKUP_KIND,
    formatVersion: FORMAT_VERSION,
    exportedAt: now.toISOString(),
    exportedBy: { build },
    about: ABOUT_TEXT,
    counts,
    checksum: { algorithm: CHECKSUM_ALGORITHM, of: CHECKSUM_OF, value: sha256Hex(canonicalJson(data)) },
    data,
  }
  return { text: `${JSON.stringify(envelope, null, 2)}\n`, envelope }
}

/**
 * Self-verify (I2): run the exact file text through the restore path and
 * confirm every snapshot record would come back identical on an empty device.
 * Catches a field the validator doesn't know about, a corrupt stored value
 * (NaN serializes as null), and anything else that would make a restore lossy.
 */
export function verifyBackup(text: string, snapshot: TableData): string[] {
  const parsed = parseBackupText(text, 'self-check')
  if (!parsed.ok) return [parsed.error.message]
  const { tables, invalid, source } = parsed.backup
  const problems = new Map<string, string>()
  if (source.integrity !== 'verified') problems.set('checksum', 'The file’s checksum doesn’t verify.')
  for (const bad of invalid) {
    problems.set(`${bad.table}:${bad.key ?? bad.position}`, `${bad.table} ${bad.key ?? `#${bad.position}`}: ${bad.reason}`)
  }
  const plan = planImport(emptyTableData(), tables)
  for (const table of BACKED_UP_TABLE_NAMES) {
    const spec = specFor(table)
    const restored = new Map(plan.writes[table].map((r) => [spec.keyOf(r), r]))
    for (const record of snapshot[table]) {
      const key = spec.keyOf(record)
      const id = `${table}:${key}`
      if (problems.has(id)) continue
      const back = restored.get(key)
      if (!back) problems.set(id, `${table} ${key}: would not be restored`)
      else if (!canonicalEqual(back, record)) problems.set(id, `${table} ${key}: would not restore identically`)
    }
  }
  return [...problems.values()]
}

/** Read, serialize and verify a backup of this device, ready to hand to the user. */
export async function prepareBackup(now: Date = new Date()): Promise<PreparedBackup> {
  const snapshot = await readSnapshot()
  const { text, envelope } = serializeBackup(snapshot, now)
  return {
    text,
    fileName: backupFileName(now),
    exportedAt: envelope.exportedAt,
    counts: envelope.counts,
    problems: verifyBackup(text, snapshot),
  }
}
