/**
 * Spreadsheet export (BACKUP.md §11). Export-only and deliberately lossy:
 * entries in the current display unit, one decimal. Not a backup.
 */
import type { Entry, Unit } from '../db/types.ts'
import { formatLocalDay } from '../lib/dates.ts'
import { displayWeight } from '../lib/units.ts'

/**
 * RFC 4180: header row, CRLF line endings. Weights go through displayWeight
 * (the typed value verbatim when units match) and toFixed, never locale
 * formatting, so the decimal separator is always '.'. Every cell is a date,
 * number or unit, so nothing needs quoting; text columns added later must be
 * quoted and guarded against formula injection (leading = + - @).
 */
export function toCsv(entries: Entry[], unit: Unit): string {
  const rows = [...entries]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((e) => `${e.date},${displayWeight(e, unit).toFixed(1)},${unit}`)
  return ['date,weight,unit', ...rows].map((line) => `${line}\r\n`).join('')
}

/** everyday-fitness-2026-12-05.csv, local date. */
export function csvFileName(now: Date): string {
  return `everyday-fitness-${formatLocalDay(now)}.csv`
}
