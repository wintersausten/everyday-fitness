import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { csvFileName, toCsv } from '../src/backup/csv.ts'
import { backupFileName, prepareBackup, serializeBackup, verifyBackup } from '../src/backup/export.ts'
import { parseBackupText } from '../src/backup/parse.ts'
import {
  clearLastBackup,
  parseLastBackup,
  readLastBackup,
  recordLastBackup,
  subscribeLastBackup,
} from '../src/backup/lastBackup.ts'
import { readSnapshot } from '../src/backup/snapshot.ts'
import { db } from '../src/db/db.ts'
import { upsertEntry } from '../src/db/entries.ts'
import { create } from '../src/db/initiatives.ts'
import { updateSettings } from '../src/db/settings.ts'
import type { Entry } from '../src/db/types.ts'
import { data, entry, goal, initiative, settings } from './backup-helpers.ts'

const NOW = new Date(2026, 6, 15, 18, 4) // local time

async function seedDevice() {
  await updateSettings({ displayUnit: 'lb', smoothing: 'ema' })
  await create({ name: 'Cut', startDate: '2026-03-01', endDate: null, goal: goal(170, 'lb', '2026-09-01') })
  await upsertEntry('2026-07-12', { value: 181.6, unit: 'lb' })
  await upsertEntry('2026-07-10', { value: 82.6, unit: 'kg' })
  await upsertEntry('2026-07-11', { value: 182.0, unit: 'lb' })
}

describe('serializeBackup', () => {
  const snapshot = data({
    entries: [entry('2026-07-12', 181.6), entry('2026-07-10', 182.4)],
    initiatives: [initiative('b', 'Later', '2026-06-01', null), initiative('a', 'Earlier', '2026-01-01', '2026-05-31')],
    settings: [settings({ smoothing: 'ema' })],
  })

  it('writes the v1 envelope with sorted tables and counts', () => {
    const { envelope } = serializeBackup(snapshot, NOW, 'test-build')
    expect(envelope).toMatchObject({
      app: 'everyday-fitness',
      kind: 'backup',
      formatVersion: 1,
      exportedAt: NOW.toISOString(),
      exportedBy: { build: 'test-build' },
      counts: { entries: 2, initiatives: 2, settings: 1 },
      checksum: { algorithm: 'SHA-256', of: 'canonical-json(data)' },
    })
    expect(envelope.data.entries.map((e) => (e as Entry).date)).toEqual(['2026-07-10', '2026-07-12'])
    expect(envelope.data.initiatives.map((i) => (i as { id: string }).id)).toEqual(['a', 'b'])
  })

  it('is deterministic: the same data gives byte-identical files', () => {
    const reversed = data({
      entries: [...snapshot.entries].reverse(),
      initiatives: [...snapshot.initiatives].reverse(),
      settings: snapshot.settings,
    })
    expect(serializeBackup(reversed, NOW, 'b').text).toBe(serializeBackup(snapshot, NOW, 'b').text)
  })

  it('pretty-prints, and its checksum verifies when parsed back', () => {
    const { text } = serializeBackup(snapshot, NOW, 'b')
    expect(text).toContain('\n  "formatVersion": 1,')
    const parsed = parseBackupText(text, 'x.json')
    expect(parsed.ok && parsed.backup.source.integrity).toBe('verified')
  })
})

describe('verifyBackup (export self-check)', () => {
  it('passes a healthy snapshot', () => {
    const snapshot = data({ entries: [entry('2026-07-12', 181.6)], settings: [settings()] })
    expect(verifyBackup(serializeBackup(snapshot, NOW).text, snapshot)).toEqual([])
  })

  it('catches a stored field the validator would drop on restore', () => {
    const withNote = { ...entry('2026-07-12', 181.6), note: 'felt great' }
    const snapshot = data({ entries: [withNote] })
    expect(verifyBackup(serializeBackup(snapshot, NOW).text, snapshot)).toEqual([
      'entries 2026-07-12: would not restore identically',
    ])
  })

  it('catches a corrupt stored number (NaN serializes as null)', () => {
    const corrupt = { ...entry('2026-07-12', 181.6), weightKg: Number.NaN }
    const snapshot = data({ entries: [corrupt, entry('2026-07-13', 181.2)] })
    const problems = verifyBackup(serializeBackup(snapshot, NOW).text, snapshot)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^entries 2026-07-12: weightKg/)
  })

  it('catches stored initiatives that could not both be restored', () => {
    const snapshot = data({
      initiatives: [initiative('a', 'One', '2026-01-01', null), initiative('b', 'Two', '2026-02-01', null)],
    })
    expect(verifyBackup(serializeBackup(snapshot, NOW).text, snapshot)).toEqual([
      'initiatives b: would not be restored',
    ])
  })
})

