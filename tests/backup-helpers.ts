/** Record builders shared by the backup tests. Not a test file itself. */
import { emptyTableData, type TableData } from '../src/backup/format.ts'
import type { DayString, Entry, Goal, Initiative, Settings, Unit } from '../src/db/types.ts'
import { toKg } from '../src/lib/units.ts'

export function entry(date: DayString, value: number, updatedAt = 1, unit: Unit = 'lb'): Entry {
  const entered = { value, unit }
  return { date, weightKg: toKg(entered), entered, createdAt: updatedAt, updatedAt }
}

export function goal(value: number, unit: Unit = 'lb', targetDate?: DayString): Goal {
  return {
    targetWeightKg: toKg({ value, unit }),
    targetEntered: { value, unit },
    ...(targetDate ? { targetDate } : {}),
  }
}

export function initiative(
  id: string,
  name: string,
  startDate: DayString,
  endDate: DayString | null,
  updatedAt = 1,
  g: Goal | null = null,
): Initiative {
  return { id, name, startDate, endDate, goal: g, createdAt: updatedAt, updatedAt }
}

export function settings(patch: Partial<Settings> = {}, updatedAt = 1): Settings {
  return { id: 'app', displayUnit: 'lb', smoothing: 'ma7', chartMinSpanPct: 5, ...patch, updatedAt }
}

export function data(tables: Partial<TableData> = {}): TableData {
  return { ...emptyTableData(), ...tables }
}

/** Consecutive daily entries ending on `end`, oldest first, gently trending down. */
export function dailyEntries(end: DayString, count: number, updatedAt = 1): Entry[] {
  const out: Entry[] = []
  const [y, m, d] = end.split('-').map(Number)
  for (let i = count - 1; i >= 0; i--) {
    const day = new Date(y, m - 1, d - i)
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
    out.push(entry(date, Math.round((190 - (count - i) * 0.1) * 10) / 10, updatedAt))
  }
  return out
}
