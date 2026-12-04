import { describe, expect, it } from 'vitest'
import { addDays } from '../src/lib/dates.ts'
import { smooth } from '../src/lib/smoothing.ts'
import type { StatPoint } from '../src/lib/stats.ts'

const pt = (date: string, kg: number): StatPoint => ({ date, kg })

describe('smooth', () => {
  it('returns an empty series for an empty input in every mode', () => {
    expect(smooth([], 'ma7')).toEqual([])
    expect(smooth([], 'ema')).toEqual([])
    expect(smooth([], 'off')).toEqual([])
  })

  it('off is the identity', () => {
    const points = [pt('2026-07-01', 80), pt('2026-07-05', 81)]
    expect(smooth(points, 'off')).toEqual(points)
  })

  describe('ma7', () => {
    it('averages over consecutive days', () => {
      // Means: 80; (80+81)/2; (80+81+82)/3.
      const result = smooth(
        [pt('2026-07-01', 80), pt('2026-07-02', 81), pt('2026-07-03', 82)],
        'ma7',
      )
      expect(result).toEqual([
        pt('2026-07-01', 80),
        pt('2026-07-02', 80.5),
        pt('2026-07-03', 81),
      ])
    })

    it('window is 7 calendar days inclusive: 6 days back is in, 7 days back is out', () => {
      // 07-07's window starts 07-01 → both points → mean 81.
      const inside = smooth([pt('2026-07-01', 80), pt('2026-07-07', 82)], 'ma7')
      expect(inside[1]).toEqual(pt('2026-07-07', 81))
      // 07-08's window starts 07-02 → 07-01 excluded → raw value.
      const outside = smooth([pt('2026-07-01', 80), pt('2026-07-08', 82)], 'ma7')
      expect(outside[1]).toEqual(pt('2026-07-08', 82))
    })

    it('uses calendar days, not the last 7 entries, when the log has gaps', () => {
      // 07-10's window is [07-04..07-10]: none of the earlier entries fall in
      // it, so its trend value is its own weight — a last-7-entries average
      // would give (80+81+82+90)/4 = 83.25 instead.
      const result = smooth(
        [pt('2026-07-01', 80), pt('2026-07-02', 81), pt('2026-07-03', 82), pt('2026-07-10', 90)],
        'ma7',
      )
      expect(result).toEqual([
        pt('2026-07-01', 80),
        pt('2026-07-02', 80.5),
        pt('2026-07-03', 81),
        pt('2026-07-10', 90),
      ])
    })

    it('drops points as they age out of the trailing window', () => {
      // Eight consecutive days weighted 1..8: day 7 averages 1..7 = 4,
      // day 8 drops the 1 and averages 2..8 = 5.
      const points = Array.from({ length: 8 }, (_, i) => pt(`2026-07-0${i + 1}`, i + 1))
      const result = smooth(points, 'ma7')
      expect(result[6]).toEqual(pt('2026-07-07', 4))
      expect(result[7]).toEqual(pt('2026-07-08', 5))
    })
  })

  describe('ema', () => {
    it('seeds with the first value and applies alpha 0.2 per day', () => {
      // 80; 0.2·81 + 0.8·80 = 80.2; 0.2·79 + 0.8·80.2 = 79.96.
      const result = smooth(
        [pt('2026-07-01', 80), pt('2026-07-02', 81), pt('2026-07-03', 79)],
        'ema',
      )
      expect(result[0].kg).toBe(80)
      expect(result[1].kg).toBeCloseTo(80.2, 10)
      expect(result[2].kg).toBeCloseTo(79.96, 10)
    })

    it('decays per calendar day: a d-day gap uses 1 − 0.8^d', () => {
      // 3-day gap: α = 1 − 0.8³ = 0.488 → 0.488·84 + 0.512·80 = 81.952.
      const gapped = smooth([pt('2026-07-01', 80), pt('2026-07-04', 84)], 'ema')
      expect(gapped[1].kg).toBeCloseTo(81.952, 10)
    })

    it('a gap is equivalent to logging the same weight on the missed days', () => {
      // Repeating the new value daily decays the old one by 0.8 per day, so
      // the gapped series must land on the same trend value.
      const gapped = smooth([pt('2026-07-01', 80), pt('2026-07-04', 84)], 'ema')
      const filled = smooth(
        [pt('2026-07-01', 80), pt('2026-07-02', 84), pt('2026-07-03', 84), pt('2026-07-04', 84)],
        'ema',
      )
      expect(gapped[1].kg).toBeCloseTo(filled[3].kg, 10)
    })

    it('trails a steady linear trend by (1 − α)/α = 4 days', () => {
      // 60 days falling 0.1 kg/day: steady-state lag is 4 days → 0.4 kg high.
      const points = Array.from({ length: 60 }, (_, i) =>
        pt(addDays('2026-07-01', i), 100 - 0.1 * i),
      )
      const result = smooth(points, 'ema')
      expect(result[59].kg - points[59].kg).toBeCloseTo(0.4, 3)
    })
  })

  it('never mutates the input series', () => {
    const points = [pt('2026-07-01', 80), pt('2026-07-02', 81)]
    smooth(points, 'ma7')
    smooth(points, 'ema')
    expect(points).toEqual([pt('2026-07-01', 80), pt('2026-07-02', 81)])
  })
})
