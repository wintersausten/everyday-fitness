import { db } from './db.ts'
import { formatSpan, validateNoOverlap } from './initiatives.ts'
import { DEFAULT_SETTINGS } from './settings.ts'
import type { DayString, EnteredWeight, Entry, Goal, Initiative, Settings, Unit } from './types.ts'
import { displayWeight } from '../lib/units.ts'

/**
 * Backup format version (SPEC §6.2). Bump only when the backup's shape changes,
 * and add the matching transform to `upgradeBackup` so older files still import.
 */
export const BACKUP_SCHEMA_VERSION = 1

const APP_ID = 'everyday-fitness'

export interface Snapshot {
  entries: Entry[]
  initiatives: Initiative[]
  settings: Settings
}

export interface Backup extends Snapshot {
  app: typeof APP_ID
  schemaVersion: number
  exportedAt: string
}

/** Everything a backup needs, read in one consistent transaction. */
export function readSnapshot(): Promise<Snapshot> {
  return db.transaction('r', db.entries, db.initiatives, db.settings, async () => {
    const [entries, initiatives, stored] = await Promise.all([
      db.entries.orderBy('date').toArray(),
      db.initiatives.orderBy('startDate').toArray(),
      db.settings.get('app'),
    ])
    return { entries, initiatives, settings: { ...DEFAULT_SETTINGS, ...stored, id: 'app' } }
  })
}

// ---------------------------------------------------------------- export ----

/** Full-fidelity JSON backup (§6.2). Pure — the caller supplies the snapshot and clock. */
export function serializeBackup(snapshot: Snapshot, now: Date = new Date()): string {
  const backup: Backup = {
    app: APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: now.toISOString(), // an instant, not a day — UTC is correct here
    entries: snapshot.entries,
    initiatives: snapshot.initiatives,
    settings: snapshot.settings,
  }
  return JSON.stringify(backup, null, 2)
}

/**
 * Lossy CSV export (§6.1): one row per entry in date order, weight in the
 * current display unit to 0.1. Entries only — no initiatives or settings.
 */
export function serializeCsv(entries: Entry[], unit: Unit): string {
  const rows = [...entries]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((e) => `${e.date},${displayWeight(e, unit).toFixed(1)},${unit}`)
  return ['date,weight,unit', ...rows].join('\n') + '\n'
}

export function backupFilename(day: DayString): string {
  return `everyday-fitness-backup-${day}.json`
}

export function csvFilename(day: DayString): string {
  return `everyday-fitness-${day}.csv`
}

// ---------------------------------------------------------------- import ----

/** A user-facing import failure. The message is shown verbatim. */
export class ImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImportError'
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
function isDay(v: unknown): v is DayString {
  return typeof v === 'string' && DAY_RE.test(v)
}
function isUnit(v: unknown): v is Unit {
  return v === 'kg' || v === 'lb'
}
function isPositive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
}
function timestamp(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function parseEntered(v: unknown): EnteredWeight | undefined {
  if (isObject(v) && isPositive(v.value) && isUnit(v.unit)) return { value: v.value, unit: v.unit }
  return undefined
}

function parseEntry(v: unknown, index: number): Entry {
  if (!isObject(v) || !isDay(v.date) || !isPositive(v.weightKg)) {
    throw new ImportError(`This backup has an unreadable weight entry (#${index + 1}).`)
  }
  // `entered` is display fidelity only; fall back to the canonical kg if it's missing.
  const entered = parseEntered(v.entered) ?? { value: v.weightKg, unit: 'kg' }
  return {
    date: v.date,
    weightKg: v.weightKg,
    entered,
    createdAt: timestamp(v.createdAt),
    updatedAt: timestamp(v.updatedAt),
  }
}

function parseGoal(v: unknown): Goal | null {
  if (!isObject(v)) return null
  const targetEntered = parseEntered(v.targetEntered)
  if (!isPositive(v.targetWeightKg) || !targetEntered) return null
  const goal: Goal = { targetWeightKg: v.targetWeightKg, targetEntered }
  if (isDay(v.targetDate)) goal.targetDate = v.targetDate
  return goal
}

function parseInitiative(v: unknown, index: number): Initiative {
  if (
    !isObject(v) ||
    typeof v.id !== 'string' ||
    v.id === '' ||
    typeof v.name !== 'string' ||
    !isDay(v.startDate) ||
    !(v.endDate === null || v.endDate === undefined || isDay(v.endDate))
  ) {
    throw new ImportError(`This backup has an unreadable initiative (#${index + 1}).`)
  }
  const endDate = v.endDate ?? null
  if (endDate !== null && endDate < v.startDate) {
    throw new ImportError(`‘${v.name}’ in this backup ends before it starts.`)
  }
  return {
    id: v.id,
    name: v.name,
    startDate: v.startDate,
    endDate,
    goal: parseGoal(v.goal),
    createdAt: timestamp(v.createdAt),
    updatedAt: timestamp(v.updatedAt),
  }
}

/** Settings are read field by field; anything missing or invalid takes the default. */
function parseSettings(v: unknown): Settings | null {
  if (!isObject(v)) return null
  const s: Settings = { ...DEFAULT_SETTINGS, updatedAt: timestamp(v.updatedAt) }
  if (isUnit(v.displayUnit)) s.displayUnit = v.displayUnit
  if (v.smoothing === 'ma7' || v.smoothing === 'ema' || v.smoothing === 'off') s.smoothing = v.smoothing
  if (typeof v.chartMinSpanPct === 'number' && Number.isFinite(v.chartMinSpanPct)) {
    s.chartMinSpanPct = v.chartMinSpanPct
  }
  return s
}

/**
 * Bring an older backup up to the current shape (§6.3 step 2). Version 1 is
 * the only version so far, so this is the identity; future versions add their
 * transforms here, sharing code with the matching Dexie .upgrade().
 */
function upgradeBackup(raw: Record<string, unknown>): Record<string, unknown> {
  return raw
}

/** Parse and validate a backup file's text (§6.3 step 1–2). Throws ImportError. */
export function parseBackup(text: string): Backup {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ImportError('That file isn’t a valid backup — it couldn’t be read as JSON.')
  }
  if (!isObject(raw) || raw.app !== APP_ID) {
    throw new ImportError('That file isn’t an Everyday Fitness backup.')
  }
  const version = raw.schemaVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new ImportError('This backup has no readable version number.')
  }
  if (version > BACKUP_SCHEMA_VERSION) {
    throw new ImportError(
      'This backup was made by a newer version of the app. Update the app (close and reopen it), then import again.',
    )
  }
  const upgraded = upgradeBackup(raw)
  if (!Array.isArray(upgraded.entries) || !Array.isArray(upgraded.initiatives)) {
    throw new ImportError('This backup is missing its entries or initiatives.')
  }
  return {
    app: APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: typeof upgraded.exportedAt === 'string' ? upgraded.exportedAt : '',
    entries: upgraded.entries.map(parseEntry),
    initiatives: upgraded.initiatives.map(parseInitiative),
    settings: parseSettings(upgraded.settings) ?? { ...DEFAULT_SETTINGS },
  }
}

