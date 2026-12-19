import { describe, expect, it } from 'vitest'
import type { DailyBar } from '../api/types'
import { computePerformanceMetrics } from './performanceMetrics'

function makeBar(overrides: Partial<DailyBar> = {}): DailyBar {
  return {
    session_date: '2026-01-05',
    open: '100.0000',
    high: '105.0000',
    low: '99.0000',
    close: '102.0000',
    volume: 1_000_000,
    data_provider: 'alpaca',
    feed: 'iex',
    ...overrides,
  }
}

describe('computePerformanceMetrics', () => {
  it('returns undefined for an empty array', () => {
    expect(computePerformanceMetrics([])).toBeUndefined()
  })

  it('reports latest close and period high/low for a single bar, but no change or return', () => {
    const bars = [makeBar({ close: '102.0000', high: '105.0000', low: '99.0000' })]

    const result = computePerformanceMetrics(bars)

    expect(result).toEqual({
      latestClose: '102.0000',
      dailyChangeAbsolute: undefined,
      dailyChangePercent: undefined,
      periodReturnPercent: undefined,
      periodHigh: '105.0000',
      periodLow: '99.0000',
    })
  })

  it('computes every metric for exactly two bars', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000', high: '101.0000', low: '99.0000' }),
      makeBar({ session_date: '2026-01-06', close: '101.0000', high: '102.0000', low: '100.0000' }),
    ]

    const result = computePerformanceMetrics(bars)

    expect(result).toEqual({
      latestClose: '101.0000',
      dailyChangeAbsolute: '1.0000',
      dailyChangePercent: '1.00',
      periodReturnPercent: '1.00',
      periodHigh: '102.0000',
      periodLow: '99.0000',
    })
  })

  it('finds period high/low across many bars, not just the first or last', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000', high: '101.0000', low: '99.0000' }),
      makeBar({ session_date: '2026-01-06', close: '103.0000', high: '110.0000', low: '95.0000' }),
      makeBar({ session_date: '2026-01-07', close: '101.0000', high: '104.0000', low: '100.0000' }),
      makeBar({ session_date: '2026-01-08', close: '102.0000', high: '103.0000', low: '101.0000' }),
      makeBar({ session_date: '2026-01-09', close: '104.0000', high: '105.0000', low: '103.0000' }),
    ]

    const result = computePerformanceMetrics(bars)

    expect(result?.periodHigh).toBe('110.0000') // from the middle bar
    expect(result?.periodLow).toBe('95.0000') // from the middle bar
    expect(result?.latestClose).toBe('104.0000')
  })

  it('reports a positive daily change', () => {
    const bars = [
      makeBar({ close: '100.0000' }),
      makeBar({ close: '101.5000' }),
    ]

    const result = computePerformanceMetrics(bars)

    expect(result?.dailyChangeAbsolute).toBe('1.5000')
    expect(result?.dailyChangePercent).toBe('1.50')
  })

  it('reports a negative daily change with a leading minus sign', () => {
    const bars = [
      makeBar({ close: '100.0000' }),
      makeBar({ close: '98.5000' }),
    ]

    const result = computePerformanceMetrics(bars)

    expect(result?.dailyChangeAbsolute).toBe('-1.5000')
    expect(result?.dailyChangePercent).toBe('-1.50')
  })

  it('reports an exact zero daily change', () => {
    const bars = [makeBar({ close: '100.0000' }), makeBar({ close: '100.0000' })]

    const result = computePerformanceMetrics(bars)

    expect(result?.dailyChangeAbsolute).toBe('0.0000')
    expect(result?.dailyChangePercent).toBe('0.00')
  })

  it('reports a positive period return', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '105.0000' }),
      makeBar({ session_date: '2026-01-07', close: '110.0000' }),
    ]

    const result = computePerformanceMetrics(bars)

    expect(result?.periodReturnPercent).toBe('10.00')
  })

  it('reports a negative period return', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '95.0000' }),
      makeBar({ session_date: '2026-01-07', close: '90.0000' }),
    ]

    const result = computePerformanceMetrics(bars)

    expect(result?.periodReturnPercent).toBe('-10.00')
  })

  it('reports an exact zero period return when the first and last close match, even with different bars between them', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '150.0000' }),
      makeBar({ session_date: '2026-01-07', close: '50.0000' }),
      makeBar({ session_date: '2026-01-08', close: '100.0000' }),
    ]

    const result = computePerformanceMetrics(bars)

    expect(result?.periodReturnPercent).toBe('0.00')
  })

  it('reads the highest high from the high column, not close', () => {
    // close is deliberately larger than high on the other bar, proving
    // periodHigh is read from `.high` specifically.
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '50.0000', high: '60.0000', low: '40.0000' }),
      makeBar({ session_date: '2026-01-06', close: '200.0000', high: '55.0000', low: '45.0000' }),
    ]

    const result = computePerformanceMetrics(bars)

    expect(result?.periodHigh).toBe('60.0000')
  })

  it('reads the lowest low from the low column, not close', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '200.0000', high: '210.0000', low: '190.0000' }),
      makeBar({ session_date: '2026-01-06', close: '1.0000', high: '205.0000', low: '195.0000' }),
    ]

    const result = computePerformanceMetrics(bars)

    expect(result?.periodLow).toBe('190.0000')
  })

  it('preserves exactly four decimal places for price-scale outputs', () => {
    const bars = [makeBar({ close: '100.0000', high: '105.0000', low: '99.0000' })]

    const result = computePerformanceMetrics(bars)

    expect(result?.latestClose).toBe('100.0000')
    expect(result?.periodHigh).toBe('105.0000')
    expect(result?.periodLow).toBe('99.0000')
  })

  it('preserves a sub-cent price difference exactly (0.0001)', () => {
    const bars = [makeBar({ close: '100.0000' }), makeBar({ close: '100.0001' })]

    const result = computePerformanceMetrics(bars)

    expect(result?.dailyChangeAbsolute).toBe('0.0001')
  })

  it('computes a difference exactly where naive floating-point subtraction would not', () => {
    // 0.3 - 0.1 in native JS float arithmetic is 0.19999999999999998,
    // not exactly 0.2 -- demonstrated directly below. The bigint path
    // must not be subject to this.
    expect(Number('0.3000') - Number('0.1000')).not.toBe(0.2)

    const bars = [makeBar({ close: '0.1000' }), makeBar({ close: '0.3000' })]

    const result = computePerformanceMetrics(bars)

    expect(result?.dailyChangeAbsolute).toBe('0.2000')
  })

  it('rounds an exact percentage tie away from zero, deterministically', () => {
    // previous close 8.0000, latest close 8.0004: true change-percent is
    // exactly 0.005%, a dead-center tie at the second decimal place.
    const bars = [makeBar({ close: '8.0000' }), makeBar({ close: '8.0004' })]

    const result = computePerformanceMetrics(bars)

    expect(result?.dailyChangePercent).toBe('0.01')
  })

  it('rounds a negative exact percentage tie away from zero too', () => {
    const bars = [makeBar({ close: '8.0000' }), makeBar({ close: '7.9996' })]

    const result = computePerformanceMetrics(bars)

    expect(result?.dailyChangePercent).toBe('-0.01')
  })

  it('returns undefined percentages instead of Infinity/NaN/zero for a zero denominator', () => {
    // Constructed directly (never reachable through the real API, which
    // enforces close > 0) specifically to exercise this defensive path.
    const bars = [makeBar({ close: '0.0000' }), makeBar({ close: '5.0000' })]

    const result = computePerformanceMetrics(bars)

    expect(result?.dailyChangePercent).toBeUndefined()
    expect(result?.periodReturnPercent).toBeUndefined()
    // The absolute change is still a well-defined, non-percentage value.
    expect(result?.dailyChangeAbsolute).toBe('5.0000')
  })

  it('does not mutate the input array or its bars', () => {
    const bars = Object.freeze([
      Object.freeze(makeBar({ session_date: '2026-01-05', close: '100.0000' })),
      Object.freeze(makeBar({ session_date: '2026-01-06', close: '101.0000' })),
    ])

    expect(() => computePerformanceMetrics(bars)).not.toThrow()
    expect(bars).toHaveLength(2)
    expect(bars[0].close).toBe('100.0000')
    expect(bars[1].close).toBe('101.0000')
  })

  it('compares the last two array-adjacent bars for daily change even when their session dates are not consecutive', () => {
    const bars = [
      makeBar({ session_date: '2026-01-02', close: '90.0000' }),
      makeBar({ session_date: '2026-01-30', close: '100.0000' }), // a large calendar gap
      makeBar({ session_date: '2026-02-02', close: '103.0000' }), // Fri -> Mon, 3 calendar days
    ]

    const result = computePerformanceMetrics(bars)

    // Must use bars[1] and bars[2] -- array-adjacent -- not bars[0],
    // regardless of how many calendar days separate any of them.
    expect(result?.dailyChangeAbsolute).toBe('3.0000')
  })

  it('never includes a bigint in its result (the result is JSON-serializable)', () => {
    const bars = [makeBar({ close: '100.0000' }), makeBar({ close: '101.0000' })]

    const result = computePerformanceMetrics(bars)

    expect(() => JSON.stringify(result)).not.toThrow()
  })
})
