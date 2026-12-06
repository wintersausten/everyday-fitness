import { describe, expect, it } from 'vitest'
import { BACKED_UP_TABLE_NAMES, type TableData } from '../src/backup/format.ts'
import { choiceKey, planImport, type ImportPlan } from '../src/backup/plan.ts'
import { specFor } from '../src/backup/registry.ts'
import { validateNoOverlap } from '../src/db/initiatives.ts'
import type { Initiative } from '../src/db/types.ts'
import { dailyEntries, data, entry, goal, initiative, settings } from './backup-helpers.ts'

function actionsByKey(plan: ImportPlan): Record<string, string> {
  return Object.fromEntries(plan.records.map((r) => [`${r.table}:${r.key}`, r.action]))
}

/** Apply a plan's writes to a copy of `local`, the way commit does. */
function applyPlan(local: TableData, plan: ImportPlan): TableData {
  const out = {} as TableData
  for (const table of BACKED_UP_TABLE_NAMES) {
    const spec = specFor(table)
    const byKey = new Map(local[table].map((r) => [spec.keyOf(r), r]))
    for (const r of plan.writes[table]) byKey.set(spec.keyOf(r), r)
    out[table] = [...byKey.values()]
  }
  return out
}

describe('planImport — per-record merge matrix', () => {
  // Same rules for every table; initiatives here never overlap, settings use the newer-wins default.
  const cases = {
    entries: {
      older: entry('2026-07-12', 181.6, 100),
      newer: entry('2026-07-12', 180.2, 200),
      sameContentNewer: entry('2026-07-12', 181.6, 300),
    },
    initiatives: {
      older: initiative('i1', 'Cut', '2026-01-05', '2026-03-31', 100),
      newer: initiative('i1', 'Cut (renamed)', '2026-01-05', '2026-03-31', 200),
      sameContentNewer: initiative('i1', 'Cut', '2026-01-05', '2026-03-31', 300),
    },
    settings: {
      older: settings({ displayUnit: 'lb' }, 100),
      newer: settings({ displayUnit: 'kg' }, 200),
      sameContentNewer: settings({ displayUnit: 'lb' }, 300),
    },
  } as const

  for (const table of BACKED_UP_TABLE_NAMES) {
    const { older, newer, sameContentNewer } = cases[table]
    const key = specFor(table).keyOf(older)

    describe(table, () => {
      it('inserts a record absent on this device', () => {
        const plan = planImport(data(), data({ [table]: [older] }))
        expect(actionsByKey(plan)[`${table}:${key}`]).toBe('insert')
        expect(plan.writes[table]).toEqual([older])
      })

      it('leaves an identical record unchanged and writes nothing', () => {
        const plan = planImport(data({ [table]: [older] }), data({ [table]: [older] }))
        expect(actionsByKey(plan)[`${table}:${key}`]).toBe('unchanged')
        expect(plan.changeCount).toBe(0)
      })

      it('treats same content with different timestamps as unchanged', () => {
        const plan = planImport(data({ [table]: [older] }), data({ [table]: [sameContentNewer] }))
        expect(actionsByKey(plan)[`${table}:${key}`]).toBe('unchanged')
        expect(plan.writes[table]).toEqual([])
      })

      it('replaces this device’s record when the backup’s is newer', () => {
        const plan = planImport(data({ [table]: [older] }), data({ [table]: [newer] }))
        expect(actionsByKey(plan)[`${table}:${key}`]).toBe('update')
        expect(plan.writes[table]).toEqual([newer])
        expect(plan.replaced).toMatchObject([{ local: older, incoming: newer }])
      })

      it('keeps this device’s record when it is newer', () => {
        const plan = planImport(data({ [table]: [newer] }), data({ [table]: [older] }))
        expect(actionsByKey(plan)[`${table}:${key}`]).toBe('keepLocal')
        expect(plan.writes[table]).toEqual([])
      })

      it('keeps this device’s record on a timestamp tie with different content', () => {
        const tied = { ...newer, updatedAt: older.updatedAt }
        const plan = planImport(data({ [table]: [older] }), data({ [table]: [tied] }))
        expect(plan.records[0]).toMatchObject({ action: 'keepLocal', tie: true })
      })

      it('never touches a record that exists only on this device', () => {
        const plan = planImport(data({ [table]: [older] }), data())
        expect(plan.records).toEqual([])
        expect(plan.writes[table]).toEqual([])
      })
    })
  }
})

