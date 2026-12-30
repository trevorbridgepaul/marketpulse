import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Security, WatchlistSecurityMembership } from '../api/types'
import type { WatchlistMemberFetchResult } from '../lib/fetchWatchlistPerformance'
import WatchlistPerformanceOverview from './WatchlistPerformanceOverview'

const { fetchWatchlistPerformanceMock } = vi.hoisted(() => ({
  fetchWatchlistPerformanceMock: vi.fn(),
}))

vi.mock('../lib/fetchWatchlistPerformance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/fetchWatchlistPerformance')>()
  return {
    ...actual,
    fetchWatchlistPerformance: fetchWatchlistPerformanceMock,
  }
})

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeSecurity(symbol: string, id: number): Security {
  return { id, symbol, name: `${symbol} Inc.`, exchange: 'NASDAQ', is_active: true }
}

function makeMember(symbol: string, id: number): WatchlistSecurityMembership {
  return { security: makeSecurity(symbol, id), added_at: '2026-01-01T00:00:00Z' }
}

function observedResult(
  symbol: string,
  overrides: Partial<Extract<WatchlistMemberFetchResult, { status: 'observed' }>> = {},
): WatchlistMemberFetchResult {
  return {
    symbol,
    status: 'observed',
    returnPercent: '5.00',
    observedStart: '2026-01-01',
    observedEnd: '2026-01-31',
    latestClose: '110.0000',
    startMatchesRequested: true,
    endMatchesRequested: true,
    ...overrides,
  }
}

function unavailableResult(
  symbol: string,
  reason: Extract<WatchlistMemberFetchResult, { status: 'unavailable' }>['reason'],
): WatchlistMemberFetchResult {
  return { symbol, status: 'unavailable', reason }
}

function failedResult(symbol: string): WatchlistMemberFetchResult {
  return { symbol, status: 'failed' }
}

function lastCallOptions() {
  const calls = fetchWatchlistPerformanceMock.mock.calls
  return calls[calls.length - 1][3] as { signal?: AbortSignal } | undefined
}

beforeEach(() => {
  fetchWatchlistPerformanceMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('WatchlistPerformanceOverview - empty membership', () => {
  it('shows an empty state and never fetches when there are no members', () => {
    render(<WatchlistPerformanceOverview members={[]} />)

    expect(screen.getByText('Select securities to see their historical performance.')).toBeInTheDocument()
    expect(fetchWatchlistPerformanceMock).not.toHaveBeenCalled()
  })
})

describe('WatchlistPerformanceOverview - initial loading', () => {
  it('shows a loading state while the fetch is in flight', () => {
    fetchWatchlistPerformanceMock.mockReturnValue(createDeferred<WatchlistMemberFetchResult[]>().promise)

    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1), makeMember('MSFT', 2)]} />)

    expect(screen.getByText('Loading performance for 2 securities…')).toBeInTheDocument()
  })
})

describe('WatchlistPerformanceOverview - successful results and summary', () => {
  it('renders the summary counts and best/worst performers from a mixed result set', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)

    render(
      <WatchlistPerformanceOverview
        members={[makeMember('AAPL', 1), makeMember('MSFT', 2), makeMember('NVDA', 3)]}
      />,
    )

    await act(async () => {
      deferred.resolve([
        observedResult('AAPL', { returnPercent: '12.00' }),
        observedResult('MSFT', { returnPercent: '-3.00' }),
        observedResult('NVDA', { returnPercent: '0.00' }),
      ])
    })

    expect(screen.getByText('3')).toBeInTheDocument() // Total
    expect(screen.getByText('+12.00%')).toBeInTheDocument()
    expect(screen.getByText('-3.00%')).toBeInTheDocument()
    expect(screen.getByText('0.00%')).toBeInTheDocument()
    expect(screen.getByText('AAPL +12.00%')).toBeInTheDocument() // Best
    expect(screen.getByText('MSFT -3.00%')).toBeInTheDocument() // Worst
  })

  it('shows "—" for best and worst when nothing is eligible', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)

    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await act(async () => {
      deferred.resolve([unavailableResult('AAPL', 'no-data')])
    })

    const dashes = screen.getAllByText('—')
    expect(dashes).toHaveLength(2) // best and worst
  })
})

