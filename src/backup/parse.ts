/**
 * Backup file → validated records (BACKUP.md §7.1–§7.3). Pure apart from
 * reading the File; nothing here writes to the database. The export
 * self-check runs every backup through this same code before the user can
 * save it.
 *
 * Outcomes:
 * - file-level problems (unreadable, not a backup, newer format) → refused
 * - checksum mismatch or missing → `integrity` says so; the preview warns
 * - individual bad records → skipped and listed in `invalid`
 */
import { canonicalJson, sha256Hex } from './canonical.ts'
import {
  APP_ID,
  BACKED_UP_TABLE_NAMES,
  BACKUP_KIND,
  CHECKSUM_ALGORITHM,
  FORMAT_VERSION,
  MAX_BACKUP_BYTES,
  emptyTableData,
  type BackedUpTableName,
  type TableData,
} from './format.ts'
import { specFor } from './registry.ts'
import { upgradeData, type FormatData } from './upgrade.ts'

export type FileErrorCode = 'too-large' | 'not-text' | 'not-json' | 'not-backup' | 'newer-version' | 'damaged'

export interface FileError {
  code: FileErrorCode
  message: string
}

/** verified: checksum matches. mismatch: changed after export. absent: nothing to check. */
export type Integrity = 'verified' | 'mismatch' | 'absent'

export interface InvalidRecord {
  table: string
  /** The record's key when it has a readable one (a date or id). */
  key?: string
  /** 1-based position in the file's list, when the record is a single row. */
  position?: number
  reason: string
}

export interface IncomingBackup {
  /** Valid, de-duplicated records in the current format's shape. */
  tables: TableData
  invalid: InvalidRecord[]
  source: {
    fileName: string
    exportedAt: string | null
    formatVersion: number
    integrity: Integrity
  }
}

export type ParseResult = { ok: true; backup: IncomingBackup } | { ok: false; error: FileError }

const MESSAGES: Record<FileErrorCode, string> = {
  'too-large': 'This file is too large to be an Everyday Fitness backup.',
  'not-text': 'This file isn’t readable text. It may be damaged, or it isn’t a backup.',
  'not-json': 'This file is damaged or isn’t an Everyday Fitness backup.',
  'not-backup': 'This isn’t an Everyday Fitness backup.',
  'newer-version':
    'This backup was made by a newer version of Everyday Fitness. Reload the app to update, then restore again.',
  damaged: 'This backup is damaged and can’t be restored.',
}

function fail(code: FileErrorCode): ParseResult {
  return { ok: false, error: { code, message: MESSAGES[code] } }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** A readable key for listing a bad record: its date or id, if it has one. */
function keyHint(raw: unknown): string | undefined {
  if (!isObject(raw)) return undefined
  if (typeof raw.date === 'string') return raw.date
  if (typeof raw.id === 'string') return raw.id
  return undefined
}

function updatedAtOf(record: unknown): number {
  const v = (record as { updatedAt?: unknown }).updatedAt
  return typeof v === 'number' ? v : 0
}

/** Blob bytes; FileReader where Blob.arrayBuffer is missing (Safari < 14, jsdom). */
function readBytes(file: Blob): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer().then((b) => new Uint8Array(b))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'))
    reader.readAsArrayBuffer(file)
  })
}

/** Read a picked file. Oversized files are refused before any bytes are read. */
export async function readBackupFile(file: File): Promise<ParseResult> {
  if (file.size > MAX_BACKUP_BYTES) return fail('too-large')
  return parseBackupBytes(await readBytes(file), file.name)
}

export function parseBackupBytes(bytes: Uint8Array, fileName: string): ParseResult {
  if (bytes.byteLength > MAX_BACKUP_BYTES) return fail('too-large')
  let text: string
  try {
    // fatal: invalid UTF-8 is an error, not silently replaced with U+FFFD
    // (which would corrupt initiative names). A leading BOM is stripped.
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return fail('not-text')
  }
  return parseBackupText(text, fileName)
}

export function parseBackupText(text: string, fileName: string): ParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch {
    return fail('not-json')
  }
  if (!isObject(parsed) || parsed.app !== APP_ID || parsed.kind !== BACKUP_KIND) return fail('not-backup')
  const version = parsed.formatVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return fail('not-backup')
  if (version > FORMAT_VERSION) return fail('newer-version')
  if (!isObject(parsed.data)) return fail('damaged')
  const rawData = parsed.data
  for (const value of Object.values(rawData)) if (!Array.isArray(value)) return fail('damaged')

  const integrity = checkIntegrity(parsed, rawData)

  let data: FormatData
  try {
    data = upgradeData(rawData, version)
  } catch {
    return fail('damaged')
  }

  const tables = emptyTableData()
  const invalid: InvalidRecord[] = []
  for (const [name, rows] of Object.entries(data)) {
    if (!(BACKED_UP_TABLE_NAMES as readonly string[]).includes(name)) {
      const count = Array.isArray(rows) ? rows.length : 0
      invalid.push({ table: name, reason: `${count} record${count === 1 ? '' : 's'} this app doesn’t know about` })
      continue
    }
    const table = name as BackedUpTableName
    validateTable(table, Array.isArray(rows) ? rows : [], tables, invalid)
  }

  return {
    ok: true,
    backup: {
      tables,
      invalid,
      source: {
        fileName,
        exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
        formatVersion: version,
        integrity,
      },
    },
  }
}

/** Checksum over the canonical form of `data` as written; record counts as a cross-check. */
function checkIntegrity(envelope: Record<string, unknown>, rawData: Record<string, unknown>): Integrity {
  const checksum = envelope.checksum
  if (
    !isObject(checksum) ||
    checksum.algorithm !== CHECKSUM_ALGORITHM ||
    typeof checksum.value !== 'string'
  ) {
    return 'absent'
  }
  if (sha256Hex(canonicalJson(rawData)) !== checksum.value.toLowerCase()) return 'mismatch'
  // Counts sit outside the checksummed data; disagreement means the file was edited.
  if (isObject(envelope.counts)) {
    for (const [name, count] of Object.entries(envelope.counts)) {
      const rows = rawData[name]
      if (typeof count === 'number' && (!Array.isArray(rows) || rows.length !== count)) return 'mismatch'
    }
  }
  return 'verified'
}

/** Validate every row; within the file, one record per key — the newer wins. */
function validateTable(
  table: BackedUpTableName,
  rows: unknown[],
  out: TableData,
  invalid: InvalidRecord[],
): void {
  const spec = specFor(table)
  const byKey = new Map<string, { record: unknown; position: number }>()
  rows.forEach((raw, i) => {
    const position = i + 1
    const result = spec.validate(raw)
    if (!result.ok) {
      invalid.push({ table, key: keyHint(raw), position, reason: result.reason })
      return
    }
    const key = spec.keyOf(result.record)
    const seen = byKey.get(key)
    if (!seen) {
      byKey.set(key, { record: result.record, position })
      return
    }
    const [kept, dropped] =
      updatedAtOf(result.record) > updatedAtOf(seen.record)
        ? [{ record: result.record, position }, seen]
        : [seen, { record: result.record, position }]
    byKey.set(key, kept)
    invalid.push({ table, key, position: dropped.position, reason: 'appears twice in this file; kept the newer one' })
  })
  out[table] = [...byKey.values()].map((v) => v.record)
}
