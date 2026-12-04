/**
 * Y-axis viewport for the trend chart.
 *
 * Recharts' `['auto', 'auto']` fits the data tightly, so a 3 lb wobble fills
 * the whole card and reads like a dramatic swing. Instead the visible span is
 * floored at a fraction of body weight — a physically meaningful scale, and
 * unit-agnostic — so small changes look small. A goal, when given, is always
 * inside the viewport.
 *
 * The domain is built from whole tick steps (1/2/5 × 10^n), so the top and
 * bottom edges sit on gridlines and labels are round numbers.
 */

/** Minimum visible span as a fraction of the plotted weight (5% ≈ 11 lb at 215 lb). */
export const MIN_SPAN_FRACTION = 0.05
/** Breathing room so points and the goal line don't sit on the edge, as a fraction of the min span. */
const EDGE_PAD_FRACTION = 0.05
const MIN_INTERVALS = 3
const MAX_INTERVALS = 5

export interface YViewport {
  domain: [number, number]
  ticks: number[]
}

/** Round off float noise from step arithmetic (e.g. 0.1 × 3). */
function clean(n: number): number {
  return Math.round(n * 1e6) / 1e6
}

/** 1, 2, 5 × 10^n step candidates starting at or just below `from`. */
function* niceSteps(from: number): Generator<number> {
  let mag = 10 ** Math.floor(Math.log10(from))
  for (;;) {
    for (const m of [1, 2, 5]) yield m * mag
    mag *= 10
  }
}

/**
 * @param values Plotted values in display units (raw and trend). Must be non-empty.
 * @param goal   Goal weight in display units, if one should be kept in view.
 */
export function computeYViewport(values: number[], goal?: number | null): YViewport {
  const all = goal != null && Number.isFinite(goal) ? [...values, goal] : values
  const lo = Math.min(...all)
  const hi = Math.max(...all)
  const mid = (lo + hi) / 2

  const minSpan = Math.max(Math.abs(mid) * MIN_SPAN_FRACTION, 1e-6)
  const pad = minSpan * EDGE_PAD_FRACTION
  const needLo = lo - pad
  const needHi = hi + pad

  // Smallest step for which some whole-step window of MIN..MAX intervals
  // covers the padded data and is at least `minSpan` wide.
  for (const step of niceSteps(Math.max(needHi - needLo, minSpan) / MAX_INTERVALS)) {
    const kMax = Math.floor(clean(needLo / step))
    for (let n = Math.max(MIN_INTERVALS, Math.ceil(clean(minSpan / step))); n <= MAX_INTERVALS; n++) {
      const kMin = Math.ceil(clean(needHi / step)) - n
      if (kMin > kMax) continue
      // Of the windows that fit, take the one that best centres the data.
      const ideal = (mid - (n * step) / 2) / step
      const k = Math.min(kMax, Math.max(kMin, Math.round(ideal)))
      const ticks = Array.from({ length: n + 1 }, (_, i) => clean((k + i) * step))
      return { domain: [ticks[0], ticks[n]], ticks }
    }
  }
  /* c8 ignore next — the step sequence is unbounded, so a window is always found. */
  throw new Error('unreachable')
}
