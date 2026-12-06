import { db } from './db.ts'
import type { DayString, EnteredWeight, Entry } from './types.ts'
import { toKg } from '../lib/units.ts'

/**
 * Insert or overwrite the entry for a local day. Canonical weightKg is
 * computed here at write time; createdAt is preserved on overwrite.
 */
export function upsertEntry(date: DayString, entered: EnteredWeight): Promise<Entry> {
  return db.transaction('rw', db.entries, async () => {
    const existing = await db.entries.get(date)
    const now = Date.now()
    const entry: Entry = {
      date,
      weightKg: toKg(entered),
      entered,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    await db.entries.put(entry)
    return entry
  })
}

export function getEntry(date: DayString): Promise<Entry | undefined> {
  return db.entries.get(date)
}

export function deleteEntry(date: DayString): Promise<void> {
  return db.entries.delete(date)
}

/** All entries, newest day first. Lexicographic key order == date order. */
export function listEntriesDesc(): Promise<Entry[]> {
  return db.entries.orderBy('date').reverse().toArray()
}

/** The most recent entry, if any. */
export function latestEntry(): Promise<Entry | undefined> {
  return db.entries.orderBy('date').last()
}

/** All entries, oldest day first — the chart/stats scope order. */
export function listEntriesAsc(): Promise<Entry[]> {
  return db.entries.orderBy('date').toArray()
}

/** Entries with from ≤ date ≤ to (both bounds inclusive), in date order. */
export function entriesInRange(from: DayString, to: DayString): Promise<Entry[]> {
  return db.entries.where('date').between(from, to, true, true).toArray()
}

/** Total number of entries across the whole DB — used to tell an empty scope
 * apart from a genuinely empty database. */
export function countEntries(): Promise<number> {
  return db.entries.count()
}

/** Entries written after `since` (epoch ms): "changed since your last backup". */
export function countEntriesChangedSince(since: number): Promise<number> {
  return db.entries.filter((e) => (e.updatedAt ?? 0) > since).count()
}
