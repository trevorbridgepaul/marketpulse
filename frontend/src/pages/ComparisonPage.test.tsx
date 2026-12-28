import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Security } from '../api/types'
import ComparisonPage from './ComparisonPage'

const { getSecuritiesMock, getDailyBarsMock } = vi.hoisted(() => ({
  getSecuritiesMock: vi.fn(),
  getDailyBarsMock: vi.fn(),
}))

vi.mock('../api/marketDataApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/marketDataApi')>()
  return {
    ...actual,
    getSecurities: getSecuritiesMock,
    getDailyBars: getDailyBarsMock,
  }
})

// jsdom has no real <canvas> 2D context or ResizeObserver, so the real
// library can't initialize here regardless. These tests aren't exercising
// the chart's internals (see ComparisonChart.test.tsx) -- they just need
// it to mount without crashing when a valid comparison exists.
vi.mock('lightweight-charts', () => ({
  createChart: vi.fn(() => ({
    addSeries: vi.fn(() => ({ setData: vi.fn(), applyOptions: vi.fn() })),
    removeSeries: vi.fn(),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    setCrosshairPosition: vi.fn(),
    clearCrosshairPosition: vi.fn(),
    timeScale: vi.fn(() => ({ fitContent: vi.fn() })),
    remove: vi.fn(),
  })),
  LineSeries: { seriesType: 'Line' },
}))

const { ApiError } = await import('../api/marketDataApi')

const AAPL: Security = { id: 1, symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', is_active: true }
const MSFT: Security = { id: 2, symbol: 'MSFT', name: 'Microsoft Corp.', exchange: 'NASDAQ', is_active: true }
const NVDA: Security = { id: 3, symbol: 'NVDA', name: 'NVIDIA Corp.', exchange: 'NASDAQ', is_active: true }
const SPY: Security = { id: 4, symbol: 'SPY', name: 'SPDR S&P 500 ETF', exchange: 'NYSEARCA', is_active: true }
const QQQ: Security = { id: 5, symbol: 'QQQ', name: 'Invesco QQQ Trust', exchange: 'NASDAQ', is_active: true }
const DELISTED: Security = { id: 6, symbol: 'ZZZZ', name: 'Defunct Co.', exchange: 'NASDAQ', is_active: false }

const ALL_FIVE = [AAPL, MSFT, NVDA, SPY, QQQ]

interface BarInput {
  session_date: string
  close: string
}

function makeBarsResponse(symbol: string, bars: BarInput[]) {
  return {
    symbol,
    security_id: 1,
    start: '2026-01-01',
    end: '2026-01-31',
    bars: bars.map((bar) => ({
      session_date: bar.session_date,
      open: bar.close,
      high: bar.close,
      low: bar.close,
      close: bar.close,
      volume: 1_000_000,
      data_provider: 'alpaca',
      feed: 'iex',
    })),
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function checkbox(security: Security) {
  const suffix = security.is_active ? '' : ' (inactive)'
  return screen.getByLabelText(`${security.symbol} — ${security.name}${suffix}`) as HTMLInputElement
}

beforeEach(() => {
  getSecuritiesMock.mockReset()
  getDailyBarsMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ComparisonPage - securities and default selection', () => {
  it('loads registered securities and renders a checkbox for each', async () => {
    getSecuritiesMock.mockResolvedValue(ALL_FIVE)
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }])),
    )

    render(<ComparisonPage />)

    expect(await screen.findByLabelText('AAPL — Apple Inc.')).toBeInTheDocument()
    expect(screen.getByLabelText('SPY — SPDR S&P 500 ETF')).toBeInTheDocument()
  })

  it('defaults to AAPL, MSFT, and NVDA when all three are available', async () => {
    getSecuritiesMock.mockResolvedValue(ALL_FIVE)
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }])),
    )

    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')

    expect(checkbox(AAPL)).toBeChecked()
    expect(checkbox(MSFT)).toBeChecked()
    expect(checkbox(NVDA)).toBeChecked()
    expect(checkbox(SPY)).not.toBeChecked()
    expect(checkbox(QQQ)).not.toBeChecked()

    await waitFor(() => {
      expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything())
      expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything())
      expect(getDailyBarsMock).toHaveBeenCalledWith('NVDA', expect.any(String), expect.any(String), expect.anything())
    })
  })

  it('falls back to whatever is available when AAPL, MSFT, and NVDA are not registered', async () => {
    getSecuritiesMock.mockResolvedValue([SPY, QQQ])
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }])),
    )

    render(<ComparisonPage />)
    await screen.findByLabelText('SPY — SPDR S&P 500 ETF')

    expect(checkbox(SPY)).toBeChecked()
    expect(checkbox(QQQ)).toBeChecked()
    await waitFor(() => {
      expect(getDailyBarsMock).toHaveBeenCalledWith('SPY', expect.any(String), expect.any(String), expect.anything())
      expect(getDailyBarsMock).toHaveBeenCalledWith('QQQ', expect.any(String), expect.any(String), expect.anything())
    })
  })

  it('never auto-selects an inactive (delisted) security as a default', async () => {
    getSecuritiesMock.mockResolvedValue([DELISTED, SPY, QQQ])
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }])),
    )

    render(<ComparisonPage />)
    await screen.findByLabelText('SPY — SPDR S&P 500 ETF')

    expect(checkbox(DELISTED)).not.toBeChecked()
  })
})

