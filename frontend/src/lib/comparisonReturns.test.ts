import { describe, expect, it } from 'vitest'
import type { DailyBar } from '../api/types'
import { computeComparisonReturns } from './comparisonReturns'

function makeBar(sessionDate: string, close: string, overrides: Partial<DailyBar> = {}): DailyBar {
  return {
    session_date: sessionDate,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1_000_000,
    data_provider: 'alpaca',
    feed: 'iex',
    ...overrides,
  }
}

function seriesFor(result: ReturnType<typeof computeComparisonReturns>, symbol: string) {
  if (result.status !== 'ok') {
    throw new Error(`expected status 'ok', got '${result.status}'`)
  }
  const found = result.series.find((s) => s.symbol === symbol)
  if (!found) {
    throw new Error(`no series found for ${symbol}`)
  }
  return found
}

describe('computeComparisonReturns', () => {
  it('normalizes two securities with identical dates', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '110.0000')],
      MSFT: [makeBar('2026-01-05', '200.0000'), makeBar('2026-01-06', '190.0000')],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.baselineDate).toBe('2026-01-05')
    expect(seriesFor(result, 'AAPL').points).toEqual([
      { sessionDate: '2026-01-05', returnPercent: '0.00' },
      { sessionDate: '2026-01-06', returnPercent: '10.00' },
    ])
    expect(seriesFor(result, 'MSFT').points).toEqual([
      { sessionDate: '2026-01-05', returnPercent: '0.00' },
      { sessionDate: '2026-01-06', returnPercent: '-5.00' },
    ])
    expect(result.excludedSymbols).toEqual([])
  })

  it('normalizes three securities with overlapping (not identical) date ranges', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-02', '100.0000'), makeBar('2026-01-05', '110.0000'), makeBar('2026-01-06', '121.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '55.0000'), makeBar('2026-01-07', '60.0000')],
      NVDA: [makeBar('2026-01-04', '10.0000'), makeBar('2026-01-05', '20.0000'), makeBar('2026-01-06', '25.0000')],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    // Earliest date common to all three.
    expect(result.baselineDate).toBe('2026-01-05')
    expect(seriesFor(result, 'AAPL').points.map((p) => p.sessionDate)).toEqual(['2026-01-05', '2026-01-06'])
    expect(seriesFor(result, 'NVDA').points[0]).toEqual({ sessionDate: '2026-01-05', returnPercent: '0.00' })
    expect(seriesFor(result, 'NVDA').points[1]).toEqual({ sessionDate: '2026-01-06', returnPercent: '25.00' })
  })

  it('normalizes five securities sharing a common baseline', () => {
    const symbols = ['AAPL', 'MSFT', 'NVDA', 'SPY', 'QQQ']
    const bars: Record<string, DailyBar[]> = {}
    for (const symbol of symbols) {
      bars[symbol] = [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '120.0000')]
    }

    const result = computeComparisonReturns(bars)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.series).toHaveLength(5)
    for (const symbol of symbols) {
      expect(seriesFor(result, symbol).points[1].returnPercent).toBe('20.00')
    }
  })

  it('finds the earliest common date even when it falls right after a gap (e.g. weekend/holiday with no bars)', () => {
    // Neither security has a bar on Sat 2026-01-03 or Sun 2026-01-04 --
    // the data simply starts on the following Monday for both.
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '105.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '51.0000')],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.baselineDate).toBe('2026-01-05')
  })

  it('excludes a symbol with no bars, explicitly, while still comparing the rest', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '110.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '55.0000')],
      ZZZZ: [],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.excludedSymbols).toEqual([{ symbol: 'ZZZZ', reason: 'no-data' }])
    expect(result.series.map((s) => s.symbol).sort()).toEqual(['AAPL', 'MSFT'])
  })

  it('reports multiple empty symbols explicitly rather than dropping them silently', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000')],
      ZZZZ: [],
      YYYY: [],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.excludedSymbols.sort((a, b) => a.symbol.localeCompare(b.symbol))).toEqual([
      { symbol: 'YYYY', reason: 'no-data' },
      { symbol: 'ZZZZ', reason: 'no-data' },
    ])
  })

  it('returns insufficient-data when fewer than two symbols have any bars', () => {
    const resultWithOne = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000')],
      ZZZZ: [],
    })
    expect(resultWithOne).toEqual({
      status: 'insufficient-data',
      excludedSymbols: [{ symbol: 'ZZZZ', reason: 'no-data' }],
    })

    const resultWithZero = computeComparisonReturns({ AAPL: [], MSFT: [] })
    expect(resultWithZero.status).toBe('insufficient-data')
  })

  it('returns insufficient-overlap for two non-empty symbols with disjoint dates', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '101.0000')],
      MSFT: [makeBar('2026-02-05', '50.0000'), makeBar('2026-02-06', '51.0000')],
    })

    expect(result).toEqual({ status: 'insufficient-overlap', excludedSymbols: [] })
  })

  it('uses a baseline date that occurs after the earliest date of one security, and excludes that security\'s earlier bars', () => {
    const result = computeComparisonReturns({
      AAPL: [
        makeBar('2026-01-02', '90.0000'),
        makeBar('2026-01-03', '95.0000'),
        makeBar('2026-01-05', '100.0000'),
        makeBar('2026-01-06', '110.0000'),
      ],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '55.0000')],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.baselineDate).toBe('2026-01-05')
    // AAPL's 01-02 and 01-03 bars predate the shared baseline and must not appear.
    expect(seriesFor(result, 'AAPL').points.map((p) => p.sessionDate)).toEqual(['2026-01-05', '2026-01-06'])
  })

  it('computes a positive return', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '125.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '50.0000')],
    })
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(seriesFor(result, 'AAPL').points[1].returnPercent).toBe('25.00')
  })

  it('computes a negative return', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '75.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '50.0000')],
    })
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(seriesFor(result, 'AAPL').points[1].returnPercent).toBe('-25.00')
  })

  it('computes an exact zero return when a later close equals the baseline close', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '150.0000'), makeBar('2026-01-07', '100.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '50.0000'), makeBar('2026-01-07', '50.0000')],
    })
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(seriesFor(result, 'AAPL').points[2].returnPercent).toBe('0.00')
  })

  it('rounds to exactly two decimal places for a non-tie value', () => {
    // 100 -> 103.33 is a +3.33% move (not a round number), exercising
    // ordinary (non-tie) rounding.
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '3.0000'), makeBar('2026-01-06', '3.1000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '50.0000')],
    })
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    // (3.1000 - 3.0000) / 3.0000 * 100 = 3.3333...% -> rounds to 3.33.
    expect(seriesFor(result, 'AAPL').points[1].returnPercent).toBe('3.33')
  })

  it('rounds a positive exact percentage tie away from zero', () => {
    // previous 8.0000 -> 8.0004 is exactly 0.005%, a dead-center tie.
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '8.0000'), makeBar('2026-01-06', '8.0004')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '50.0000')],
    })
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(seriesFor(result, 'AAPL').points[1].returnPercent).toBe('0.01')
  })

  it('rounds a negative exact percentage tie away from zero', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '8.0000'), makeBar('2026-01-06', '7.9996')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '50.0000')],
    })
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(seriesFor(result, 'AAPL').points[1].returnPercent).toBe('-0.01')
  })

  it('preserves a sub-cent price change exactly (0.0001) without emitting negative zero', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '99.9999')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '50.0000')],
    })
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    // -0.0001% rounds to 0.00 at 2 decimals -- and bigint has no distinct
    // negative zero, so this must render as "0.00", never "-0.00".
    const value = seriesFor(result, 'AAPL').points[1].returnPercent
    expect(value).toBe('0.00')
    expect(value.startsWith('-')).toBe(false)
  })

  it('excludes a symbol whose baseline close is exactly zero, with a distinct reason, while still comparing the rest when enough valid symbols remain', () => {
    // Constructed directly -- unreachable through the real API, which
    // enforces close > 0 -- specifically to exercise this defensive guard.
    // A third, valid symbol is included so two usable series remain after
    // AAPL is excluded (see the dedicated insufficient-data regression
    // tests below for what happens when too few remain).
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '0.0000'), makeBar('2026-01-06', '5.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '55.0000')],
      NVDA: [makeBar('2026-01-05', '10.0000'), makeBar('2026-01-06', '12.0000')],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.excludedSymbols).toEqual([{ symbol: 'AAPL', reason: 'zero-baseline-price' }])
    expect(result.series.map((s) => s.symbol).sort()).toEqual(['MSFT', 'NVDA'])
    expect(result.baselineDate).toBe('2026-01-05')
  })

  describe('insufficient-data after excluding zero-baseline-price symbols', () => {
    it('returns insufficient-data when 2 of 3 securities sharing a baseline have a zero close on it', () => {
      const result = computeComparisonReturns({
        AAPL: [makeBar('2026-01-05', '0.0000'), makeBar('2026-01-06', '5.0000')],
        MSFT: [makeBar('2026-01-05', '0.0000'), makeBar('2026-01-06', '55.0000')],
        NVDA: [makeBar('2026-01-05', '10.0000'), makeBar('2026-01-06', '12.0000')],
      })

      expect(result.status).toBe('insufficient-data')
      expect(result.excludedSymbols.sort((a, b) => a.symbol.localeCompare(b.symbol))).toEqual([
        { symbol: 'AAPL', reason: 'zero-baseline-price' },
        { symbol: 'MSFT', reason: 'zero-baseline-price' },
      ])
    })

    it('returns insufficient-data when 1 of 2 securities sharing a baseline has a zero close on it', () => {
      const result = computeComparisonReturns({
        AAPL: [makeBar('2026-01-05', '0.0000'), makeBar('2026-01-06', '5.0000')],
        MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '55.0000')],
      })

      expect(result).toEqual({
        status: 'insufficient-data',
        excludedSymbols: [{ symbol: 'AAPL', reason: 'zero-baseline-price' }],
      })
    })

    it('still returns ok with exactly two valid series when 1 of 3 securities sharing a baseline has a zero close on it', () => {
      const result = computeComparisonReturns({
        AAPL: [makeBar('2026-01-05', '0.0000'), makeBar('2026-01-06', '5.0000')],
        MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '55.0000')],
        NVDA: [makeBar('2026-01-05', '10.0000'), makeBar('2026-01-06', '12.0000')],
      })

      expect(result.status).toBe('ok')
      if (result.status !== 'ok') return
      expect(result.series).toHaveLength(2)
      expect(result.excludedSymbols).toEqual([{ symbol: 'AAPL', reason: 'zero-baseline-price' }])
      // Both surviving series must use the one same shared baseline date.
      expect(result.baselineDate).toBe('2026-01-05')
      expect(result.series.every((s) => s.points[0].sessionDate === result.baselineDate)).toBe(true)
    })

    it('leaves normal, fully-valid 2-to-5-security comparisons unaffected', () => {
      for (const count of [2, 3, 4, 5]) {
        const symbols = ['AAPL', 'MSFT', 'NVDA', 'SPY', 'QQQ'].slice(0, count)
        const bars: Record<string, DailyBar[]> = {}
        for (const symbol of symbols) {
          bars[symbol] = [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '110.0000')]
        }

        const result = computeComparisonReturns(bars)

        expect(result.status).toBe('ok')
        if (result.status !== 'ok') continue
        expect(result.series).toHaveLength(count)
        expect(result.excludedSymbols).toEqual([])
      }
    })
  })

  it('lets each security retain its own observed dates after the baseline, without forcing alignment', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '101.0000'), makeBar('2026-01-07', '102.0000')],
      // MSFT has no bar on 01-06 (e.g. a single-security data gap) but
      // resumes on 01-07 -- its series must reflect that, not a forced
      // union or intersection of dates.
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-07', '51.0000')],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(seriesFor(result, 'AAPL').points.map((p) => p.sessionDate)).toEqual([
      '2026-01-05',
      '2026-01-06',
      '2026-01-07',
    ])
    expect(seriesFor(result, 'MSFT').points.map((p) => p.sessionDate)).toEqual(['2026-01-05', '2026-01-07'])
  })

  it('never fabricates a session date absent from the input bars', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-07', '102.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-07', '51.0000')],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    const aaplDates = seriesFor(result, 'AAPL').points.map((p) => p.sessionDate)
    expect(aaplDates).not.toContain('2026-01-06')
    expect(aaplDates).toEqual(['2026-01-05', '2026-01-07'])
  })

  it('does not mutate the input record, its arrays, or its bars', () => {
    const input = Object.freeze({
      AAPL: Object.freeze([
        Object.freeze(makeBar('2026-01-05', '100.0000')),
        Object.freeze(makeBar('2026-01-06', '110.0000')),
      ]),
      MSFT: Object.freeze([
        Object.freeze(makeBar('2026-01-05', '50.0000')),
        Object.freeze(makeBar('2026-01-06', '55.0000')),
      ]),
    })

    expect(() => computeComparisonReturns(input)).not.toThrow()
    expect(input.AAPL).toHaveLength(2)
    expect(input.AAPL[0].close).toBe('100.0000')
    expect(input.MSFT[1].close).toBe('55.0000')
  })

  it('never includes a bigint in its result (the result is JSON-serializable)', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '110.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '55.0000')],
    })

    expect(() => JSON.stringify(result)).not.toThrow()
  })

  it('always starts every included series at exactly 0.00%', () => {
    const result = computeComparisonReturns({
      AAPL: [makeBar('2026-01-05', '100.0000'), makeBar('2026-01-06', '142.0000')],
      MSFT: [makeBar('2026-01-05', '50.0000'), makeBar('2026-01-06', '1.0000')],
      NVDA: [makeBar('2026-01-05', '9.9999'), makeBar('2026-01-06', '9.9999')],
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    for (const series of result.series) {
      expect(series.points[0]).toEqual({ sessionDate: '2026-01-05', returnPercent: '0.00' })
    }
  })
})
