/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { commitRestore, PlanChangedError, previewRestore } from '../src/backup/commit.ts'
import { canonicalJson, sha256Hex } from '../src/backup/canonical.ts'
import { prepareBackup, serializeBackup } from '../src/backup/export.ts'
import { BACKED_UP_TABLE_NAMES, MAX_BACKUP_BYTES, type TableData } from '../src/backup/format.ts'
import {
  parseBackupBytes,
  parseBackupText,
  readBackupFile,
  type IncomingBackup,
  type ParseResult,
} from '../src/backup/parse.ts'
import { choiceKey } from '../src/backup/plan.ts'
import { specFor } from '../src/backup/registry.ts'
import { readSnapshot } from '../src/backup/snapshot.ts'
import { db } from '../src/db/db.ts'
import { upsertEntry } from '../src/db/entries.ts'
import { getSettings, updateSettings } from '../src/db/settings.ts'
import type { Entry, Initiative, Settings, Unit } from '../src/db/types.ts'
import { addDays } from '../src/lib/dates.ts'
import { KG_PER_LB, toKg } from '../src/lib/units.ts'
import { data, entry, initiative, settings } from './backup-helpers.ts'

const fixture = (name: string) => readFileSync(`tests/fixtures/backups/${name}.json`, 'utf8')

function parsed(result: ParseResult): IncomingBackup {
  if (!result.ok) throw new Error(`expected a parsed backup, got ${result.error.code}`)
  return result.backup
}

/** Restore with newer-wins defaults (or the given choices), the way the UI does. */
async function restore(backup: IncomingBackup, choices = {}) {
  return commitRestore(backup, await previewRestore(backup, choices), choices)
}

function sortedTables(t: TableData): TableData {
  const out = {} as TableData
  for (const name of BACKED_UP_TABLE_NAMES) {
    const spec = specFor(name)
    out[name] = [...t[name]].sort((a, b) => spec.compare(a, b))
  }
  return out
}

async function clearDevice() {
  await Promise.all(db.tables.map((t) => t.clear()))
}

describe('frozen v1 fixtures (I3) — never edit these files', () => {
  for (const name of ['v1-typical', 'v1-kg-minimal', 'v1-old-settings']) {
    it(`${name}: verifies and restores every record exactly`, async () => {
      const text = fixture(name)
      const backup = parsed(parseBackupText(text, `${name}.json`))
      expect(backup.source).toMatchObject({ formatVersion: 1, integrity: 'verified' })
      expect(backup.invalid).toEqual([])
      await restore(backup)
      expect(sortedTables(await readSnapshot())).toEqual(sortedTables(JSON.parse(text).data))
    })
  }

  it('v1-typical: restores the history a person would recognise', async () => {
    await restore(parsed(parseBackupText(fixture('v1-typical'), 'f.json')))
    const entries = await db.entries.orderBy('date').toArray()
    expect(entries).toHaveLength(122)
    expect(entries[0]).toMatchObject({ date: '2026-03-01', entered: { value: 192.4, unit: 'lb' } })
    const corrected = entries.find((e) => e.date === '2026-03-02')!
    expect(corrected.entered).toEqual({ value: 191.8, unit: 'lb' })
    expect(corrected.updatedAt).toBeGreaterThan(corrected.createdAt)
    expect(entries.filter((e) => e.entered.unit === 'kg').map((e) => e.date)).toEqual(['2026-03-21', '2026-03-22'])
    const byName = Object.fromEntries((await db.initiatives.toArray()).map((i) => [i.name, i]))
    expect(byName['Spring cut']).toMatchObject({
      startDate: '2026-03-01',
      endDate: '2026-05-31',
      goal: { targetWeightKg: 180 * KG_PER_LB, targetEntered: { value: 180, unit: 'lb' }, targetDate: '2026-05-31' },
    })
    expect(byName['Summer maintain']).toMatchObject({ startDate: '2026-06-01', endDate: null })
    expect(byName['Summer maintain'].goal).not.toHaveProperty('targetDate')
    expect(await getSettings()).toMatchObject({ displayUnit: 'lb', smoothing: 'ema', chartMinSpanPct: 7 })
  })

  it('v1-kg-minimal: no settings row in the file leaves app defaults in place', async () => {
    await restore(parsed(parseBackupText(fixture('v1-kg-minimal'), 'f.json')))
    expect(await db.entries.count()).toBe(3)
    expect(await db.settings.count()).toBe(0)
  })

  it('v1-old-settings: an old-shape settings row restores as-is and reads with defaults', async () => {
    await restore(parsed(parseBackupText(fixture('v1-old-settings'), 'f.json')))
    expect(await db.settings.get('app')).toEqual({ id: 'app', displayUnit: 'kg', updatedAt: 1767348000000 })
    expect(await getSettings()).toMatchObject({ displayUnit: 'kg', smoothing: 'ma7', chartMinSpanPct: 5 })
    expect((await db.initiatives.toArray())[0]).toMatchObject({ name: 'Bulk', endDate: null, goal: null })
  })
})