describe('WatchlistPerformanceOverview - observed dates and latest close', () => {
  it('shows the latest observed close and date, and the observed start/end dates', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)

    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await act(async () => {
      deferred.resolve([
        observedResult('AAPL', { latestClose: '123.4500', observedStart: '2026-01-05', observedEnd: '2026-01-09' }),
      ])
    })

    expect(screen.getByText(/Latest close \$123.4500 on Jan 9, 2026/)).toBeInTheDocument()
    expect(screen.getByText(/Observed Jan 5, 2026 – Jan 9, 2026/)).toBeInTheDocument()
  })
})

describe('WatchlistPerformanceOverview - boundary mismatch caveat', () => {
  it('shows a neutral caveat when the observed window differs from the requested one', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)

    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await act(async () => {
      deferred.resolve([observedResult('AAPL', { startMatchesRequested: false })])
    })

    expect(screen.getByText(/differs from the requested range/)).toBeInTheDocument()
  })

  it('shows no caveat when both observed edges match the requested ones exactly', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)

    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await act(async () => {
      deferred.resolve([observedResult('AAPL', { startMatchesRequested: true, endMatchesRequested: true })])
    })

    expect(screen.queryByText(/differs from the requested range/)).not.toBeInTheDocument()
  })
})

describe('WatchlistPerformanceOverview - unavailable and invalid-price states', () => {
  it('shows a distinct message for zero observations', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)
    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await act(async () => deferred.resolve([unavailableResult('AAPL', 'no-data')]))

    expect(screen.getByText('No historical data in this range.')).toBeInTheDocument()
  })

  it('shows a distinct message for exactly one observation', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)
    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await act(async () => deferred.resolve([unavailableResult('AAPL', 'insufficient-observations')]))

    expect(screen.getByText('Only one observation in this range -- not enough to compute a return.')).toBeInTheDocument()
  })

  it('shows a distinct message for an invalid baseline price', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)
    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await act(async () => deferred.resolve([unavailableResult('AAPL', 'invalid-price')]))

    expect(screen.getByText('Unable to compute a reliable return for this range.')).toBeInTheDocument()
  })
})

describe('WatchlistPerformanceOverview - request failures', () => {
  it('shows a failed message for one security without replacing the whole overview with a page-level error', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)

    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1), makeMember('MSFT', 2)]} />)
    await act(async () => {
      deferred.resolve([failedResult('AAPL'), observedResult('MSFT', { returnPercent: '4.00' })])
    })

    expect(screen.getByText('Unable to load historical data for this security. Please try again.')).toBeInTheDocument()
    expect(screen.getByText('+4.00%')).toBeInTheDocument()
    expect(screen.queryByText('Unable to load performance data. Please try again.')).not.toBeInTheDocument()
  })

  it('still renders the overview (not a page-level error) when every security fails', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)

    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1), makeMember('MSFT', 2)]} />)
    await act(async () => {
      deferred.resolve([failedResult('AAPL'), failedResult('MSFT')])
    })

    expect(screen.getAllByText('Unable to load historical data for this security. Please try again.')).toHaveLength(2)
    expect(screen.queryByText('Unable to load performance data. Please try again.')).not.toBeInTheDocument()
  })

  it('shows a page-level error only when the fetch itself rejects unexpectedly (not an abort)', async () => {
    fetchWatchlistPerformanceMock.mockRejectedValue(new Error('unexpected'))

    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)

    expect(await screen.findByText('Unable to load performance data. Please try again.')).toBeInTheDocument()
  })
})