describe('ComparisonPage - controlled selection', () => {
  beforeEach(() => {
    getSecuritiesMock.mockResolvedValue(ALL_FIVE)
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }])),
    )
  })

  it('fetches bars for a newly added security', async () => {
    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('NVDA', expect.any(String), expect.any(String), expect.anything()))

    getDailyBarsMock.mockClear()
    fireEvent.click(checkbox(SPY))

    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('SPY', expect.any(String), expect.any(String), expect.anything()))
  })

  it('does not fetch anything while fewer than two securities remain selected', async () => {
    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalled())

    // Deselecting down to exactly one passes through a valid two-symbol
    // state along the way (MSFT+NVDA), which correctly fires its own
    // fetch -- that batch is simply superseded a moment later. The
    // invariant worth asserting is what happens *once below two*, not
    // that a fetch never happens at any point during the click sequence.
    fireEvent.click(checkbox(AAPL))
    fireEvent.click(checkbox(MSFT))

    getDailyBarsMock.mockClear()
    fireEvent.click(checkbox(NVDA))

    // Shown in two places: the selector's own inline hint, and the
    // content pane's explanation for why there's no chart.
    expect(screen.getAllByText('Select at least 2 securities to compare.')).toHaveLength(2)
    expect(getDailyBarsMock).not.toHaveBeenCalled()
  })

  it.each([2, 3, 4, 5])('settles on a comparison covering exactly %i selected securities', async (count) => {
    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalled())

    // Start from a clean slate of zero selections, then select exactly
    // `count`. Each individual click changes the selection and so
    // re-fetches the *entire* currently-selected set (by design -- see
    // the stale-request protection tests) -- the invariant worth
    // asserting here isn't a specific historical call count, but that
    // the comparison which finally renders covers exactly these symbols.
    fireEvent.click(checkbox(AAPL))
    fireEvent.click(checkbox(MSFT))
    fireEvent.click(checkbox(NVDA))

    const toSelect = ALL_FIVE.slice(0, count)
    for (const security of toSelect) {
      fireEvent.click(checkbox(security))
    }

    await screen.findByText('Baseline: Jan 5, 2026')
    for (const security of toSelect) {
      expect(screen.getByText(security.symbol)).toBeInTheDocument()
    }
    for (const security of ALL_FIVE) {
      if (!toSelect.includes(security)) {
        expect(screen.queryByText(security.symbol)).not.toBeInTheDocument()
      }
    }
  })

  it('issues requests for every selected symbol concurrently, not sequentially', async () => {
    const deferredBySymbol = new Map(ALL_FIVE.map((s) => [s.symbol, createDeferred<ReturnType<typeof makeBarsResponse>>()]))
    getDailyBarsMock.mockImplementation((symbol: string) => deferredBySymbol.get(symbol)!.promise)

    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')

    // All three default symbols' requests must already be in flight
    // together, before any of them has resolved.
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))
  })
})

