/**
 * Record validators for backup format v1 (BACKUP.md §7.5). Shared by restore
 * and by the export self-check, so "valid" has one definition.
 *
 * Each validator builds a FRESH object field by field: unknown fields never
 * reach the database, and keys like __proto__ never reach a live object.
 * Fields that older stored rows may lack (settings.smoothing,
 * settings.chartMinSpanPct, entry.entered) stay absent rather than invented —
 * the app's defensive reads supply defaults.
 */
import type { DayString, EnteredWeight, Entry, Goal, Initiative, Settings, SmoothingMode, Unit } from '../db/types.ts'
import { toKg } from '../lib/units.ts'

export type Validated<T> = { ok: true; record: T } | { ok: false; reason: string }

const UNITS: readonly Unit[] = ['kg', 'lb']
const SMOOTHING_MODES: readonly SmoothingMode[] = ['ma7', 'ema', 'off']

function ok<T>(record: T): Validated<T> {
  return { ok: true, record }
}

function bad<T>(reason: string): Validated<T> {
  return { ok: false, reason }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 'YYYY-MM-DD' naming a real calendar day (2026-02-30 fails). Not checked against
 * today: a backup from a timezone ahead of this one can carry "tomorrow". */
export function isDayString(v: unknown): v is DayString {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const [y, m, d] = v.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

/** A weight in (0, 1000), the app's input bounds, in either unit. */
function isWeight(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1000
}

/** Epoch-ms timestamp. Missing → 0, which loses every newer-wins comparison. */
function timestamp(v: unknown): number | null {
  if (v === undefined) return 0
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
}

function enteredWeight(v: unknown): EnteredWeight | null {
  if (!isObject(v)) return null
  if (!isWeight(v.value) || !UNITS.includes(v.unit as Unit)) return null
  return { value: v.value, unit: v.unit as Unit }
}

/** The app always derives kg from what was typed; a mismatch means corruption or tampering. */
function matchesKg(entered: EnteredWeight, kg: number): boolean {
  return Math.abs(toKg(entered) - kg) <= 1e-9 * Math.max(1, Math.abs(kg))
}

export function validateEntry(raw: unknown): Validated<Entry> {
  if (!isObject(raw)) return bad('not an entry record')
  if (!isDayString(raw.date)) return bad('date is not a valid YYYY-MM-DD day')
  if (!isWeight(raw.weightKg)) return bad('weightKg is not a number between 0 and 1000')
  let entered: EnteredWeight | undefined
  if (raw.entered !== undefined) {
    const parsed = enteredWeight(raw.entered)
    if (!parsed) return bad('entered weight is malformed')
    if (!matchesKg(parsed, raw.weightKg)) return bad('entered weight does not match weightKg')
    entered = parsed
  }
  const createdAt = timestamp(raw.createdAt)
  const updatedAt = timestamp(raw.updatedAt)
  if (createdAt === null || updatedAt === null) return bad('timestamps are malformed')
  // `entered` may be absent on a hand-made record; reads default it (displayWeight).
  const record = { date: raw.date, weightKg: raw.weightKg, ...(entered ? { entered } : {}), createdAt, updatedAt }
  return ok(record as Entry)
}

function validateGoal(raw: unknown): Goal | null | 'invalid' {
  if (raw === null || raw === undefined) return null
  if (!isObject(raw)) return 'invalid'
  if (!isWeight(raw.targetWeightKg)) return 'invalid'
  const targetEntered = enteredWeight(raw.targetEntered)
  if (!targetEntered || !matchesKg(targetEntered, raw.targetWeightKg)) return 'invalid'
  if (raw.targetDate !== undefined && !isDayString(raw.targetDate)) return 'invalid'
  return {
    targetWeightKg: raw.targetWeightKg,
    targetEntered,
    ...(raw.targetDate !== undefined ? { targetDate: raw.targetDate as DayString } : {}),
  }
}

export function validateInitiative(raw: unknown): Validated<Initiative> {
  if (!isObject(raw)) return bad('not an initiative record')
  if (typeof raw.id !== 'string' || raw.id === '') return bad('id is missing')
  if (typeof raw.name !== 'string' || raw.name.trim() === '') return bad('name is missing')
  if (!isDayString(raw.startDate)) return bad('start date is not a valid day')
  if (raw.endDate !== null && !isDayString(raw.endDate)) return bad('end date is not a valid day')
  if (raw.endDate !== null && raw.endDate < raw.startDate) return bad('ends before it starts')
  const goal = validateGoal(raw.goal)
  if (goal === 'invalid') return bad('goal is malformed')
  const createdAt = timestamp(raw.createdAt)
  const updatedAt = timestamp(raw.updatedAt)
  if (createdAt === null || updatedAt === null) return bad('timestamps are malformed')
  return ok({
    id: raw.id,
    name: raw.name,
    startDate: raw.startDate,
    endDate: raw.endDate,
    goal,
    createdAt,
    updatedAt,
  })
}

export function validateSettings(raw: unknown): Validated<Settings> {
  if (!isObject(raw)) return bad('not a settings record')
  if (raw.id !== 'app') return bad('not the app settings record')
  const record: Record<string, unknown> = { id: 'app' }
  if (raw.displayUnit !== undefined) {
    if (!UNITS.includes(raw.displayUnit as Unit)) return bad('display unit is not kg or lb')
    record.displayUnit = raw.displayUnit
  }
  if (raw.smoothing !== undefined) {
    if (!SMOOTHING_MODES.includes(raw.smoothing as SmoothingMode)) return bad('smoothing mode is unknown')
    record.smoothing = raw.smoothing
  }
  if (raw.chartMinSpanPct !== undefined) {
    // The app clamps on read (clampMinSpanPct); only reject what can't be a percentage.
    const pct = raw.chartMinSpanPct
    if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0 || pct > 100) {
      return bad('chart scale is not a percentage')
    }
    record.chartMinSpanPct = pct
  }
  const updatedAt = timestamp(raw.updatedAt)
  if (updatedAt === null) return bad('timestamps are malformed')
  record.updatedAt = updatedAt
  // Older rows lack smoothing/chartMinSpanPct; getSettings() defaults them.
  return ok(record as unknown as Settings)
}
