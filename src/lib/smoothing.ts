import type { SmoothingMode } from '../db/types.ts'
import { addDays, spanDays } from './dates.ts'
import type { StatPoint } from './stats.ts'

/** Trailing window for ma7: 7 calendar days ending at each point's date. */
const MA_WINDOW_DAYS = 7

/**
 * EMA weight per *calendar day*. 0.2 ≈ the EMA equivalent of a 9-day moving
 * average (α = 2/(N+1)): on a steady trend it trails by (1−α)/α = 4 days, one
 * day more than ma7, with about the same day-to-day wiggle. 0.1 (the classic
 * Hacker's Diet value) trailed by 9 entries — ~2 lb behind at 1.3 lb/wk.
 */
const EMA_DAILY_ALPHA = 0.2

/**
 * Smooth a series (ascending by date) into the trend series: same dates, same
 * length, only `kg` changes — no points fabricated for missing days.
 *
 * - 'ma7': mean of points within the trailing 7 *calendar days* inclusive of
 *   each point's date (a calendar window, not the last 7 entries — with gaps
 *   these differ).
 * - 'ema': exponential moving average in date order, seeded with the first
 *   value. Decay is per calendar day, so a gap of d days applies
 *   α_eff = 1 − (1 − α)^d: the older trend fades as if the missed days had
 *   been logged, instead of anchoring the line for longer.
 * - 'off': the input series, unchanged.
 */
export function smooth(points: StatPoint[], mode: SmoothingMode): StatPoint[] {
  switch (mode) {
    case 'ma7':
      return movingAverage(points)
    case 'ema':
      return ema(points)
    case 'off':
      return points
  }
}

function movingAverage(points: StatPoint[]): StatPoint[] {
  const out: StatPoint[] = []
  let start = 0
  for (let i = 0; i < points.length; i++) {
    const windowStart = addDays(points[i].date, -(MA_WINDOW_DAYS - 1))
    while (points[start].date < windowStart) start++
    let sum = 0
    for (let j = start; j <= i; j++) sum += points[j].kg
    out.push({ date: points[i].date, kg: sum / (i - start + 1) })
  }
  return out
}

function ema(points: StatPoint[]): StatPoint[] {
  const out: StatPoint[] = []
  let prev = 0
  for (let i = 0; i < points.length; i++) {
    if (i === 0) {
      prev = points[0].kg
    } else {
      const days = spanDays(points[i - 1].date, points[i].date)
      const alpha = 1 - (1 - EMA_DAILY_ALPHA) ** days
      prev = alpha * points[i].kg + (1 - alpha) * prev
    }
    out.push({ date: points[i].date, kg: prev })
  }
  return out
}
