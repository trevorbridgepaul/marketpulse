import { describe, expect, it } from 'vitest'
import type { DailyBar } from '../api/types'
import {
  deriveObservedWindowResult,
  summarizeWatchlistPerformance,
  type WatchlistMemberReturn,
} from './watchlistPerformance'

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

function observed(symbol: string, returnPercent: string): WatchlistMemberReturn {
  return { symbol, status: 'observed', returnPercent }
}

function unavailable(symbol: string): WatchlistMemberReturn {
  return { symbol, status: 'unavailable' }
}

function failed(symbol: string): WatchlistMemberReturn {
  return { symbol, status: 'failed' }
}

// --- summarizeWatchlistPerformance ---------------------------------------

describe('summarizeWatchlistPerformance - empty watchlist', () => {
  it('reports all-zero counts and no best/worst for an empty membership list', () => {
    const summary = summarizeWatchlistPerformance([])

    expect(summary).toEqual({
      totalCount: 0,
      positiveCount: 0,
      negativeCount: 0,
      unchangedCount: 0,
      unavailableCount: 0,
      best: null,
      worst: null,
    })
  })
})

describe('summarizeWatchlistPerformance - single security', () => {
  it('counts one positive security and makes it both best and worst', () => {
    const aapl = observed('AAPL', '5.00')
    const summary = summarizeWatchlistPerformance([aapl])

    expect(summary.totalCount).toBe(1)
    expect(summary.positiveCount).toBe(1)
    expect(summary.negativeCount).toBe(0)
    expect(summary.unchangedCount).toBe(0)
    // A single eligible security is deliberately both best and worst --
    // there is nothing else to compare it against.
    expect(summary.best).toBe(aapl)
    expect(summary.worst).toBe(aapl)
    expect(summary.best).toBe(summary.worst)
  })

  it('counts one negative security', () => {
    const summary = summarizeWatchlistPerformance([observed('MSFT', '-5.00')])

    expect(summary.negativeCount).toBe(1)
    expect(summary.positiveCount).toBe(0)
    expect(summary.unchangedCount).toBe(0)
  })

  it('counts one exactly unchanged security, still eligible for best/worst', () => {
    const nvda = observed('NVDA', '0.00')
    const summary = summarizeWatchlistPerformance([nvda])

    expect(summary.unchangedCount).toBe(1)
    expect(summary.positiveCount).toBe(0)
    expect(summary.negativeCount).toBe(0)
    expect(summary.best).toBe(nvda)
    expect(summary.worst).toBe(nvda)
  })
})

describe('summarizeWatchlistPerformance - mixed observed returns', () => {
  it('counts a mix of positive, negative, and unchanged correctly', () => {
    const summary = summarizeWatchlistPerformance([
      observed('AAPL', '5.00'),
      observed('MSFT', '-3.21'),
      observed('NVDA', '0.00'),
      observed('SPY', '12.34'),
    ])

    expect(summary.positiveCount).toBe(2)
    expect(summary.negativeCount).toBe(1)
    expect(summary.unchangedCount).toBe(1)
    expect(summary.totalCount).toBe(4)
  })

  it('selects the overall best and worst across positive, negative, and unchanged values', () => {
    const best = observed('SPY', '12.34')
    const worst = observed('MSFT', '-3.21')
    const summary = summarizeWatchlistPerformance([observed('AAPL', '5.00'), worst, observed('NVDA', '0.00'), best])

    expect(summary.best).toBe(best)
    expect(summary.worst).toBe(worst)
  })

  it('handles all-positive returns, with best/worst both still positive', () => {
    const summary = summarizeWatchlistPerformance([
      observed('AAPL', '1.00'),
      observed('MSFT', '9.00'),
      observed('NVDA', '5.00'),
    ])

    expect(summary.positiveCount).toBe(3)
    expect(summary.negativeCount).toBe(0)
    expect(summary.unchangedCount).toBe(0)
    expect(summary.best?.returnPercent).toBe('9.00')
    expect(summary.worst?.returnPercent).toBe('1.00')
  })

  it('handles all-negative returns, with best/worst both still negative', () => {
    const summary = summarizeWatchlistPerformance([
      observed('AAPL', '-1.00'),
      observed('MSFT', '-9.00'),
      observed('NVDA', '-5.00'),
    ])

    expect(summary.negativeCount).toBe(3)
    expect(summary.positiveCount).toBe(0)
    // The "best" negative performer is the one that lost the least.
    expect(summary.best?.returnPercent).toBe('-1.00')
    expect(summary.worst?.returnPercent).toBe('-9.00')
  })

  it('handles all-unchanged returns', () => {
    const summary = summarizeWatchlistPerformance([
      observed('AAPL', '0.00'),
      observed('MSFT', '0.00'),
      observed('NVDA', '0.00'),
    ])

    expect(summary.unchangedCount).toBe(3)
    expect(summary.positiveCount).toBe(0)
    expect(summary.negativeCount).toBe(0)
    expect(summary.best?.returnPercent).toBe('0.00')
    expect(summary.worst?.returnPercent).toBe('0.00')
  })

  it('compares magnitudes numerically, not lexicographically (12.00 is greater than 9.00)', () => {
    // A naive string comparison would rank "12.00" below "9.00" -- this
    // is exactly the bug the bigint-parse comparison in the
    // implementation exists to avoid.
    const twelve = observed('AAPL', '12.00')
    const nine = observed('MSFT', '9.00')
    const summary = summarizeWatchlistPerformance([nine, twelve])

    expect(summary.best).toBe(twelve)
    expect(summary.worst).toBe(nine)
  })

  it('keeps negative, positive, and zero returns all eligible for direction counts and best/worst', () => {
    const summary = summarizeWatchlistPerformance([
      observed('AAPL', '-2.50'),
      observed('MSFT', '0.00'),
      observed('NVDA', '2.50'),
    ])

    expect(summary.negativeCount).toBe(1)
    expect(summary.unchangedCount).toBe(1)
    expect(summary.positiveCount).toBe(1)
    expect(summary.best?.symbol).toBe('NVDA')
    expect(summary.worst?.symbol).toBe('AAPL')
  })
})

