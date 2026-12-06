import { describe, expect, it } from 'vitest'
import { BACKED_UP_TABLE_NAMES, FORMAT_VERSION } from '../src/backup/format.ts'
import { DEVICE_LOCAL_TABLES, TABLE_SPECS } from '../src/backup/registry.ts'
import { UPGRADES, upgradeData } from '../src/backup/upgrade.ts'
import { db } from '../src/db/db.ts'

describe('backup registry', () => {
  it('accounts for every Dexie table: backed up or explicitly device-local (I10)', () => {
    const accounted = [...BACKED_UP_TABLE_NAMES, ...Object.keys(DEVICE_LOCAL_TABLES)].sort()
    expect(db.tables.map((t) => t.name).sort()).toEqual(accounted)
  })

  it('never lists a table as both backed up and device-local', () => {
    for (const name of BACKED_UP_TABLE_NAMES) expect(DEVICE_LOCAL_TABLES).not.toHaveProperty(name)
  })

  it('names each spec after its own table', () => {
    for (const name of BACKED_UP_TABLE_NAMES) expect(TABLE_SPECS[name].name).toBe(name)
  })
})

describe('upgradeData', () => {
  it('has a step for every format version below the current one', () => {
    for (let v = 1; v < FORMAT_VERSION; v++) expect(UPGRADES[v]).toBeTypeOf('function')
  })

  it('is a no-op at the current version', () => {
    const d = { entries: [] }
    expect(upgradeData(d, FORMAT_VERSION)).toBe(d)
  })

  it('runs steps in order from the file’s version', () => {
    const steps = {
      1: (d: Record<string, unknown>) => ({ ...d, trail: [...(d.trail as number[]), 1] }),
      2: (d: Record<string, unknown>) => ({ ...d, trail: [...(d.trail as number[]), 2] }),
    }
    expect(upgradeData({ trail: [] }, 1, steps, 3)).toEqual({ trail: [1, 2] })
    expect(upgradeData({ trail: [] }, 2, steps, 3)).toEqual({ trail: [2] })
  })

  it('refuses a chain with a missing step', () => {
    expect(() => upgradeData({}, 1, {}, 2)).toThrow(/No upgrade from backup format 1 to 2/)
  })
})