describe('ComparisonPage - comparison outcomes', () => {
  beforeEach(() => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT, NVDA])
  })

  it('renders the chart with a baseline date on an all-success comparison', async () => {
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(
        makeBarsResponse(symbol, [
          { session_date: '2026-01-05', close: '100.0000' },
          { session_date: '2026-01-06', close: '110.0000' },
        ]),
      ),
    )

    render(<ComparisonPage />)

    expect(await screen.findByText('Baseline: Jan 5, 2026')).toBeInTheDocument()
  })

  it('keeps the valid chart visible alongside an explicit failure notice -- never a fatal, comparison-replacing error (AAPL+MSFT succeed, NVDA fails)', async () => {
    getDailyBarsMock.mockImplementation((symbol: string) => {
      if (symbol === 'NVDA') {
        return Promise.reject(new ApiError('boom', 500, 'http'))
      }
      return Promise.resolve(
        makeBarsResponse(symbol, [
          { session_date: '2026-01-05', close: '100.0000' },
          { session_date: '2026-01-06', close: '110.0000' },
        ]),
      )
    })

    render(<ComparisonPage />)

    // The failure notice and the valid comparison must coexist, not one
    // replacing the other.
    expect(
      await screen.findByText('Unable to load historical prices. Please try again. Affected: NVDA.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Baseline: Jan 5, 2026')).toBeInTheDocument()
    expect(
      screen.getByRole('figure', { name: 'Cumulative percentage return comparison chart' }),
    ).toBeInTheDocument()
    // The chart itself only has series for the two symbols that
    // actually succeeded.
    expect(screen.getByText('AAPL')).toBeInTheDocument()
    expect(screen.getByText('MSFT')).toBeInTheDocument()
    expect(screen.queryByText('NVDA')).not.toBeInTheDocument()
    // No generic/fatal error state (e.g. the securities-load error
    // wording) ever appears here -- the failure is scoped to the one
    // symbol, not treated as a page-level failure.
    expect(screen.queryByText('Unable to load registered securities.')).not.toBeInTheDocument()
  })

  it('reports every symbol as failed, with insufficient-data guidance, when all requests fail', async () => {
    getDailyBarsMock.mockRejectedValue(new ApiError('boom', 500, 'http'))

    render(<ComparisonPage />)

    expect(
      await screen.findByText('Unable to load historical prices. Please try again. Affected: AAPL, MSFT, NVDA.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Not enough of the selected securities have usable historical data in this range to compare.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Baseline:/)).not.toBeInTheDocument()
  })

  it('shows insufficient-data guidance when only one of several selected symbols has usable data', async () => {
    getDailyBarsMock.mockImplementation((symbol: string) => {
      if (symbol === 'AAPL') {
        return Promise.resolve(
          makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }]),
        )
      }
      return Promise.reject(new ApiError('boom', 500, 'http'))
    })

    render(<ComparisonPage />)

    expect(
      await screen.findByText(
        'Not enough of the selected securities have usable historical data in this range to compare.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Unable to load historical prices. Please try again. Affected: MSFT, NVDA.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Baseline:/)).not.toBeInTheDocument()
  })

  it('shows an exclusion note for a symbol with an empty (but successful) history', async () => {
    getDailyBarsMock.mockImplementation((symbol: string) => {
      if (symbol === 'NVDA') {
        return Promise.resolve(makeBarsResponse(symbol, []))
      }
      return Promise.resolve(
        makeBarsResponse(symbol, [
          { session_date: '2026-01-05', close: '100.0000' },
          { session_date: '2026-01-06', close: '110.0000' },
        ]),
      )
    })

    render(<ComparisonPage />)

    expect(await screen.findByText('Excluded: NVDA (no data in range)')).toBeInTheDocument()
    expect(screen.getByText('Baseline: Jan 5, 2026')).toBeInTheDocument()
  })

  it('shows insufficient-data guidance when too few symbols have usable data', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    getDailyBarsMock.mockImplementation((symbol: string) => {
      if (symbol === 'AAPL') {
        return Promise.resolve(
          makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }]),
        )
      }
      return Promise.reject(new ApiError('boom', 500, 'http'))
    })

    render(<ComparisonPage />)

    expect(
      await screen.findByText(
        'Not enough of the selected securities have usable historical data in this range to compare.',
      ),
    ).toBeInTheDocument()
  })

  it('shows insufficient-overlap guidance when selected securities share no common session', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(
        makeBarsResponse(symbol, [
          { session_date: symbol === 'AAPL' ? '2026-01-05' : '2026-02-05', close: '100.0000' },
        ]),
      ),
    )

    render(<ComparisonPage />)

    expect(
      await screen.findByText('The selected securities have no common trading session in this date range.'),
    ).toBeInTheDocument()
  })

  it('surfaces a zero-baseline-price exclusion while still comparing the remaining symbols', async () => {
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(
        makeBarsResponse(symbol, [
          { session_date: '2026-01-05', close: symbol === 'NVDA' ? '0.0000' : '100.0000' },
          { session_date: '2026-01-06', close: symbol === 'NVDA' ? '5.0000' : '110.0000' },
        ]),
      ),
    )

    render(<ComparisonPage />)

    expect(await screen.findByText('Excluded: NVDA (invalid baseline price)')).toBeInTheDocument()
    expect(screen.getByText('Baseline: Jan 5, 2026')).toBeInTheDocument()
  })
})