describe('summarizeWatchlistPerformance - unavailable and failed', () => {
  it('reports every member as unavailable with no best/worst', () => {
    const summary = summarizeWatchlistPerformance([unavailable('AAPL'), unavailable('MSFT'), failed('NVDA')])

    expect(summary.unavailableCount).toBe(3)
    expect(summary.positiveCount).toBe(0)
    expect(summary.negativeCount).toBe(0)
    expect(summary.unchangedCount).toBe(0)
    expect(summary.best).toBeNull()
    expect(summary.worst).toBeNull()
  })

  it('excludes a failed result from the summary while observed results around it remain eligible', () => {
    const summary = summarizeWatchlistPerformance([
      observed('AAPL', '5.00'),
      failed('MSFT'),
      observed('NVDA', '-2.00'),
    ])

    expect(summary.unavailableCount).toBe(1)
    expect(summary.positiveCount).toBe(1)
    expect(summary.negativeCount).toBe(1)
    expect(summary.best?.symbol).toBe('AAPL')
    expect(summary.worst?.symbol).toBe('NVDA')
  })
})

describe('summarizeWatchlistPerformance - missing values never become a 0% return', () => {
  it('does not count unavailable or failed members as unchanged', () => {
    const summary = summarizeWatchlistPerformance([unavailable('AAPL'), failed('MSFT')])

    expect(summary.unchangedCount).toBe(0)
    expect(summary.unavailableCount).toBe(2)
  })
})

describe('summarizeWatchlistPerformance - tie-breaking by original order', () => {
  it('keeps the earliest member on a positive tie for best', () => {
    const first = observed('AAPL', '5.00')
    const second = observed('MSFT', '5.00')
    const summary = summarizeWatchlistPerformance([first, second])

    expect(summary.best).toBe(first)
  })

  it('keeps the earliest member on a negative tie for worst', () => {
    const first = observed('AAPL', '-5.00')
    const second = observed('MSFT', '-5.00')
    const summary = summarizeWatchlistPerformance([first, second])

    expect(summary.worst).toBe(first)
  })

  it('keeps the earliest member when every value ties (all-unchanged case)', () => {
    const first = observed('AAPL', '0.00')
    const second = observed('MSFT', '0.00')
    const third = observed('NVDA', '0.00')
    const summary = summarizeWatchlistPerformance([first, second, third])

    expect(summary.best).toBe(first)
    expect(summary.worst).toBe(first)
  })

  it('a later, larger value still overtakes an earlier tie for best', () => {
    const first = observed('AAPL', '5.00')
    const second = observed('MSFT', '5.00')
    const third = observed('NVDA', '9.00')
    const summary = summarizeWatchlistPerformance([first, second, third])

    expect(summary.best).toBe(third)
  })
})

