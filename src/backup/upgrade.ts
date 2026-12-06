/**
 * Backup format upgrade chain (BACKUP.md §5). UPGRADES[n] converts the `data`
 * of a format-n file into format n+1: a pure function on plain JSON. Restoring
 * a format-k file runs steps k … FORMAT_VERSION-1 in order, then validates
 * against the current shape.
 *
 * Empty while FORMAT_VERSION is 1. When bumping to 2, add UPGRADES[1] (an
 * identity step is fine for a new optional field) and freeze a v2 fixture;
 * the v1 fixtures must keep passing untouched.
 */
import { FORMAT_VERSION } from './format.ts'

export type FormatData = Record<string, unknown>
export type UpgradeStep = (data: FormatData) => FormatData

export const UPGRADES: Readonly<Record<number, UpgradeStep>> = {}

export function upgradeData(
  data: FormatData,
  fromVersion: number,
  upgrades: Readonly<Record<number, UpgradeStep>> = UPGRADES,
  toVersion: number = FORMAT_VERSION,
): FormatData {
  let current = data
  for (let v = fromVersion; v < toVersion; v++) {
    const step = upgrades[v]
    if (!step) throw new Error(`No upgrade from backup format ${v} to ${v + 1}`)
    current = step(current)
  }
  return current
}
