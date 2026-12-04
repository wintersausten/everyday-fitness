import type { SmoothingMode } from '../db/types.ts'
import { addDays, spanDays } from './dates.ts'
import type { StatPoint } from './stats.ts'

/** Trailing window for ma7: 7 calendar days ending at each point's date. */
const MA_WINDOW_DAYS = 7

/**
 * Damped-trend EMA parameters (Holt's linear method with a damped trend),
 * all per *calendar day*:
 * - LEVEL_ALPHA: how far each entry pulls the line toward it. 0.1 keeps the
 *   line as smooth as a plain 0.1 EMA.
 * - TREND_BETA: how fast the estimated rate of change follows the line.
 * - TREND_PHI: the share of the estimated rate kept each day. Below 1, the
 *   projection fades, so the line levels off when weight does instead of
 *   overshooting much, and a gap never projects more than PHI/(1−PHI) ≈ 8
 *   days of trend.
 * BETA and PHI trade lag against the dip below a new plateau. Along a fixed
 * lag, a faster-learning, faster-fading trend dips less at almost no cost in
 * noise. Tuned for ≈4 days of lag with the dip under 0.25 lb at 1–1.5 lb/wk.
 * On a steady trend this trails by ≈4.1 days (vs 9 for a plain 0.1 EMA and 3
 * for ma7) and dips ≈1 day of slope below a new plateau, deepest ~2 weeks in
 * and gone in ~3. The tuning is compared in design/smoothing-options.html.
 */
const LEVEL_ALPHA = 0.1
const TREND_BETA = 0.15
const TREND_PHI = 0.89

/**
 * Smooth a series (ascending by date) into the trend series: same dates, same
 * length, only `kg` changes — no points fabricated for missing days.
 *
 * - 'ma7': mean of points within the trailing 7 *calendar days* inclusive of
 *   each point's date (a calendar window, not the last 7 entries — with gaps
 *   these differ).
 * - 'ema': damped-trend exponential smoothing in date order (see the
 *   constants above), seeded with the first value and a zero trend. Weights
 *   are per calendar day: across a gap of d days the line is projected along
 *   the fading trend, then each weight becomes 1 − (1 − w)^d, as if the
 *   missed days had passed. Daily entries give the textbook recurrence.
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
  let level = 0
  let trend = 0 // kg per day
  for (let i = 0; i < points.length; i++) {
    if (i === 0) {
      level = points[0].kg
    } else {
      const days = spanDays(points[i - 1].date, points[i].date)
      // φ + φ² + … + φ^days: the damped trend summed over the elapsed days.
      const projectedDays = (TREND_PHI * (1 - TREND_PHI ** days)) / (1 - TREND_PHI)
      const alpha = 1 - (1 - LEVEL_ALPHA) ** days
      const beta = 1 - (1 - TREND_BETA) ** days
      const prevLevel = level
      level = alpha * points[i].kg + (1 - alpha) * (prevLevel + trend * projectedDays)
      trend = beta * ((level - prevLevel) / days) + (1 - beta) * trend * TREND_PHI ** days
    }
    out.push({ date: points[i].date, kg: level })
  }
  return out
}