describe('planImport — initiatives', () => {
  it('skips an initiative created by hand on both devices (same content, different id)', () => {
    const mine = initiative('phone', 'Cut 2026', '2026-01-05', null, 100, goal(170))
    const theirs = initiative('laptop', 'Cut 2026', '2026-01-05', null, 200, goal(170))
    const plan = planImport(data({ initiatives: [mine] }), data({ initiatives: [theirs] }))
    expect(plan.records[0]).toMatchObject({ action: 'duplicate', duplicateOf: mine })
    expect(plan.writes.initiatives).toEqual([])
  })

  it('skips a new initiative that overlaps one on this device, but still restores entries', () => {
    const mine = initiative('phone', 'Cut 2026', '2026-01-03', null, 100)
    const theirs = initiative('laptop', 'Cut', '2026-01-05', null, 200)
    const plan = planImport(
      data({ initiatives: [mine] }),
      data({ initiatives: [theirs], entries: [entry('2026-01-10', 190)] }),
    )
    expect(actionsByKey(plan)).toEqual({ 'entries:2026-01-10': 'insert', 'initiatives:laptop': 'conflict' })
    expect(plan.records.find((r) => r.key === 'laptop')?.conflictWith).toEqual(mine)
  })

  it('never lets two ongoing initiatives coexist', () => {
    const mine = initiative('a', 'Bulk', '2026-06-01', null)
    const theirs = initiative('b', 'Maintain', '2026-09-01', null)
    const plan = planImport(data({ initiatives: [mine] }), data({ initiatives: [theirs] }))
    expect(plan.records[0].action).toBe('conflict')
  })

  it('keeps the local version when a newer backup version would overlap another initiative', () => {
    const a = initiative('a', 'Cut', '2026-01-01', '2026-03-31', 100)
    const b = initiative('b', 'Bulk', '2026-04-01', '2026-06-30', 100)
    const aStretched = { ...a, endDate: '2026-05-15', updatedAt: 200 }
    const plan = planImport(data({ initiatives: [a, b] }), data({ initiatives: [aStretched] }))
    expect(plan.records[0]).toMatchObject({ action: 'conflict', local: a, conflictWith: b })
    expect(plan.writes.initiatives).toEqual([])
  })

  it('rejects the later of two initiatives that overlap inside the backup itself', () => {
    const first = initiative('x', 'Spring', '2026-03-01', '2026-05-31')
    const second = initiative('y', 'Summer', '2026-05-15', '2026-08-31')
    const plan = planImport(data(), data({ initiatives: [second, first] }))
    expect(actionsByKey(plan)).toEqual({ 'initiatives:x': 'insert', 'initiatives:y': 'conflict' })
  })

  it('applies updates before inserts, so a shrunk range makes room', () => {
    // B sorts before A' by start date; with inserts first it would hit the old, wider A.
    const a = initiative('a', 'Cut', '2026-03-01', '2026-06-30', 100)
    const aShrunk = { ...a, startDate: '2026-05-01', updatedAt: 200 }
    const b = initiative('b', 'Spring', '2026-03-01', '2026-04-30', 200)
    const plan = planImport(data({ initiatives: [a] }), data({ initiatives: [b, aShrunk] }))
    expect(actionsByKey(plan)).toEqual({ 'initiatives:a': 'update', 'initiatives:b': 'insert' })
  })

  it('always produces an overlap-free set', () => {
    const local = [
      initiative('l1', 'A', '2026-01-01', '2026-02-28', 100),
      initiative('l2', 'B', '2026-04-01', '2026-05-31', 100),
      initiative('l3', 'C', '2026-08-01', null, 100),
    ]
    const incoming = [
      initiative('l1', 'A2', '2026-01-01', '2026-04-15', 200), // would overlap B
      initiative('l2', 'B2', '2026-03-15', '2026-05-31', 200), // fits
      initiative('n1', 'D', '2026-06-01', '2026-07-31', 200), // fits
      initiative('n2', 'E', '2026-07-15', '2026-07-20', 200), // overlaps D
      initiative('n3', 'F', '2026-09-01', null, 200), // overlaps ongoing C
    ]
    const plan = planImport(data({ initiatives: local }), data({ initiatives: incoming }))
    const result = applyPlan(data({ initiatives: local }), plan).initiatives as Initiative[]
    for (const i of result) expect(validateNoOverlap(i, result)).toBeUndefined()
    expect(actionsByKey(plan)).toMatchObject({
      'initiatives:l2': 'update',
      'initiatives:l1': 'conflict',
      'initiatives:n1': 'insert',
      'initiatives:n2': 'conflict',
      'initiatives:n3': 'conflict',
    })
  })
})