describe('round trip: back up → wipe → restore (I2, I5)', () => {
  /** Deterministic PRNG so a failing case is reproducible from its seed. */
  function prng(seed: number) {
    let s = seed
    return () => {
      s = (s * 1664525 + 1013904223) % 2 ** 32
      return s / 2 ** 32
    }
  }

  function randomDevice(seed: number): TableData {
    const rand = prng(seed)
    const entries: Entry[] = []
    let day = '2025-01-01'
    let weight = 70 + rand() * 50
    for (let i = 0; i < 40 + Math.floor(rand() * 200); i++) {
      day = addDays(day, 1 + Math.floor(rand() * 3))
      weight += (rand() - 0.5) * 1.5
      const unit: Unit = rand() < 0.7 ? 'lb' : 'kg'
      const value = Math.round((unit === 'kg' ? weight : weight / KG_PER_LB) * 10) / 10
      const stamp = 1_700_000_000_000 + Math.floor(rand() * 1e10)
      entries.push({ date: day, weightKg: toKg({ value, unit }), entered: { value, unit }, createdAt: stamp, updatedAt: stamp + Math.floor(rand() * 1e6) })
    }
    const initiatives: Initiative[] = []
    let start = '2025-01-05'
    const count = Math.floor(rand() * 4)
    for (let i = 0; i < count; i++) {
      const last = i === count - 1
      const end = last && rand() < 0.5 ? null : addDays(start, 10 + Math.floor(rand() * 60))
      const g = rand() < 0.5 ? null : { targetWeightKg: toKg({ value: 160, unit: 'lb' }), targetEntered: { value: 160, unit: 'lb' as Unit } }
      initiatives.push(initiative(`id-${seed}-${i}`, `Phase ${i} — “${seed}”`, start, end, 5 + i, g))
      start = end ? addDays(end, 1 + Math.floor(rand() * 20)) : start
    }
    const settingsRows: Settings[] =
      rand() < 0.2 ? [] : rand() < 0.3 ? [{ id: 'app', displayUnit: 'kg', updatedAt: 3 } as Settings] : [settings({ smoothing: 'off' }, 9)]
    return data({ entries, initiatives, settings: settingsRows })
  }

  it('restores 25 generated devices exactly', async () => {
    for (let seed = 1; seed <= 25; seed++) {
      await clearDevice()
      const device = randomDevice(seed)
      for (const name of BACKED_UP_TABLE_NAMES) await db.table(name).bulkPut(device[name])
      const prepared = await prepareBackup()
      expect(prepared.problems, `seed ${seed}`).toEqual([])

      await clearDevice()
      await restore(parsed(parseBackupText(prepared.text, prepared.fileName)))
      expect(sortedTables(await readSnapshot()), `seed ${seed}`).toEqual(sortedTables(device))
    }
  })
})

describe('commitRestore', () => {
  const backup = () =>
    parsed(
      parseBackupText(
        serializeBackup(
          data({
            entries: [entry('2026-07-10', 182.4, 100), entry('2026-07-11', 182.0, 100)],
            initiatives: [initiative('cut', 'Cut', '2026-07-01', null, 100)],
            settings: [settings({ displayUnit: 'kg' }, 100)],
          }),
          new Date(),
        ).text,
        'b.json',
      ),
    )

  it('is idempotent: restoring the same file twice changes nothing the second time (I9)', async () => {
    await restore(backup())
    const after = await readSnapshot()
    const second = await previewRestore(backup())
    expect(second.changeCount).toBe(0)
    await restore(backup())
    expect(await readSnapshot()).toEqual(after)
  })

  it('writes nothing when the database fails mid-commit (I5)', async () => {
    await upsertEntry('2026-06-01', { value: 185, unit: 'lb' })
    const before = await readSnapshot()
    const b = backup()
    const plan = await previewRestore(b)
    // Entries are written before initiatives; fail on the initiative write.
    const fail = () => {
      throw new Error('simulated quota exceeded')
    }
    db.initiatives.hook('creating', fail)
    try {
      await expect(commitRestore(b, plan)).rejects.toThrow('simulated quota exceeded')
    } finally {
      db.initiatives.hook('creating').unsubscribe(fail)
    }
    expect(await readSnapshot()).toEqual(before)
  })

  it('refuses to write if this device changed after the preview (I4)', async () => {
    const b = backup()
    const plan = await previewRestore(b)
    await upsertEntry('2026-07-10', { value: 181.0, unit: 'lb' }) // another tab, newer than the backup
    const error = await commitRestore(b, plan).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PlanChangedError)
    expect((error as PlanChangedError).plan.records.find((r) => r.key === '2026-07-10')?.action).toBe('keepLocal')
    expect(await db.entries.count()).toBe(1)
    expect(await db.initiatives.count()).toBe(0)
  })

  it('applies the user’s settings choice', async () => {
    await updateSettings({ displayUnit: 'lb', smoothing: 'ema' }) // newer than the backup's
    await restore(backup(), { [choiceKey('settings', 'app')]: 'backup' })
    expect(await db.settings.get('app')).toEqual(settings({ displayUnit: 'kg' }, 100))
  })

  it('never deletes records the backup lacks (I7)', async () => {
    await upsertEntry('2026-01-01', { value: 200, unit: 'lb' })
    await restore(backup())
    expect(await db.entries.get('2026-01-01')).toBeDefined()
    expect(await db.entries.count()).toBe(3)
  })
})