describe('ComparisonPage - date range', () => {
  beforeEach(() => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT, NVDA])
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(
        makeBarsResponse(symbol, [
          { session_date: '2026-01-05', close: '100.0000' },
          { session_date: '2026-01-06', close: '110.0000' },
        ]),
      ),
    )
  })

  it('does not re-fetch while editing draft dates', async () => {
    render(<ComparisonPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-01' } })

    expect(getDailyBarsMock).toHaveBeenCalledTimes(3)
  })

  it('re-fetches with the new range only after Apply', async () => {
    render(<ComparisonPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-01' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-02-15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('NVDA', '2026-02-01', '2026-02-15', expect.anything()),
    )
  })

  it('uses the actual returned sessions correctly when the applied range starts on a weekend', async () => {
    // None of the securities have a bar on Sat 2026-01-03 or Sun
    // 2026-01-04 -- every one of them simply starts on the following
    // Monday, exactly as the real API would behave.
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(
        makeBarsResponse(symbol, [
          { session_date: '2026-01-05', close: '100.0000' },
          { session_date: '2026-01-06', close: '110.0000' },
        ]),
      ),
    )

    render(<ComparisonPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-01-03' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(await screen.findByText('Baseline: Jan 5, 2026')).toBeInTheDocument()
  })
})

describe('ComparisonPage - stale-request protection', () => {
  beforeEach(() => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT, NVDA])
  })

  it('discards an earlier selection\'s results that resolve after a newer selection has already succeeded', async () => {
    const deferredAapl = createDeferred<ReturnType<typeof makeBarsResponse>>()
    const freshSymbolBars = (symbol: string) =>
      Promise.resolve(makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '200.0000' }]))

    getDailyBarsMock.mockImplementation((symbol: string) => (symbol === 'AAPL' ? deferredAapl.promise : freshSymbolBars(symbol)))

    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()))

    // Deselect NVDA before AAPL's (slow) request ever resolves -- this is
    // now a different selection (AAPL+MSFT), still awaiting AAPL.
    getDailyBarsMock.mockImplementation(() =>
      Promise.resolve(makeBarsResponse('AAPL', [{ session_date: '2026-01-05', close: '999.0000' }])),
    )
    fireEvent.click(checkbox(NVDA))

    await waitFor(() => expect(screen.getByText('Baseline: Jan 5, 2026')).toBeInTheDocument())

    // The original (now superseded) AAPL request finally resolves.
    deferredAapl.resolve(makeBarsResponse('AAPL', [{ session_date: '2026-01-05', close: '1.0000' }]))
    await new Promise((resolve) => setTimeout(resolve, 0))

    // Still showing the current (AAPL+MSFT) comparison, not corrupted by
    // the stale AAPL response from the original three-symbol batch.
    expect(screen.getByText('Baseline: Jan 5, 2026')).toBeInTheDocument()
  })

  it('aborts the in-flight batch when the selection changes before it resolves', async () => {
    const abortSpy = vi.spyOn(AbortController.prototype, 'abort')
    getDailyBarsMock.mockImplementation(() => new Promise(() => {})) // never resolves

    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))

    fireEvent.click(checkbox(NVDA))

    await waitFor(() => expect(abortSpy).toHaveBeenCalled())
  })

  it('aborts the in-flight batch when the applied date range changes before it resolves', async () => {
    const abortSpy = vi.spyOn(AbortController.prototype, 'abort')
    getDailyBarsMock.mockImplementation(() => new Promise(() => {}))

    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))
    abortSpy.mockClear()

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    await waitFor(() => expect(abortSpy).toHaveBeenCalled())
  })

  it('shows loading, not a stale chart, immediately after a rapid selection change', async () => {
    getSecuritiesMock.mockResolvedValue(ALL_FIVE)
    // The resolved value itself is irrelevant -- each `.then` below maps
    // it straight into a fresh bars response regardless.
    const deferredFirst = createDeferred<void>()
    const deferredSecond = createDeferred<void>()
    let callCount = 0
    getDailyBarsMock.mockImplementation((symbol: string) => {
      callCount += 1
      return callCount <= 3 ? deferredFirst.promise.then(() => makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }])) : deferredSecond.promise.then(() => makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '200.0000' }]))
    })

    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')
    deferredFirst.resolve(undefined)
    await screen.findByText('Baseline: Jan 5, 2026')

    fireEvent.click(checkbox(SPY))

    // Immediately after a rapid change, the old comparison must not
    // linger while the new batch (SPY added) is still in flight.
    expect(screen.getByText(/Loading historical prices for/)).toBeInTheDocument()

    deferredSecond.resolve(undefined)
    await waitFor(() => expect(screen.queryByText(/Loading historical prices for/)).not.toBeInTheDocument())
  })
})

