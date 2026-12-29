import { describe, expect, it } from 'vitest'
import { summarizeWatchlistPerformance, type WatchlistMemberReturn } from './watchlistPerformance'

function full(symbol: string, returnPercent: string): WatchlistMemberReturn {
  return { symbol, status: 'full', returnPercent }
}

function partial(symbol: string, returnPercent?: string): WatchlistMemberReturn {
  return returnPercent === undefined
    ? { symbol, status: 'partial' }
    : { symbol, status: 'partial', returnPercent }
}

function unavailable(symbol: string): WatchlistMemberReturn {
  return { symbol, status: 'unavailable' }
}

function failed(symbol: string): WatchlistMemberReturn {
  return { symbol, status: 'failed' }
}

describe('summarizeWatchlistPerformance - empty watchlist', () => {
  it('reports all-zero counts and no best/worst for an empty membership list', () => {
    const summary = summarizeWatchlistPerformance([])

    expect(summary).toEqual({
      totalCount: 0,
      positiveCount: 0,
      negativeCount: 0,
      unchangedCount: 0,
      partialCount: 0,
      unavailableCount: 0,
      best: null,
      worst: null,
    })
  })
})

describe('summarizeWatchlistPerformance - single security', () => {
  it('counts one positive security and makes it both best and worst', () => {
    const aapl = full('AAPL', '5.00')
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
    const summary = summarizeWatchlistPerformance([full('MSFT', '-5.00')])

    expect(summary.negativeCount).toBe(1)
    expect(summary.positiveCount).toBe(0)
    expect(summary.unchangedCount).toBe(0)
  })

  it('counts one exactly unchanged security, still eligible for best/worst', () => {
    const nvda = full('NVDA', '0.00')
    const summary = summarizeWatchlistPerformance([nvda])

    expect(summary.unchangedCount).toBe(1)
    expect(summary.positiveCount).toBe(0)
    expect(summary.negativeCount).toBe(0)
    expect(summary.best).toBe(nvda)
    expect(summary.worst).toBe(nvda)
  })
})

describe('summarizeWatchlistPerformance - mixed full-status returns', () => {
  it('counts a mix of positive, negative, and unchanged correctly', () => {
    const summary = summarizeWatchlistPerformance([
      full('AAPL', '5.00'),
      full('MSFT', '-3.21'),
      full('NVDA', '0.00'),
      full('SPY', '12.34'),
    ])

    expect(summary.positiveCount).toBe(2)
    expect(summary.negativeCount).toBe(1)
    expect(summary.unchangedCount).toBe(1)
    expect(summary.totalCount).toBe(4)
  })

  it('selects the overall best and worst across positive, negative, and unchanged values', () => {
    const best = full('SPY', '12.34')
    const worst = full('MSFT', '-3.21')
    const summary = summarizeWatchlistPerformance([full('AAPL', '5.00'), worst, full('NVDA', '0.00'), best])

    expect(summary.best).toBe(best)
    expect(summary.worst).toBe(worst)
  })

  it('handles all-positive returns, with best/worst both still positive', () => {
    const summary = summarizeWatchlistPerformance([full('AAPL', '1.00'), full('MSFT', '9.00'), full('NVDA', '5.00')])

    expect(summary.positiveCount).toBe(3)
    expect(summary.negativeCount).toBe(0)
    expect(summary.unchangedCount).toBe(0)
    expect(summary.best?.returnPercent).toBe('9.00')
    expect(summary.worst?.returnPercent).toBe('1.00')
  })

  it('handles all-negative returns, with best/worst both still negative', () => {
    const summary = summarizeWatchlistPerformance([
      full('AAPL', '-1.00'),
      full('MSFT', '-9.00'),
      full('NVDA', '-5.00'),
    ])

    expect(summary.negativeCount).toBe(3)
    expect(summary.positiveCount).toBe(0)
    // The "best" negative performer is the one that lost the least.
    expect(summary.best?.returnPercent).toBe('-1.00')
    expect(summary.worst?.returnPercent).toBe('-9.00')
  })

  it('handles all-unchanged returns', () => {
    const summary = summarizeWatchlistPerformance([full('AAPL', '0.00'), full('MSFT', '0.00'), full('NVDA', '0.00')])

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
    const twelve = full('AAPL', '12.00')
    const nine = full('MSFT', '9.00')
    const summary = summarizeWatchlistPerformance([nine, twelve])

    expect(summary.best).toBe(twelve)
    expect(summary.worst).toBe(nine)
  })
})

describe('summarizeWatchlistPerformance - all unavailable', () => {
  it('reports every member as unavailable with no best/worst', () => {
    const summary = summarizeWatchlistPerformance([unavailable('AAPL'), unavailable('MSFT'), failed('NVDA')])

    expect(summary.unavailableCount).toBe(3)
    expect(summary.positiveCount).toBe(0)
    expect(summary.negativeCount).toBe(0)
    expect(summary.unchangedCount).toBe(0)
    expect(summary.partialCount).toBe(0)
    expect(summary.best).toBeNull()
    expect(summary.worst).toBeNull()
  })
})