describe('planImport — settings choice', () => {
  const phone = settings({ displayUnit: 'kg' }, 500) // toggled before restoring
  const backup = settings({ displayUnit: 'lb', smoothing: 'ema', chartMinSpanPct: 8 }, 100)

  it('offers a choice when they differ, preselected by newer-wins', () => {
    const plan = planImport(data({ settings: [phone] }), data({ settings: [backup] }))
    expect(plan.choicePoints).toEqual([
      { table: 'settings', key: 'app', local: phone, incoming: backup, defaultChoice: 'local', selected: 'local' },
    ])
    expect(plan.records[0].action).toBe('keepLocal')
  })

  it('uses the backup’s settings when chosen, even though they are older', () => {
    const choices = { [choiceKey('settings', 'app')]: 'backup' as const }
    const plan = planImport(data({ settings: [phone] }), data({ settings: [backup] }), choices)
    expect(plan.records[0]).toMatchObject({ action: 'update', overridden: true })
    expect(plan.writes.settings).toEqual([backup])
    const defaultPlan = planImport(data({ settings: [phone] }), data({ settings: [backup] }))
    expect(plan.fingerprint).not.toBe(defaultPlan.fingerprint)
  })

  it('choosing the backup is idempotent: restoring again changes nothing', () => {
    const choices = { [choiceKey('settings', 'app')]: 'backup' as const }
    const plan = planImport(data({ settings: [phone] }), data({ settings: [backup] }), choices)
    const after = applyPlan(data({ settings: [phone] }), plan)
    const again = planImport(after, data({ settings: [backup] }))
    expect(again.choicePoints).toEqual([])
    expect(again.changeCount).toBe(0)
  })

  it('offers no choice when only timestamps differ, or when this device has none', () => {
    const same = planImport(data({ settings: [{ ...backup, updatedAt: 900 }] }), data({ settings: [backup] }))
    expect(same.choicePoints).toEqual([])
    const fresh = planImport(data(), data({ settings: [backup] }))
    expect(fresh.choicePoints).toEqual([])
    expect(fresh.records[0].action).toBe('insert')
  })

  it('treats an old-shape settings row as different content', () => {
    const oldShape = { id: 'app', displayUnit: 'lb', updatedAt: 1 }
    const plan = planImport(data({ settings: [oldShape] }), data({ settings: [backup] }))
    expect(plan.choicePoints).toHaveLength(1)
    expect(plan.records[0].action).toBe('update')
  })
})

describe('planImport — user-story shapes', () => {
  it('S2: restoring onto a phone used once before restoring', () => {
    const now = 1_000_000
    const backupEntries = dailyEntries('2026-12-04', 200, 100) // up to yesterday, older stamps
    const today = entry('2026-12-05', 178.2, now) // logged on the new phone first
    const backupToday = entry('2026-12-05', 178.9, 50) // an older same-day entry in the backup
    const cut = initiative('cut', 'Cut', '2026-06-01', null, 100, goal(170))
    const local = data({ entries: [today], settings: [settings({ displayUnit: 'kg' }, now)] })
    const incoming = data({
      entries: [...backupEntries, backupToday],
      initiatives: [cut],
      settings: [settings({ smoothing: 'ema' }, 100)],
    })

    const plan = planImport(local, incoming, {}, now)
    expect(plan.summary.entries).toMatchObject({ insert: 200, keepLocal: 1, update: 0 })
    expect(plan.summary.initiatives.insert).toBe(1)
    expect(plan.choicePoints).toHaveLength(1)
    expect(plan.replaced).toEqual([])
    const after = applyPlan(local, plan)
    expect(after.entries).toHaveLength(201)
    expect(after.entries.find((e) => (e as { date: string }).date === '2026-12-05')).toEqual(today)
  })

  it('S4: recovering a deleted entry without losing a newer edit', () => {
    const backedUp = dailyEntries('2026-11-30', 30, 100)
    const deleted = backedUp[10]
    const edited = { ...backedUp[20], weightKg: backedUp[20].weightKg - 1, updatedAt: 500 }
    const local = data({
      entries: backedUp.filter((e) => e !== deleted).map((e) => (e.date === edited.date ? edited : e)),
    })

    const plan = planImport(local, data({ entries: backedUp }))
    expect(plan.summary.entries).toEqual({
      insert: 1, update: 0, unchanged: 28, keepLocal: 1, conflict: 0, duplicate: 0,
    })
    expect(plan.writes.entries).toEqual([deleted])
  })
})

describe('planImport — bookkeeping', () => {
  it('is deterministic and idempotent', () => {
    const incoming = data({
      entries: dailyEntries('2026-12-01', 20),
      initiatives: [initiative('c', 'Cut', '2026-11-01', null)],
      settings: [settings()],
    })
    const first = planImport(data(), incoming)
    expect(planImport(data(), incoming).fingerprint).toBe(first.fingerprint)
    const again = planImport(applyPlan(data(), first), incoming)
    expect(again.changeCount).toBe(0)
    expect(again.records.every((r) => r.action === 'unchanged')).toBe(true)
  })

  it('changes the fingerprint when this device changes underneath a preview', () => {
    const incoming = data({ entries: [entry('2026-12-01', 180, 100)] })
    const before = planImport(data(), incoming)
    const after = planImport(data({ entries: [entry('2026-12-01', 181, 200)] }), incoming)
    expect(after.fingerprint).not.toBe(before.fingerprint)
  })

  it('flags records stamped more than a day in the future', () => {
    const now = Date.UTC(2026, 11, 5)
    const plan = planImport(
      data(),
      data({ entries: [entry('2026-12-01', 180, now + 2 * 86_400_000), entry('2026-12-02', 180, now)] }),
      {},
      now,
    )
    expect(plan.futureStamped.map((r) => r.key)).toEqual(['2026-12-01'])
  })
})