describe('summarizeWatchlistPerformance - input handling', () => {
  it('preserves the input order -- the result reflects members in the order given, not re-sorted', () => {
    const members = [observed('ZZZZ', '-1.00'), observed('AAPL', '9.00'), observed('MSFT', '3.00')]
    const snapshotOrder = members.map((m) => m.symbol)

    summarizeWatchlistPerformance(members)

    expect(members.map((m) => m.symbol)).toEqual(snapshotOrder)
  })

  it('never mutates the input array or its members, even when frozen', () => {
    const members = Object.freeze([
      Object.freeze(observed('AAPL', '5.00')),
      Object.freeze(unavailable('MSFT')),
      Object.freeze(failed('NVDA')),
    ])

    expect(() => summarizeWatchlistPerformance(members)).not.toThrow()
  })

  it('always keeps totalCount equal to the sum of every category, across several scenarios', () => {
    const scenarios: WatchlistMemberReturn[][] = [
      [],
      [observed('AAPL', '1.00')],
      [observed('AAPL', '1.00'), observed('MSFT', '-1.00'), observed('NVDA', '0.00')],
      [unavailable('AAPL'), failed('MSFT')],
      [observed('AAPL', '1.00'), unavailable('MSFT'), failed('NVDA'), observed('QQQ', '-2.00')],
    ]

    for (const members of scenarios) {
      const summary = summarizeWatchlistPerformance(members)
      const sum = summary.positiveCount + summary.negativeCount + summary.unchangedCount + summary.unavailableCount
      expect(sum).toBe(summary.totalCount)
      expect(summary.totalCount).toBe(members.length)
    }
  })
})

// --- deriveObservedWindowResult ------------------------------------------

describe('deriveObservedWindowResult - insufficient data', () => {
  it('returns unavailable with reason no-data for zero bars', () => {
    const result = deriveObservedWindowResult('AAPL', [], '2026-01-01', '2026-01-31')

    expect(result).toEqual({ symbol: 'AAPL', status: 'unavailable', reason: 'no-data' })
  })

  it('returns unavailable with reason insufficient-observations for exactly one bar', () => {
    const result = deriveObservedWindowResult('AAPL', [makeBar()], '2026-01-01', '2026-01-31')

    expect(result).toEqual({ symbol: 'AAPL', status: 'unavailable', reason: 'insufficient-observations' })
  })

  it('distinguishes the no-data and insufficient-observations reasons from each other', () => {
    const noData = deriveObservedWindowResult('AAPL', [], '2026-01-01', '2026-01-31')
    const oneBar = deriveObservedWindowResult('AAPL', [makeBar()], '2026-01-01', '2026-01-31')

    expect(noData.status).toBe('unavailable')
    expect(oneBar.status).toBe('unavailable')
    expect((noData as { reason: string }).reason).not.toBe((oneBar as { reason: string }).reason)
  })
})

describe('deriveObservedWindowResult - valid two-or-more-bar returns', () => {
  const bars = [
    makeBar({ session_date: '2026-01-05', close: '100.0000' }),
    makeBar({ session_date: '2026-01-06', close: '101.0000' }),
    makeBar({ session_date: '2026-01-07', close: '110.0000' }),
  ]

  it('reuses computePerformanceMetrics for the return percentage, never recalculating it', () => {
    const result = deriveObservedWindowResult('AAPL', bars, '2026-01-05', '2026-01-07')

    expect(result).toMatchObject({ status: 'observed', returnPercent: '10.00' })
  })

  it('extracts the actual first and last observed dates, not the requested ones', () => {
    const result = deriveObservedWindowResult('AAPL', bars, '2025-12-01', '2026-02-01')

    expect(result).toMatchObject({ status: 'observed', observedStart: '2026-01-05', observedEnd: '2026-01-07' })
  })

  it('extracts the latest close from the returned observations, as a historical price', () => {
    const result = deriveObservedWindowResult('AAPL', bars, '2026-01-05', '2026-01-07')

    expect(result).toMatchObject({ status: 'observed', latestClose: '110.0000' })
  })
})