describe('ComparisonPage - date range presets', () => {
  beforeEach(() => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT, NVDA])
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }])),
    )
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 5, 15)) // June 15, 2026 local
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders the four preset buttons', async () => {
    render(<ComparisonPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))

    expect(screen.getByRole('button', { name: '1M' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '3M' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '6M' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '1Y' })).toBeInTheDocument()
  })

  it('clicking 1M immediately fetches every selected symbol with the correct range, with no Apply click', async () => {
    render(<ComparisonPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))

    fireEvent.click(screen.getByRole('button', { name: '1M' }))

    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(6))
    for (const symbol of ['AAPL', 'MSFT', 'NVDA']) {
      expect(getDailyBarsMock).toHaveBeenCalledWith(symbol, '2026-05-15', '2026-06-15', expect.anything())
    }
  })

  it('preserves the existing comparison selection across a preset click', async () => {
    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))

    fireEvent.click(screen.getByRole('button', { name: '3M' }))
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(6))

    expect(checkbox(AAPL)).toBeChecked()
    expect(checkbox(MSFT)).toBeChecked()
    expect(checkbox(NVDA)).toBeChecked()
  })

  it('discards a stale batch when a second preset is clicked before the first resolves', async () => {
    let callCount = 0
    const deferred1M = createDeferred<ReturnType<typeof makeBarsResponse>>()
    const deferred6M = createDeferred<ReturnType<typeof makeBarsResponse>>()
    getDailyBarsMock.mockImplementation((symbol: string) => {
      callCount += 1
      if (callCount <= 3) {
        return Promise.resolve(makeBarsResponse(symbol, [{ session_date: '2026-01-05', close: '100.0000' }]))
      }
      return callCount <= 6 ? deferred1M.promise : deferred6M.promise
    })

    render(<ComparisonPage />)
    await screen.findByText('Baseline: Jan 5, 2026')

    fireEvent.click(screen.getByRole('button', { name: '1M' }))
    fireEvent.click(screen.getByRole('button', { name: '6M' }))

    deferred1M.resolve(makeBarsResponse('AAPL', [{ session_date: '2026-01-05', close: '111.0000' }]))
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The 1M batch was superseded by the 6M click before it resolved -- it
    // must never be shown, even though it resolves right here.
    expect(screen.getByText(/Loading historical prices for/)).toBeInTheDocument()

    deferred6M.resolve(makeBarsResponse('AAPL', [{ session_date: '2026-01-05', close: '100.0000' }]))
    await waitFor(() => expect(screen.getByText('Baseline: Jan 5, 2026')).toBeInTheDocument())
  })

  it('does not fetch while manually editing dates after a preset click, until Apply', async () => {
    render(<ComparisonPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(3))

    fireEvent.click(screen.getByRole('button', { name: '1M' }))
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(6))

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-01-01' } })
    expect(getDailyBarsMock).toHaveBeenCalledTimes(6)

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(9))
  })

  it('applies a preset correctly after a Watchlists handoff seeds the selection, preserving those symbols', async () => {
    getSecuritiesMock.mockResolvedValue(ALL_FIVE)
    render(<ComparisonPage initialSymbols={['SPY', 'QQQ']} />)
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('SPY', expect.any(String), expect.any(String), expect.anything()),
    )

    fireEvent.click(screen.getByRole('button', { name: '1M' }))

    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('QQQ', '2026-05-15', '2026-06-15', expect.anything()),
    )
    expect(checkbox(SPY)).toBeChecked()
    expect(checkbox(QQQ)).toBeChecked()
  })
})

