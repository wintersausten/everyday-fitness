import { describe, expect, it } from 'vitest'
import { db } from '../src/db/db.ts'
import {
  BACKUP_SCHEMA_VERSION,
  ImportError,
  backupFilename,
  csvFilename,
  describeImport,
  mergeBackup,
  parseBackup,
  readSnapshot,
  serializeBackup,
  serializeCsv,
} from '../src/db/backup.ts'
import { upsertEntry } from '../src/db/entries.ts'
import { create } from '../src/db/initiatives.ts'
import { getSettings, updateSettings } from '../src/db/settings.ts'
import type { Entry, Initiative } from '../src/db/types.ts'
import { KG_PER_LB } from '../src/lib/units.ts'

function entry(date: string, lb: number, updatedAt: number): Entry {
  return {
    date,
    weightKg: lb * KG_PER_LB,
    entered: { value: lb, unit: 'lb' },
    createdAt: updatedAt,
    updatedAt,
  }
}

function initiative(patch: Partial<Initiative> & Pick<Initiative, 'id' | 'startDate'>): Initiative {
  return { name: 'Cut', endDate: null, goal: null, createdAt: 0, updatedAt: 0, ...patch }
}

/** A backup file's text, built the same way the export button builds it. */
function backupText(parts: { entries?: Entry[]; initiatives?: Initiative[]; settingsUpdatedAt?: number }) {
  return serializeBackup({
    entries: parts.entries ?? [],
    initiatives: parts.initiatives ?? [],
    settings: {
      id: 'app',
      displayUnit: 'kg',
      smoothing: 'ema',
      chartMinSpanPct: 7,
      updatedAt: parts.settingsUpdatedAt ?? 100,
    },
  })
}

describe('export', () => {
  it('round-trips a full snapshot through JSON with nothing lost', async () => {
    await upsertEntry('2026-07-10', { value: 182.4, unit: 'lb' })
    await upsertEntry('2026-07-11', { value: 82.5, unit: 'kg' })
    await create({
      name: 'Cut',
      startDate: '2026-07-01',
      endDate: null,
      goal: { targetWeightKg: 170 * KG_PER_LB, targetEntered: { value: 170, unit: 'lb' }, targetDate: '2026-10-01' },
    })
    await updateSettings({ displayUnit: 'kg', smoothing: 'ema', chartMinSpanPct: 8 })
    const before = await readSnapshot()

    const text = serializeBackup(before, new Date('2026-07-12T18:04:00.000Z'))
    const raw = JSON.parse(text)
    expect(raw).toMatchObject({ app: 'everyday-fitness', schemaVersion: 1, exportedAt: '2026-07-12T18:04:00.000Z' })

    // Wipe, restore, compare.
    await Promise.all(db.tables.map((t) => t.clear()))
    await mergeBackup(parseBackup(text))
    expect(await readSnapshot()).toEqual(before)
  })

  it('writes CSV in the display unit, date order, to 0.1', () => {
    const csv = serializeCsv([entry('2026-07-12', 181.6, 1), entry('2026-07-10', 182, 1)], 'lb')
    expect(csv).toBe('date,weight,unit\n2026-07-10,182.0,lb\n2026-07-12,181.6,lb\n')
    const kg = serializeCsv([entry('2026-07-12', 181.6, 1)], 'kg')
    expect(kg).toBe(`date,weight,unit\n2026-07-12,${(181.6 * KG_PER_LB).toFixed(1)},kg\n`)
  })

  it('names files by local day', () => {
    expect(backupFilename('2026-07-12')).toBe('everyday-fitness-backup-2026-07-12.json')
    expect(csvFilename('2026-07-12')).toBe('everyday-fitness-2026-07-12.csv')
  })
})

