import { describe, expect, it } from 'vitest'
import { MIN_SPAN_FRACTION, computeYViewport } from '../src/lib/chartDomain.ts'

const span = ({ domain }: { domain: [number, number] }) => domain[1] - domain[0]

describe('computeYViewport', () => {
  it('does not zoom into a small maintenance wobble', () => {
    // ~6 lb of noise around 215 lb (the "Maintain" screenshot case).
    const v = computeYViewport([213.6, 212.5, 214.6, 212.2, 213.7, 211.6, 216.4, 217.7, 214.3])
    expect(span(v)).toBeGreaterThanOrEqual(215 * MIN_SPAN_FRACTION)
    expect(v.domain[0]).toBeLessThanOrEqual(211.6)
    expect(v.domain[1]).toBeGreaterThanOrEqual(217.7)
  })

  it('keeps a nearby goal in view with room above it', () => {
    const v = computeYViewport([211.6, 213.6, 217.7, 214.3], 220)
    expect(v.domain[0]).toBeLessThanOrEqual(211.6)
    expect(v.domain[1]).toBeGreaterThan(220)
  })

  it('extends to a distant goal', () => {
    const v = computeYViewport([200, 202], 170)
    expect(v.domain[0]).toBeLessThan(170)
    expect(v.domain[1]).toBeGreaterThan(202)
  })

  it('handles a single point / flat series without collapsing', () => {
    const v = computeYViewport([80, 80, 80])
    expect(span(v)).toBeGreaterThanOrEqual(80 * MIN_SPAN_FRACTION)
    expect(v.domain[0]).toBeLessThan(80)
    expect(v.domain[1]).toBeGreaterThan(80)
  })

  it('leaves wide ranges alone (no artificial zoom-out beyond the data)', () => {
    const v = computeYViewport([250, 230, 210, 200])
    expect(v.domain[0]).toBeLessThan(200)
    expect(v.domain[1]).toBeGreaterThan(250)
    expect(span(v)).toBeLessThanOrEqual(100)
  })

  it('emits 4–6 evenly spaced round ticks spanning the domain', () => {
    for (const vals of [[213, 217], [97.1, 98.4], [60], [250, 200], [180.2, 180.9]]) {
      const { domain, ticks } = computeYViewport(vals)
      expect(ticks.length).toBeGreaterThanOrEqual(4)
      expect(ticks.length).toBeLessThanOrEqual(6)
      expect(ticks[0]).toBe(domain[0])
      expect(ticks[ticks.length - 1]).toBe(domain[1])
      const step = ticks[1] - ticks[0]
      const mag = 10 ** Math.floor(Math.log10(step))
      expect([1, 2, 5]).toContain(Math.round(step / mag))
      // Ticks are integer multiples of the step (round labels).
      for (const t of ticks) expect(Math.abs(t / step - Math.round(t / step))).toBeLessThan(1e-9)
    }
  })

  it('ignores a non-finite goal', () => {
    expect(computeYViewport([80, 81], Number.NaN)).toEqual(computeYViewport([80, 81]))
  })
})