describe('ComparisonPage - loading/error/empty UI states', () => {
  it('shows a loading indicator while securities are in flight', () => {
    getSecuritiesMock.mockReturnValue(new Promise(() => {}))

    render(<ComparisonPage />)

    expect(screen.getByText('Loading registered securities…')).toBeInTheDocument()
  })

  it('shows a friendly message, not the raw ApiError text, when securities fail to load', async () => {
    getSecuritiesMock.mockRejectedValue(new ApiError('ECONNREFUSED 127.0.0.1:8000', 0, 'network'))

    render(<ComparisonPage />)

    expect(await screen.findByText('Unable to load registered securities.')).toBeInTheDocument()
    expect(screen.queryByText(/ECONNREFUSED/)).not.toBeInTheDocument()
  })

  it('shows an empty-state message for an empty security list, with no bars fetch', async () => {
    getSecuritiesMock.mockResolvedValue([])

    render(<ComparisonPage />)

    expect(await screen.findByText('No securities are registered yet.')).toBeInTheDocument()
    expect(getDailyBarsMock).not.toHaveBeenCalled()
  })

  it('shows a loading indicator naming the selected symbols while bars are in flight', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT, NVDA])
    getDailyBarsMock.mockReturnValue(new Promise(() => {}))

    render(<ComparisonPage />)

    expect(await screen.findByText('Loading historical prices for AAPL, MSFT, NVDA…')).toBeInTheDocument()
  })
})

describe('ComparisonPage - initial selection', () => {
  beforeEach(() => {
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(
        makeBarsResponse(symbol, [
          { session_date: '2026-01-05', close: '100.0000' },
          { session_date: '2026-01-06', close: '110.0000' },
        ]),
      ),
    )
  })

  it('falls back to the existing default-pick when no initialSymbols is given', async () => {
    getSecuritiesMock.mockResolvedValue(ALL_FIVE)

    render(<ComparisonPage />)
    await screen.findByLabelText('AAPL — Apple Inc.')

    expect(checkbox(AAPL)).toBeChecked()
    expect(checkbox(MSFT)).toBeChecked()
    expect(checkbox(NVDA)).toBeChecked()
  })

  it('seeds the selection from initialSymbols instead of the default-pick', async () => {
    getSecuritiesMock.mockResolvedValue(ALL_FIVE)

    render(<ComparisonPage initialSymbols={['SPY', 'QQQ']} />)
    await screen.findByLabelText('AAPL — Apple Inc.')

    expect(checkbox(SPY)).toBeChecked()
    expect(checkbox(QQQ)).toBeChecked()
    expect(checkbox(AAPL)).not.toBeChecked()
    expect(checkbox(MSFT)).not.toBeChecked()
    expect(checkbox(NVDA)).not.toBeChecked()

    await waitFor(() => {
      expect(getDailyBarsMock).toHaveBeenCalledWith('SPY', expect.any(String), expect.any(String), expect.anything())
      expect(getDailyBarsMock).toHaveBeenCalledWith('QQQ', expect.any(String), expect.any(String), expect.anything())
    })
    expect(await screen.findByText('Baseline: Jan 5, 2026')).toBeInTheDocument()
  })

  it('treats an empty initialSymbols array the same as no handoff at all', async () => {
    getSecuritiesMock.mockResolvedValue(ALL_FIVE)

    render(<ComparisonPage initialSymbols={[]} />)
    await screen.findByLabelText('AAPL — Apple Inc.')

    expect(checkbox(AAPL)).toBeChecked()
    expect(checkbox(MSFT)).toBeChecked()
    expect(checkbox(NVDA)).toBeChecked()
  })

  it('does not let the default-pick effect override a seeded initialSymbols once securities resolve asynchronously', async () => {
    const deferredSecurities = createDeferred<Security[]>()
    getSecuritiesMock.mockReturnValue(deferredSecurities.promise)

    render(<ComparisonPage initialSymbols={['SPY', 'QQQ']} />)

    deferredSecurities.resolve(ALL_FIVE)
    await screen.findByLabelText('AAPL — Apple Inc.')

    // The default-pick logic (AAPL/MSFT/NVDA) must not have overridden
    // the seeded SPY/QQQ selection once the registry actually resolved.
    expect(checkbox(SPY)).toBeChecked()
    expect(checkbox(QQQ)).toBeChecked()
    expect(checkbox(AAPL)).not.toBeChecked()
  })

  it('remains fully user-editable after being seeded from initialSymbols', async () => {
    getSecuritiesMock.mockResolvedValue(ALL_FIVE)

    render(<ComparisonPage initialSymbols={['SPY', 'QQQ']} />)
    await screen.findByLabelText('AAPL — Apple Inc.')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('SPY', expect.any(String), expect.any(String), expect.anything()))

    fireEvent.click(checkbox(NVDA))

    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('NVDA', expect.any(String), expect.any(String), expect.anything()),
    )
    expect(checkbox(NVDA)).toBeChecked()
  })
})
