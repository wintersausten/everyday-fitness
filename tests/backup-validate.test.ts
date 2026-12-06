import { describe, expect, it } from 'vitest'
import {
  isDayString,
  validateEntry,
  validateInitiative,
  validateSettings,
  type Validated,
} from '../src/backup/validate.ts'
import { KG_PER_LB } from '../src/lib/units.ts'

const goodEntry = {
  date: '2026-07-12',
  weightKg: 181.6 * KG_PER_LB,
  entered: { value: 181.6, unit: 'lb' },
  createdAt: 1,
  updatedAt: 2,
}

const goodInitiative = {
  id: 'a1',
  name: 'Cut 2026',
  startDate: '2026-01-05',
  endDate: null,
  goal: { targetWeightKg: 170 * KG_PER_LB, targetEntered: { value: 170, unit: 'lb' } },
  createdAt: 1,
  updatedAt: 2,
}

function reason(result: Validated<unknown>): string | undefined {
  return result.ok ? undefined : result.reason
}

describe('isDayString', () => {
  it('accepts real calendar days only', () => {
    expect(isDayString('2026-07-12')).toBe(true)
    expect(isDayString('2024-02-29')).toBe(true) // leap year
    expect(isDayString('2026-02-29')).toBe(false)
    expect(isDayString('2026-02-30')).toBe(false)
    expect(isDayString('2026-13-01')).toBe(false)
    expect(isDayString('2026-7-12')).toBe(false)
    expect(isDayString('2026-07-12T00:00')).toBe(false)
    expect(isDayString(20260712)).toBe(false)
  })
})

describe('validateEntry', () => {
  it('accepts a well-formed entry and returns a fresh copy', () => {
    const result = validateEntry(goodEntry)
    expect(result).toEqual({ ok: true, record: goodEntry })
    if (result.ok) expect(result.record).not.toBe(goodEntry)
  })

  it('drops unknown fields, including __proto__', () => {
    const raw = JSON.parse(
      JSON.stringify({ ...goodEntry, note: 'extra' }).replace('{', '{"__proto__":{"polluted":true},'),
    )
    const result = validateEntry(raw)
    expect(result.ok && Object.keys(result.record).sort()).toEqual(
      ['createdAt', 'date', 'entered', 'updatedAt', 'weightKg'],
    )
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('rejects impossible dates and unusable weights', () => {
    expect(reason(validateEntry({ ...goodEntry, date: '2026-02-30' }))).toMatch(/date/)
    expect(reason(validateEntry({ ...goodEntry, weightKg: null }))).toMatch(/weightKg/)
    expect(reason(validateEntry({ ...goodEntry, weightKg: '82' }))).toMatch(/weightKg/)
    expect(reason(validateEntry({ ...goodEntry, weightKg: 0 }))).toMatch(/weightKg/)
    expect(validateEntry(null).ok).toBe(false)
    expect(validateEntry([goodEntry]).ok).toBe(false)
  })

  it('rejects an entered weight that disagrees with weightKg', () => {
    expect(reason(validateEntry({ ...goodEntry, entered: { value: 181.7, unit: 'lb' } }))).toMatch(
      /does not match/,
    )
    expect(reason(validateEntry({ ...goodEntry, entered: { value: 181.6, unit: 'stone' } }))).toMatch(
      /malformed/,
    )
  })

  it('keeps an entry without `entered` and without inventing one', () => {
    const { entered: _entered, ...bare } = goodEntry
    const result = validateEntry(bare)
    expect(result.ok && 'entered' in result.record).toBe(false)
  })

  it('defaults missing timestamps to 0 but rejects malformed ones', () => {
    const result = validateEntry({ date: '2026-07-12', weightKg: 80 })
    expect(result.ok && result.record).toMatchObject({ createdAt: 0, updatedAt: 0 })
    expect(validateEntry({ ...goodEntry, updatedAt: -5 }).ok).toBe(false)
    expect(validateEntry({ ...goodEntry, updatedAt: 'yesterday' }).ok).toBe(false)
  })
})

describe('validateInitiative', () => {
  it('accepts a well-formed initiative', () => {
    expect(validateInitiative(goodInitiative)).toEqual({ ok: true, record: goodInitiative })
  })

  it('keeps an omitted goal target date omitted', () => {
    const result = validateInitiative(goodInitiative)
    expect(result.ok && result.record.goal && 'targetDate' in result.record.goal).toBe(false)
    const dated = validateInitiative({
      ...goodInitiative,
      goal: { ...goodInitiative.goal, targetDate: '2026-10-01' },
    })
    expect(dated.ok && dated.record.goal?.targetDate).toBe('2026-10-01')
  })

  it('treats a missing goal as no goal', () => {
    const { goal: _goal, ...noGoal } = goodInitiative
    const result = validateInitiative(noGoal)
    expect(result.ok && result.record.goal).toBeNull()
  })

  it('rejects broken ranges, names and goals', () => {
    expect(reason(validateInitiative({ ...goodInitiative, endDate: '2026-01-01' }))).toMatch(/before/)
    expect(reason(validateInitiative({ ...goodInitiative, endDate: undefined }))).toMatch(/end date/)
    expect(reason(validateInitiative({ ...goodInitiative, name: '   ' }))).toMatch(/name/)
    expect(reason(validateInitiative({ ...goodInitiative, id: '' }))).toMatch(/id/)
    expect(
      reason(validateInitiative({ ...goodInitiative, goal: { ...goodInitiative.goal, targetWeightKg: 10 } })),
    ).toMatch(/goal/)
  })
})

describe('validateSettings', () => {
  it('accepts a current settings row', () => {
    const row = { id: 'app', displayUnit: 'kg', smoothing: 'ema', chartMinSpanPct: 7, updatedAt: 5 }
    expect(validateSettings(row)).toEqual({ ok: true, record: row })
  })

  it('accepts an old-shape row without inventing the missing fields', () => {
    const result = validateSettings({ id: 'app', displayUnit: 'kg', updatedAt: 1 })
    expect(result).toEqual({ ok: true, record: { id: 'app', displayUnit: 'kg', updatedAt: 1 } })
  })

  it('rejects unknown enum values and foreign rows', () => {
    expect(validateSettings({ id: 'app', smoothing: 'kalman', updatedAt: 1 }).ok).toBe(false)
    expect(validateSettings({ id: 'app', displayUnit: 'stone', updatedAt: 1 }).ok).toBe(false)
    expect(validateSettings({ id: 'other', updatedAt: 1 }).ok).toBe(false)
    expect(validateSettings({ id: 'app', chartMinSpanPct: Number.NaN, updatedAt: 1 }).ok).toBe(false)
  })
})
