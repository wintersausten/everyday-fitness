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

  describe('ema (damped trend)', () => {
    const daily = (from: string, kgs: number[]) => kgs.map((kg, i) => pt(addDays(from, i), kg))

    it('follows the damped-trend recurrence for daily entries', () => {
      // Day 1: level = 0.1·81 + 0.9·(80 + 0.89·0) = 80.1; trend = 0.15·0.1 = 0.015.
      // Day 2: level = 0.1·79 + 0.9·(80.1 + 0.89·0.015) = 80.002015.
      const result = smooth(daily('2026-07-01', [80, 81, 79]), 'ema')
      expect(result[0].kg).toBe(80)
      expect(result[1].kg).toBeCloseTo(80.1, 10)
      expect(result[2].kg).toBeCloseTo(80.002015, 10)
    })

    it('a gap of d days applies the per-day weight d times', () => {
      // Zero trend after one point, so only the level weight matters:
      // 1 − 0.9³ = 0.271 → 0.271·84 + 0.729·80 = 81.084.
      const result = smooth([pt('2026-07-01', 80), pt('2026-07-04', 84)], 'ema')
      expect(result[1].kg).toBeCloseTo(81.084, 10)
    })

    it('a constant weight stays constant, gaps included', () => {
      const points = [pt('2026-07-01', 80), pt('2026-07-02', 80), pt('2026-07-20', 80), pt('2026-09-01', 80)]
      for (const p of smooth(points, 'ema')) expect(p.kg).toBeCloseTo(80, 10)
    })

    it('trails a steady linear trend by ≈4.1 days, under half a plain 0.1 EMA', () => {
      // Steady state: trend = βs / (1 − (1−β)φ); lag = (1−α)(s − φ·trend)/α
      // = 9·(1 − 0.89·0.15/0.2435)·s ≈ 4.0657 days of slope.
      const points = daily('2026-01-01', Array.from({ length: 300 }, (_, i) => 100 - 0.1 * i))
      const result = smooth(points, 'ema')
      const lagKg = result[299].kg - points[299].kg
      expect(lagKg).toBeCloseTo(0.1 * 9 * (1 - (0.89 * 0.15) / (1 - 0.85 * 0.89)), 3)
    })

    it('levels off with the weight instead of continuing the old trend', () => {
      // 60 days falling 0.1 kg/day, then 60 days flat at 94.
      const kgs = Array.from({ length: 120 }, (_, i) => 100 - 0.1 * Math.min(i, 60))
      const result = smooth(daily('2026-01-01', kgs), 'ema')
      const tail = result.slice(-10)
      for (const p of tail) expect(Math.abs(p.kg - 94)).toBeLessThan(0.05)
      // The damped trend overshoots a little: ≈1 day of the old slope at
      // worst (≈0.099 kg here). Pin it under 1.1 days of slope.
      expect(Math.min(...result.map((p) => p.kg))).toBeGreaterThan(94 - 0.11)
    })

    it('projects a bounded amount of trend across a long gap', () => {
      // Learn a 0.1 kg/day loss, then a 200-day lapse. The undamped projection
      // would be 20 kg; the damped one is at most φ/(1−φ) ≈ 8.1 days of trend.
      const before = daily('2026-01-01', Array.from({ length: 60 }, (_, i) => 100 - 0.1 * i))
      const last = before[before.length - 1]
      const result = smooth([...before, pt(addDays(last.date, 200), last.kg)], 'ema')
      const end = result[result.length - 1].kg
      expect(end).toBeGreaterThan(last.kg - (0.89 / 0.11) * 0.1)
      expect(end).toBeLessThanOrEqual(result[result.length - 2].kg)
    })
  })

  it('never mutates the input series', () => {
    const points = [pt('2026-07-01', 80), pt('2026-07-02', 81)]
    smooth(points, 'ma7')
    smooth(points, 'ema')
    expect(points).toEqual([pt('2026-07-01', 80), pt('2026-07-02', 81)])
  })
})