describe('WatchlistPerformanceOverview - date range interaction', () => {
  it('triggers a new fetch with the preset-computed range when a preset is clicked', async () => {
    fetchWatchlistPerformanceMock.mockResolvedValue([observedResult('AAPL')])
    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await screen.findByText('+5.00%') // wait for the initial render to settle
    const callsBefore = fetchWatchlistPerformanceMock.mock.calls.length

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '1M' }))
    })

    expect(fetchWatchlistPerformanceMock.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('rejects an invalid custom range and never issues a new fetch for it', async () => {
    fetchWatchlistPerformanceMock.mockResolvedValue([observedResult('AAPL')])
    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await screen.findByText('+5.00%')
    const callsBefore = fetchWatchlistPerformanceMock.mock.calls.length

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-01' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-01-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Start date must not be after end date.')
    expect(fetchWatchlistPerformanceMock.mock.calls.length).toBe(callsBefore)
  })

  it('applies a valid custom range and issues a new fetch for it', async () => {
    fetchWatchlistPerformanceMock.mockResolvedValue([observedResult('AAPL')])
    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await screen.findByText('+5.00%')
    const callsBefore = fetchWatchlistPerformanceMock.mock.calls.length

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-01-01' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-01-31' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    })

    expect(fetchWatchlistPerformanceMock.mock.calls.length).toBeGreaterThan(callsBefore)
    const [, start, end] = fetchWatchlistPerformanceMock.mock.calls[fetchWatchlistPerformanceMock.mock.calls.length - 1]
    expect(start).toBe('2026-01-01')
    expect(end).toBe('2026-01-31')
  })
})

describe('WatchlistPerformanceOverview - stable membership signature', () => {
  it('does not refetch when members is replaced by a new array reference with the same symbols', async () => {
    fetchWatchlistPerformanceMock.mockResolvedValue([
      observedResult('AAPL', { returnPercent: '1.00' }),
      observedResult('MSFT', { returnPercent: '2.00' }),
    ])
    const members = [makeMember('AAPL', 1), makeMember('MSFT', 2)]
    const { rerender } = render(<WatchlistPerformanceOverview members={members} />)
    await screen.findByText('+1.00%')
    const callsBefore = fetchWatchlistPerformanceMock.mock.calls.length

    // A brand-new array, and brand-new member/security objects, but the
    // exact same symbols -- exactly what refreshWatchlists() produces
    // for an unrelated mutation elsewhere on the page.
    const sameContentNewReferences = [makeMember('AAPL', 1), makeMember('MSFT', 2)]
    rerender(<WatchlistPerformanceOverview members={sameContentNewReferences} />)

    expect(fetchWatchlistPerformanceMock.mock.calls.length).toBe(callsBefore)
  })

  it('refetches when a security is added to the membership', async () => {
    fetchWatchlistPerformanceMock.mockResolvedValue([observedResult('AAPL')])
    const { rerender } = render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await screen.findByText('+5.00%')
    const callsBefore = fetchWatchlistPerformanceMock.mock.calls.length

    fetchWatchlistPerformanceMock.mockResolvedValue([observedResult('AAPL'), observedResult('MSFT')])
    await act(async () => {
      rerender(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1), makeMember('MSFT', 2)]} />)
    })

    expect(fetchWatchlistPerformanceMock.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('refetches when a security is removed from the membership', async () => {
    fetchWatchlistPerformanceMock.mockResolvedValue([observedResult('AAPL'), observedResult('MSFT')])
    const { rerender } = render(
      <WatchlistPerformanceOverview members={[makeMember('AAPL', 1), makeMember('MSFT', 2)]} />,
    )
    await screen.findAllByText('+5.00%')
    const callsBefore = fetchWatchlistPerformanceMock.mock.calls.length

    fetchWatchlistPerformanceMock.mockResolvedValue([observedResult('AAPL')])
    await act(async () => {
      rerender(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    })

    expect(fetchWatchlistPerformanceMock.mock.calls.length).toBeGreaterThan(callsBefore)
  })
})

describe('WatchlistPerformanceOverview - membership ordering', () => {
  it('renders rows in the original membership order and passes symbols to fetch in that same order', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)

    render(
      <WatchlistPerformanceOverview
        members={[makeMember('ZZZZ', 1), makeMember('AAPL', 2), makeMember('MSFT', 3)]}
      />,
    )

    const [symbolsArg] = fetchWatchlistPerformanceMock.mock.calls[0]
    expect(symbolsArg).toEqual(['ZZZZ', 'AAPL', 'MSFT'])

    await act(async () => {
      deferred.resolve([observedResult('ZZZZ', { returnPercent: '1.00' }), observedResult('AAPL', { returnPercent: '2.00' }), observedResult('MSFT', { returnPercent: '3.00' })])
    })

    const symbolCells = screen.getAllByText(/^(ZZZZ|AAPL|MSFT)$/)
    expect(symbolCells.map((el) => el.textContent)).toEqual(['ZZZZ', 'AAPL', 'MSFT'])
  })
})