describe('prepareBackup', () => {
  it('backs up every record on this device and verifies clean', async () => {
    await seedDevice()
    const prepared = await prepareBackup(NOW)
    expect(prepared.problems).toEqual([])
    expect(prepared.counts).toEqual({ entries: 3, initiatives: 1, settings: 1 })
    expect(prepared.fileName).toBe('everyday-fitness-backup-2026-07-15-1804.json')
    const parsed = JSON.parse(prepared.text)
    expect(parsed.data.entries).toEqual(await db.entries.orderBy('date').toArray())
    expect(parsed.data.initiatives).toEqual(await db.initiatives.toArray())
  })

  it('writes nothing (I1) — not even a default settings row', async () => {
    await upsertEntry('2026-07-12', { value: 181.6, unit: 'lb' })
    const before = await readSnapshot()
    await prepareBackup(NOW)
    expect(await readSnapshot()).toEqual(before)
    expect(await db.settings.count()).toBe(0)
  })

  it('backs up an empty device as a valid, empty file', async () => {
    const prepared = await prepareBackup(NOW)
    expect(prepared.problems).toEqual([])
    expect(prepared.counts).toEqual({ entries: 0, initiatives: 0, settings: 0 })
  })
})

describe('backupFileName / csvFileName', () => {
  it('use local time, zero-padded', () => {
    expect(backupFileName(new Date(2026, 0, 5, 7, 3))).toBe('everyday-fitness-backup-2026-01-05-0703.json')
    expect(csvFileName(new Date(2026, 0, 5, 23, 59))).toBe('everyday-fitness-2026-01-05.csv')
  })
})

describe('toCsv', () => {
  const entries = [
    entry('2026-07-12', 181.6, 1, 'lb'),
    entry('2026-07-10', 82.6, 1, 'kg'),
    entry('2026-07-11', 180, 1, 'lb'),
  ]

  it('writes a header and date-sorted rows with CRLF line endings', () => {
    expect(toCsv(entries, 'lb')).toBe(
      'date,weight,unit\r\n2026-07-10,182.1,lb\r\n2026-07-11,180.0,lb\r\n2026-07-12,181.6,lb\r\n',
    )
  })

  it('uses the typed value when units match and converts otherwise', () => {
    expect(toCsv(entries, 'kg')).toBe(
      'date,weight,unit\r\n2026-07-10,82.6,kg\r\n2026-07-11,81.6,kg\r\n2026-07-12,82.4,kg\r\n',
    )
  })

  it('reads entries without `entered` defensively', () => {
    const { entered: _e, ...bare } = entry('2026-07-12', 80, 1, 'kg')
    expect(toCsv([bare as Entry], 'kg')).toBe('date,weight,unit\r\n2026-07-12,80.0,kg\r\n')
  })

  it('is just a header when there are no entries', () => {
    expect(toCsv([], 'lb')).toBe('date,weight,unit\r\n')
  })
})

describe('last-backup marker', () => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  afterEach(() => store.clear())
  afterAll(() => vi.unstubAllGlobals())

  it('round-trips, clears, and notifies subscribers', () => {
    const seen: number[] = []
    const unsubscribe = subscribeLastBackup(() => seen.push(1))
    expect(readLastBackup()).toBeNull()
    recordLastBackup({ at: 1000, method: 'share', confirmed: true })
    expect(readLastBackup()).toEqual({ at: 1000, method: 'share', confirmed: true })
    clearLastBackup()
    expect(readLastBackup()).toBeNull()
    expect(seen).toHaveLength(2)
    unsubscribe()
  })

  it('reads anything malformed as never backed up', () => {
    expect(parseLastBackup('not json')).toBeNull()
    expect(parseLastBackup('{"at":"yesterday"}')).toBeNull()
    expect(parseLastBackup('{"at":5,"method":"carrier-pigeon"}')).toEqual({
      at: 5,
      method: 'download',
      confirmed: false,
    })
  })
})