export interface ImportResult {
  entriesAdded: number
  entriesUpdated: number
  initiativesAdded: number
  initiativesUpdated: number
  settingsUpdated: boolean
}

/**
 * Last-write-wins merge by key: the incoming record replaces the local one
 * wholesale only when its updatedAt is strictly newer. Returns the records to
 * write and how many of them were new keys.
 */
function mergeByKey<T extends { updatedAt: number }>(
  local: T[],
  incoming: T[],
  key: (r: T) => string,
): { writes: T[]; added: number; updated: number; merged: Map<string, T> } {
  const merged = new Map(local.map((r) => [key(r), r]))
  const writes: T[] = []
  let added = 0
  let updated = 0
  for (const r of incoming) {
    const existing = merged.get(key(r))
    if (!existing) added++
    else if (r.updatedAt > existing.updatedAt) updated++
    else continue
    merged.set(key(r), r)
    writes.push(r)
  }
  return { writes, added, updated, merged }
}

/** First pair of overlapping initiatives in a set, if any. */
function findOverlap(all: Initiative[]): [Initiative, Initiative] | undefined {
  for (const candidate of all) {
    const conflict = validateNoOverlap(candidate, all)
    if (conflict) return [candidate, conflict]
  }
  return undefined
}

/**
 * Merge a parsed backup into the database (§6.3 steps 3–4) inside one
 * transaction. If the merged initiatives would overlap, nothing at all is
 * written — entries included — and an ImportError names the conflict.
 */
export function mergeBackup(backup: Backup): Promise<ImportResult> {
  return db.transaction('rw', db.entries, db.initiatives, db.settings, async () => {
    const [localEntries, localInitiatives, localSettings] = await Promise.all([
      db.entries.toArray(),
      db.initiatives.toArray(),
      db.settings.get('app'),
    ])

    const entries = mergeByKey(localEntries, backup.entries, (e) => e.date)
    const initiatives = mergeByKey(localInitiatives, backup.initiatives, (i) => i.id)

    const overlap = findOverlap([...initiatives.merged.values()])
    if (overlap) {
      const [a, b] = overlap
      throw new ImportError(
        `‘${a.name}’ (${formatSpan(a)}) overlaps ‘${b.name}’ (${formatSpan(b)}). ` +
          'Fix dates on one device, re-export, and import again.',
      )
    }

    const settingsUpdated = !localSettings || backup.settings.updatedAt > localSettings.updatedAt

    await db.entries.bulkPut(entries.writes)
    await db.initiatives.bulkPut(initiatives.writes)
    if (settingsUpdated) await db.settings.put({ ...backup.settings, id: 'app' })

    return {
      entriesAdded: entries.added,
      entriesUpdated: entries.updated,
      initiativesAdded: initiatives.added,
      initiativesUpdated: initiatives.updated,
      settingsUpdated,
    }
  })
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** "Imported: 214 entries (12 updated), 3 initiatives." (§6.3 step 5) */
export function describeImport(r: ImportResult): string {
  const entryCount = r.entriesAdded + r.entriesUpdated
  const initiativeCount = r.initiativesAdded + r.initiativesUpdated
  if (entryCount === 0 && initiativeCount === 0 && !r.settingsUpdated) {
    return 'Nothing to import — this device already has everything in that backup.'
  }
  const entries = plural(entryCount, 'entry').replace(/entrys$/, 'entries')
  const entryDetail = r.entriesUpdated > 0 ? ` (${r.entriesUpdated} updated)` : ''
  return `Imported: ${entries}${entryDetail}, ${plural(initiativeCount, 'initiative')}.`
}

/** Blob.text(), with a FileReader fallback for engines that lack it. */
function readText(file: Blob): Promise<string> {
  if (typeof file.text === 'function') return file.text()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new ImportError('That file couldn’t be read.'))
    reader.readAsText(file)
  })
}

/** Read a picked file, parse it, merge it. Throws ImportError with a user-facing message. */
export async function importBackupFile(file: Blob): Promise<ImportResult> {
  return mergeBackup(parseBackup(await readText(file)))
}