describe('WatchlistPerformanceOverview - rapid date changes and stale responses', () => {
  it('shows only the latest preset selection\'s results when an earlier one resolves after it', async () => {
    const first = createDeferred<WatchlistMemberFetchResult[]>()
    const second = createDeferred<WatchlistMemberFetchResult[]>()
    let callCount = 0
    fetchWatchlistPerformanceMock.mockImplementation(() => {
      callCount += 1
      if (callCount === 1) return Promise.resolve([observedResult('AAPL', { returnPercent: '1.00' })])
      return callCount === 2 ? first.promise : second.promise
    })

    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await screen.findByText('+1.00%')

    fireEvent.click(screen.getByRole('button', { name: '1M' }))
    fireEvent.click(screen.getByRole('button', { name: '3M' }))

    await act(async () => {
      first.resolve([observedResult('AAPL', { returnPercent: '111.00' })])
    })
    expect(screen.queryByText('+111.00%')).not.toBeInTheDocument()

    await act(async () => {
      second.resolve([observedResult('AAPL', { returnPercent: '222.00' })])
    })
    expect(await screen.findByText('+222.00%')).toBeInTheDocument()
  })
})

describe('WatchlistPerformanceOverview - cleanup and cancellation', () => {
  it('aborts the in-flight request on unmount', () => {
    fetchWatchlistPerformanceMock.mockReturnValue(createDeferred<WatchlistMemberFetchResult[]>().promise)
    const { unmount } = render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)

    const options = lastCallOptions()
    expect(options?.signal?.aborted).toBe(false)

    unmount()

    expect(options?.signal?.aborted).toBe(true)
  })
})

describe('WatchlistPerformanceOverview - StrictMode', () => {
  it('renders correctly under StrictMode double-invoked effects, with no crash', async () => {
    fetchWatchlistPerformanceMock.mockResolvedValue([observedResult('AAPL', { returnPercent: '7.00' })])

    render(
      <StrictMode>
        <WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />
      </StrictMode>,
    )

    expect(await screen.findByText('+7.00%')).toBeInTheDocument()
  })
})

describe('WatchlistPerformanceOverview - keyboard-accessible controls', () => {
  it('exposes the existing date-range preset buttons, enabled once members are present', async () => {
    fetchWatchlistPerformanceMock.mockResolvedValue([observedResult('AAPL')])
    render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await screen.findByText('+5.00%')

    for (const name of ['1M', '3M', '6M', '1Y']) {
      expect(screen.getByRole('button', { name })).toBeEnabled()
    }
  })
})

describe('WatchlistPerformanceOverview - no false completeness or live-price claims', () => {
  it('includes the price-based-only disclaimer and never affirmatively claims verified completeness, a live quote, or portfolio performance', async () => {
    const deferred = createDeferred<WatchlistMemberFetchResult[]>()
    fetchWatchlistPerformanceMock.mockReturnValue(deferred.promise)

    const { container } = render(<WatchlistPerformanceOverview members={[makeMember('AAPL', 1)]} />)
    await act(async () => {
      deferred.resolve([observedResult('AAPL', { startMatchesRequested: true, endMatchesRequested: true })])
    })

    const text = container.textContent ?? ''
    // The disclaimer legitimately contains words like "real-time" and
    // "dividends" to explicitly rule them out -- this checks for the
    // absence of an affirmative claim, never the absence of those words
    // on their own, which would wrongly flag the correct disclaimer
    // itself.
    expect(text).toContain(
      'Price-based historical returns only -- no holdings, position weighting, dividends, or real-time prices are reflected here.',
    )
    expect(text).not.toMatch(/verified (complete|full)|complete trading-session coverage|guaranteed complete/i)
    expect(text).not.toMatch(/\blive (price|quote)\b/i)
    expect(text).not.toMatch(/\bportfolio (return|performance)\b/i)
  })
})