describe('parseBackup', () => {
  it('rejects non-JSON, other apps, and newer versions with clear messages', () => {
    expect(() => parseBackup('not json')).toThrow(ImportError)
    expect(() => parseBackup('{"app":"other","schemaVersion":1}')).toThrow(/isn’t an Everyday Fitness backup/)
    const newer = JSON.stringify({ app: 'everyday-fitness', schemaVersion: BACKUP_SCHEMA_VERSION + 1, entries: [], initiatives: [] })
    expect(() => parseBackup(newer)).toThrow(/newer version of the app/)
  })

  it('rejects a malformed entry instead of importing junk', () => {
    const bad = JSON.stringify({ app: 'everyday-fitness', schemaVersion: 1, entries: [{ date: '7/12/2026', weightKg: 80 }], initiatives: [] })
    expect(() => parseBackup(bad)).toThrow(/unreadable weight entry \(#1\)/)
  })

  it('defaults fields missing from older-shape records', () => {
    const old = JSON.stringify({
      app: 'everyday-fitness',
      schemaVersion: 1,
      entries: [{ date: '2026-07-12', weightKg: 80 }], // no entered, no timestamps
      initiatives: [],
      settings: { id: 'app', displayUnit: 'kg', smoothing: 'ma7', updatedAt: 5 }, // no chartMinSpanPct
    })
    const parsed = parseBackup(old)
    expect(parsed.entries[0]).toEqual({ date: '2026-07-12', weightKg: 80, entered: { value: 80, unit: 'kg' }, createdAt: 0, updatedAt: 0 })
    expect(parsed.settings.chartMinSpanPct).toBe(5)
  })
})

describe('mergeBackup', () => {
  it('inserts absent keys and leaves local-only records alone', async () => {
    await db.entries.put(entry('2026-07-01', 185, 10))
    const result = await mergeBackup(parseBackup(backupText({ entries: [entry('2026-07-02', 184, 10)] })))
    expect(result).toMatchObject({ entriesAdded: 1, entriesUpdated: 0 })
    expect((await db.entries.toArray()).map((e) => e.date)).toEqual(['2026-07-01', '2026-07-02'])
  })

  it('newer updatedAt wins wholesale, in both directions', async () => {
    await db.entries.bulkPut([entry('2026-07-01', 185, 50), entry('2026-07-02', 184, 10)])
    await db.initiatives.bulkPut([
      initiative({ id: 'a', name: 'Local newer', startDate: '2026-01-01', endDate: '2026-01-31', updatedAt: 50 }),
      initiative({ id: 'b', name: 'Local older', startDate: '2026-02-01', endDate: '2026-02-28', updatedAt: 10 }),
    ])

    const result = await mergeBackup(
      parseBackup(
        backupText({
          entries: [entry('2026-07-01', 999, 20), entry('2026-07-02', 183, 30)],
          initiatives: [
            initiative({ id: 'a', name: 'Backup older', startDate: '2026-01-01', endDate: '2026-01-31', updatedAt: 20 }),
            initiative({ id: 'b', name: 'Backup newer', startDate: '2026-02-01', endDate: '2026-02-28', updatedAt: 30 }),
          ],
        }),
      ),
    )

    expect(result).toMatchObject({ entriesAdded: 0, entriesUpdated: 1, initiativesAdded: 0, initiativesUpdated: 1 })
    expect((await db.entries.get('2026-07-01'))?.entered.value).toBe(185) // local kept
    expect((await db.entries.get('2026-07-02'))?.entered.value).toBe(183) // backup took over
    expect((await db.initiatives.get('a'))?.name).toBe('Local newer')
    expect((await db.initiatives.get('b'))?.name).toBe('Backup newer')
  })

  it('a tie keeps the local record', async () => {
    await db.entries.put(entry('2026-07-01', 185, 10))
    const result = await mergeBackup(parseBackup(backupText({ entries: [entry('2026-07-01', 999, 10)] })))
    expect(result.entriesUpdated).toBe(0)
    expect((await db.entries.get('2026-07-01'))?.entered.value).toBe(185)
  })

  it('restores settings onto a fresh install, but not over newer local settings', async () => {
    await mergeBackup(parseBackup(backupText({ settingsUpdatedAt: 100 })))
    expect(await getSettings()).toMatchObject({ displayUnit: 'kg', smoothing: 'ema', chartMinSpanPct: 7 })

    await updateSettings({ displayUnit: 'lb' }) // updatedAt = now, far newer than 100
    const result = await mergeBackup(parseBackup(backupText({ settingsUpdatedAt: 100 })))
    expect(result.settingsUpdated).toBe(false)
    expect((await getSettings()).displayUnit).toBe('lb')
  })

  it('rejects an import whose initiatives would overlap, writing nothing at all', async () => {
    await db.initiatives.put(initiative({ id: 'local', name: 'Cut 2026', startDate: '2026-01-05' }))
    const text = backupText({
      entries: [entry('2026-03-10', 180, 10)],
      initiatives: [initiative({ id: 'other', name: 'Spring cut', startDate: '2026-03-01', endDate: '2026-05-31' })],
    })

    const attempt = mergeBackup(parseBackup(text))
    await expect(attempt).rejects.toBeInstanceOf(ImportError)
    await expect(attempt).rejects.toThrow(
      '‘Cut 2026’ (2026-01-05 → ongoing) overlaps ‘Spring cut’ (2026-03-01 → 2026-05-31). Fix dates on one device, re-export, and import again.',
    )
    expect(await db.entries.count()).toBe(0) // atomic: the entry didn't sneak in
    expect(await db.initiatives.count()).toBe(1)
    expect(await db.settings.count()).toBe(0)
  })

  it('accepts an incoming version of a local initiative that moves it out of the way', async () => {
    await db.initiatives.bulkPut([
      initiative({ id: 'a', name: 'Cut', startDate: '2026-01-01', endDate: null, updatedAt: 10 }),
    ])
    // The backup ended 'a' and started 'b' after it — no overlap once merged.
    const result = await mergeBackup(
      parseBackup(
        backupText({
          initiatives: [
            initiative({ id: 'a', name: 'Cut', startDate: '2026-01-01', endDate: '2026-06-30', updatedAt: 20 }),
            initiative({ id: 'b', name: 'Bulk', startDate: '2026-07-01', updatedAt: 20 }),
          ],
        }),
      ),
    )
    expect(result).toMatchObject({ initiativesAdded: 1, initiativesUpdated: 1 })
  })
})

describe('describeImport', () => {
  it('matches the spec wording', () => {
    expect(
      describeImport({ entriesAdded: 202, entriesUpdated: 12, initiativesAdded: 3, initiativesUpdated: 0, settingsUpdated: true }),
    ).toBe('Imported: 214 entries (12 updated), 3 initiatives.')
    expect(
      describeImport({ entriesAdded: 1, entriesUpdated: 0, initiativesAdded: 1, initiativesUpdated: 0, settingsUpdated: false }),
    ).toBe('Imported: 1 entry, 1 initiative.')
    expect(
      describeImport({ entriesAdded: 0, entriesUpdated: 0, initiativesAdded: 0, initiativesUpdated: 0, settingsUpdated: false }),
    ).toMatch(/Nothing to import/)
  })
})