describe('deriveObservedWindowResult - observation-edge alignment metadata', () => {
  const bars = [
    makeBar({ session_date: '2026-01-05', close: '100.0000' }),
    makeBar({ session_date: '2026-01-09', close: '105.0000' }),
  ]

  it('reports both edges matching when the observed and requested dates are identical', () => {
    const result = deriveObservedWindowResult('AAPL', bars, '2026-01-05', '2026-01-09')

    expect(result).toMatchObject({ startMatchesRequested: true, endMatchesRequested: true })
  })

  it('reports a start-date mismatch when the requested start precedes the first observation', () => {
    // e.g. the requested start fell on a weekend; the first real trading
    // session is the following Monday.
    const result = deriveObservedWindowResult('AAPL', bars, '2026-01-03', '2026-01-09')

    expect(result).toMatchObject({ startMatchesRequested: false, endMatchesRequested: true })
  })

  it('reports an end-date mismatch when the requested end follows the last observation', () => {
    const result = deriveObservedWindowResult('AAPL', bars, '2026-01-05', '2026-01-11')

    expect(result).toMatchObject({ startMatchesRequested: true, endMatchesRequested: false })
  })

  it('reports both edges mismatched when neither observed date matches the requested one', () => {
    const result = deriveObservedWindowResult('AAPL', bars, '2025-12-01', '2026-02-01')

    expect(result).toMatchObject({ startMatchesRequested: false, endMatchesRequested: false })
  })

  it('treats a weekend/holiday-style one-day gap identically to any other mismatch -- no special-casing', () => {
    // A single calendar day's difference (a plausible weekend/holiday
    // edge) must not be treated any differently from a much larger gap
    // -- there is no tolerance or threshold anywhere in this function.
    const oneDayGap = deriveObservedWindowResult('AAPL', bars, '2026-01-04', '2026-01-09')
    const largeGap = deriveObservedWindowResult('AAPL', bars, '2020-01-01', '2026-01-09')

    expect((oneDayGap as { startMatchesRequested: boolean }).startMatchesRequested).toBe(false)
    expect((largeGap as { startMatchesRequested: boolean }).startMatchesRequested).toBe(false)
  })

  it('treats stale historical data (requested end far beyond the last real observation) as an ordinary end mismatch', () => {
    // Models a seeded/stale dataset whose last ingested bar is long
    // before "today" -- still just an observed-window return with a
    // factual end-date mismatch, not a special or excluded case.
    const result = deriveObservedWindowResult('AAPL', bars, '2026-01-05', '2026-12-29')

    expect(result).toMatchObject({ status: 'observed', endMatchesRequested: false, observedEnd: '2026-01-09' })
  })

  it('still returns a real observed return for a long partial observed window relative to a wide requested range', () => {
    // Only 2 real bars exist near the end of a full year's requested
    // range -- still a valid, usable return over the real observed
    // window, not excluded or downgraded.
    const result = deriveObservedWindowResult('AAPL', bars, '2025-01-01', '2026-06-30')

    expect(result.status).toBe('observed')
    expect((result as { startMatchesRequested: boolean }).startMatchesRequested).toBe(false)
    expect((result as { endMatchesRequested: boolean }).endMatchesRequested).toBe(false)
  })

  it('never introduces a field implying verified completeness beyond the two documented boolean flags', () => {
    const result = deriveObservedWindowResult('AAPL', bars, '2026-01-05', '2026-01-09')

    expect(Object.keys(result).sort()).toEqual(
      ['endMatchesRequested', 'latestClose', 'observedEnd', 'observedStart', 'returnPercent', 'startMatchesRequested', 'status', 'symbol'].sort(),
    )
  })
})

describe('deriveObservedWindowResult - invalid numeric input', () => {
  it('returns unavailable with reason invalid-price rather than manufacturing a return when the baseline close is zero', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '0.0000' }),
      makeBar({ session_date: '2026-01-06', close: '10.0000' }),
    ]

    const result = deriveObservedWindowResult('AAPL', bars, '2026-01-05', '2026-01-06')

    expect(result).toEqual({ symbol: 'AAPL', status: 'unavailable', reason: 'invalid-price' })
  })
})

describe('deriveObservedWindowResult - immutability', () => {
  it('never mutates the input bars array or its elements, even when frozen', () => {
    const bars = Object.freeze([
      Object.freeze(makeBar({ session_date: '2026-01-05', close: '100.0000' })),
      Object.freeze(makeBar({ session_date: '2026-01-06', close: '101.0000' })),
    ])

    expect(() => deriveObservedWindowResult('AAPL', bars, '2026-01-05', '2026-01-06')).not.toThrow()
  })
})