describe('parse — damaged and foreign files', () => {
  const good = () => fixture('v1-kg-minimal')
  const edit = (mutate: (f: Record<string, any>) => void) => {
    const f = JSON.parse(good())
    mutate(f)
    return JSON.stringify(f, null, 2)
  }
  const errorCode = (r: ParseResult) => (r.ok ? 'ok' : r.error.code)

  it('refuses files that are not backups', () => {
    expect(errorCode(parseBackupText(good().slice(0, 500), 'cut-off.json'))).toBe('not-json')
    expect(errorCode(parseBackupText('date,weight,unit\r\n', 'x.csv'))).toBe('not-json')
    expect(errorCode(parseBackupText('{"app":"other-app","kind":"backup","formatVersion":1,"data":{}}', 'x'))).toBe('not-backup')
    expect(errorCode(parseBackupText(edit((f) => (f.kind = 'partial')), 'x'))).toBe('not-backup')
    expect(errorCode(parseBackupText(edit((f) => (f.formatVersion = '1')), 'x'))).toBe('not-backup')
    expect(errorCode(parseBackupText(edit((f) => (f.data.entries = { a: 1 })), 'x'))).toBe('damaged')
  })

  it('refuses a backup from a newer app version, with an update hint', () => {
    const r = parseBackupText(edit((f) => (f.formatVersion = 2)), 'x')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toEqual({ code: 'newer-version', message: expect.stringMatching(/newer version.*Reload/) })
  })

  it('decodes strictly: BOM is fine, invalid UTF-8 is refused', () => {
    const bytes = new TextEncoder().encode(good())
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes])
    expect(parseBackupBytes(withBom, 'bom.json').ok).toBe(true)
    const broken = new Uint8Array(bytes)
    broken[200] = 0xff
    expect(errorCode(parseBackupBytes(broken, 'broken.json'))).toBe('not-text')
  })

  it('refuses oversized files before reading them', async () => {
    let read = false
    const huge = {
      name: 'video.mov',
      size: MAX_BACKUP_BYTES + 1,
      arrayBuffer: async () => {
        read = true
        return new ArrayBuffer(0)
      },
    } as unknown as File
    expect(errorCode(await readBackupFile(huge))).toBe('too-large')
    expect(read).toBe(false)
  })

  it('reads a real File', async () => {
    const file = new File([good()], 'everyday-fitness-backup.json', { type: 'application/json' })
    const r = await readBackupFile(file)
    expect(r.ok && r.backup.source.fileName).toBe('everyday-fitness-backup.json')
  })

  it('reports integrity: re-indenting keeps it verified; edits and missing checksums do not', () => {
    const integrity = (text: string) => parsed(parseBackupText(text, 'x')).source.integrity
    expect(integrity(JSON.stringify(JSON.parse(good())))).toBe('verified')
    expect(integrity(edit((f) => (f.data.entries[0].weightKg = 84.3)))).toBe('mismatch')
    expect(integrity(edit((f) => (f.counts.entries = 2)))).toBe('mismatch')
    expect(integrity(edit((f) => delete f.checksum))).toBe('absent')
    // A hand edit with a recomputed checksum is indistinguishable from a real backup.
    expect(
      integrity(
        edit((f) => {
          f.data.entries[0].note = 'x'
          f.checksum.value = sha256Hex(canonicalJson(f.data))
        }),
      ),
    ).toBe('verified')
  })

  it('skips and lists bad records, restoring the rest (§14-D)', () => {
    const b = parsed(
      parseBackupText(
        edit((f) => {
          f.data.entries[0].date = '2026-02-30'
          f.data.entries[1].weightKg = null
          f.data.mystery = [{}, {}]
        }),
        'x',
      ),
    )
    expect(b.tables.entries).toHaveLength(1)
    expect(b.invalid).toEqual([
      { table: 'entries', key: '2026-02-30', position: 1, reason: 'date is not a valid YYYY-MM-DD day' },
      { table: 'entries', key: '2026-04-02', position: 2, reason: 'weightKg is not a number between 0 and 1000' },
      { table: 'mystery', reason: '2 records this app doesn’t know about' },
    ])
  })

  it('keeps the newer of two records with the same key in one file', () => {
    const b = parsed(
      parseBackupText(
        edit((f) => {
          const dup = { ...f.data.entries[0], updatedAt: f.data.entries[0].updatedAt + 1, weightKg: 84, entered: { value: 84, unit: 'kg' } }
          f.data.entries.push(dup)
        }),
        'x',
      ),
    )
    expect(b.tables.entries).toHaveLength(3)
    expect((b.tables.entries as Entry[]).find((e) => e.date === '2026-04-01')?.weightKg).toBe(84)
    expect(b.invalid).toEqual([
      { table: 'entries', key: '2026-04-01', position: 1, reason: 'appears twice in this file; kept the newer one' },
    ])
  })
})