describe('summarizeWatchlistPerformance - partial coverage', () => {
  it('excludes a partial-coverage member from the direction counts and from best/worst', () => {
    const summary = summarizeWatchlistPerformance([full('AAPL', '5.00'), partial('MSFT', '2.00')])

    expect(summary.partialCount).toBe(1)
    expect(summary.positiveCount).toBe(1)
    expect(summary.best?.symbol).toBe('AAPL')
    expect(summary.worst?.symbol).toBe('AAPL')
  })

  it('counts a partial member with no numeric return at all the same way as one with a number', () => {
    const summary = summarizeWatchlistPerformance([partial('AAPL'), partial('MSFT', '2.00')])

    expect(summary.partialCount).toBe(2)
    expect(summary.unavailableCount).toBe(0)
  })

  it('never folds a partial-coverage return into unavailableCount', () => {
    const summary = summarizeWatchlistPerformance([partial('AAPL', '2.00')])

    expect(summary.partialCount).toBe(1)
    expect(summary.unavailableCount).toBe(0)
  })
})

describe('summarizeWatchlistPerformance - mixed full, partial, unavailable, and failed', () => {
  it('categorizes a realistic mix correctly and keeps totals consistent', () => {
    const members: WatchlistMemberReturn[] = [
      full('AAPL', '5.00'),
      full('MSFT', '-3.00'),
      full('NVDA', '0.00'),
      partial('SPY', '1.50'),
      unavailable('QQQ'),
      failed('IBM'),
    ]

    const summary = summarizeWatchlistPerformance(members)

    expect(summary.totalCount).toBe(6)
    expect(summary.positiveCount).toBe(1)
    expect(summary.negativeCount).toBe(1)
    expect(summary.unchangedCount).toBe(1)
    expect(summary.partialCount).toBe(1)
    expect(summary.unavailableCount).toBe(2)
    expect(summary.best?.symbol).toBe('AAPL')
    expect(summary.worst?.symbol).toBe('MSFT')
  })
})

describe('summarizeWatchlistPerformance - missing values never become a 0% return', () => {
  it('does not count unavailable, failed, or partial members as unchanged', () => {
    const summary = summarizeWatchlistPerformance([unavailable('AAPL'), failed('MSFT'), partial('NVDA', '0.00')])

    expect(summary.unchangedCount).toBe(0)
    expect(summary.unavailableCount).toBe(2)
    expect(summary.partialCount).toBe(1)
  })
})

describe('summarizeWatchlistPerformance - tie-breaking by original order', () => {
  it('keeps the earliest member on a positive tie for best', () => {
    const first = full('AAPL', '5.00')
    const second = full('MSFT', '5.00')
    const summary = summarizeWatchlistPerformance([first, second])

    expect(summary.best).toBe(first)
  })

  it('keeps the earliest member on a negative tie for worst', () => {
    const first = full('AAPL', '-5.00')
    const second = full('MSFT', '-5.00')
    const summary = summarizeWatchlistPerformance([first, second])

    expect(summary.worst).toBe(first)
  })

  it('keeps the earliest member when every value ties (all-unchanged case)', () => {
    const first = full('AAPL', '0.00')
    const second = full('MSFT', '0.00')
    const third = full('NVDA', '0.00')
    const summary = summarizeWatchlistPerformance([first, second, third])

    expect(summary.best).toBe(first)
    expect(summary.worst).toBe(first)
  })

  it('a later, larger value still overtakes an earlier tie for best', () => {
    const first = full('AAPL', '5.00')
    const second = full('MSFT', '5.00')
    const third = full('NVDA', '9.00')
    const summary = summarizeWatchlistPerformance([first, second, third])

    expect(summary.best).toBe(third)
  })
})

describe('summarizeWatchlistPerformance - input handling', () => {
  it('preserves the input order -- the result reflects members in the order given, not re-sorted', () => {
    const members = [full('ZZZZ', '-1.00'), full('AAPL', '9.00'), full('MSFT', '3.00')]
    const snapshotOrder = members.map((m) => m.symbol)

    summarizeWatchlistPerformance(members)

    expect(members.map((m) => m.symbol)).toEqual(snapshotOrder)
  })

  it('never mutates the input array or its members, even when frozen', () => {
    const members = Object.freeze([
      Object.freeze(full('AAPL', '5.00')),
      Object.freeze(partial('MSFT', '1.00')),
      Object.freeze(unavailable('NVDA')),
    ])

    expect(() => summarizeWatchlistPerformance(members)).not.toThrow()
  })

  it('always keeps totalCount equal to the sum of every category, across several scenarios', () => {
    const scenarios: WatchlistMemberReturn[][] = [
      [],
      [full('AAPL', '1.00')],
      [full('AAPL', '1.00'), full('MSFT', '-1.00'), full('NVDA', '0.00')],
      [partial('AAPL', '1.00'), unavailable('MSFT'), failed('NVDA')],
      [full('AAPL', '1.00'), partial('MSFT'), unavailable('NVDA'), failed('SPY'), full('QQQ', '-2.00')],
    ]

    for (const members of scenarios) {
      const summary = summarizeWatchlistPerformance(members)
      const sum =
        summary.positiveCount +
        summary.negativeCount +
        summary.unchangedCount +
        summary.partialCount +
        summary.unavailableCount
      expect(sum).toBe(summary.totalCount)
      expect(summary.totalCount).toBe(members.length)
    }
  })
})
