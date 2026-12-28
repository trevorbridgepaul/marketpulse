import { StrictMode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Security } from '../api/types'
import DashboardPage from './DashboardPage'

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
// library can't initialize here regardless. This suite isn't testing the
// chart's internals (see HistoricalPriceChart.test.tsx) -- it just needs
// HistoricalPriceChart to mount without crashing when a success state with
// bars is reached.
vi.mock('lightweight-charts', () => ({
  createChart: vi.fn(() => ({
    addSeries: vi.fn(() => ({
      setData: vi.fn(),
      applyOptions: vi.fn(),
    })),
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
const DELISTED: Security = { id: 3, symbol: 'ZZZZ', name: 'Defunct Co.', exchange: 'NASDAQ', is_active: false }

function makeBarsResponse(symbol: string, overrides: Partial<{ close: string; session_date: string }> = {}) {
  return {
    symbol,
    security_id: 1,
    start: '2026-01-01',
    end: '2026-01-31',
    bars: [
      {
        session_date: overrides.session_date ?? '2026-01-05',
        open: '100.0000',
        high: '105.0000',
        low: '99.0000',
        close: overrides.close ?? '102.0000',
        volume: 1_000_000,
        data_provider: 'alpaca',
        feed: 'iex',
      },
    ],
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

beforeEach(() => {
  getSecuritiesMock.mockReset()
  getDailyBarsMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DashboardPage - securities', () => {
  it('loads securities on mount and defaults to the first active one, skipping an inactive earlier entry', async () => {
    getSecuritiesMock.mockResolvedValue([DELISTED, AAPL, MSFT])
    getDailyBarsMock.mockResolvedValue(makeBarsResponse('AAPL'))

    render(<DashboardPage />)

    expect(await screen.findByLabelText('Security')).toHaveValue('AAPL')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()))
  })

  it('switches securities and re-fetches bars for the newly selected symbol', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    getDailyBarsMock.mockImplementation((symbol: string) => Promise.resolve(makeBarsResponse(symbol)))

    render(<DashboardPage />)
    await screen.findByLabelText('Security')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()))

    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })

    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()))
  })

  it('shows an empty-state message for an empty security list, with no bars fetch', async () => {
    getSecuritiesMock.mockResolvedValue([])

    render(<DashboardPage />)

    expect(await screen.findByText('No securities are registered yet.')).toBeInTheDocument()
    expect(getDailyBarsMock).not.toHaveBeenCalled()
  })

  it('lists an all-inactive security set without auto-selecting or fetching bars', async () => {
    getSecuritiesMock.mockResolvedValue([DELISTED])

    render(<DashboardPage />)

    await screen.findByLabelText('Security')
    expect(screen.getByText('Select a security to view historical data.')).toBeInTheDocument()
    expect(getDailyBarsMock).not.toHaveBeenCalled()
  })

  it('shows a friendly message, not the raw ApiError text, when securities fail to load', async () => {
    getSecuritiesMock.mockRejectedValue(new ApiError('ECONNREFUSED 127.0.0.1:8000', 0, 'network'))

    render(<DashboardPage />)

    expect(await screen.findByText('Unable to load registered securities.')).toBeInTheDocument()
    expect(screen.queryByText(/ECONNREFUSED/)).not.toBeInTheDocument()
  })
})

describe('DashboardPage - historical bars', () => {
  beforeEach(() => {
    getSecuritiesMock.mockResolvedValue([AAPL])
  })

  it('shows a loading indicator while bars are in flight', async () => {
    const deferred = createDeferred<ReturnType<typeof makeBarsResponse>>()
    getDailyBarsMock.mockReturnValue(deferred.promise)

    render(<DashboardPage />)

    expect(await screen.findByText('Loading historical prices for AAPL…')).toBeInTheDocument()

    deferred.resolve(makeBarsResponse('AAPL'))
    await waitFor(() => expect(screen.queryByText('Loading historical prices for AAPL…')).not.toBeInTheDocument())
  })

  it('renders the summary on success', async () => {
    getDailyBarsMock.mockResolvedValue(makeBarsResponse('AAPL', { close: '102.0000', session_date: '2026-01-05' }))

    render(<DashboardPage />)

    expect(await screen.findByText('$102.0000')).toBeInTheDocument()
    expect(screen.getByText('2026-01-05')).toBeInTheDocument()
  })

  it('treats zero bars as a clear empty state, not an API failure', async () => {
    getDailyBarsMock.mockResolvedValue({
      symbol: 'AAPL',
      security_id: 1,
      start: '2026-01-01',
      end: '2026-01-31',
      bars: [],
    })

    render(<DashboardPage />)

    expect(await screen.findByText(/No historical data available for AAPL between/)).toBeInTheDocument()
  })

  it('shows a friendly message, not the raw ApiError text, on an HTTP failure', async () => {
    getDailyBarsMock.mockRejectedValue(new ApiError('start (...) must not be after end (...)', 422, 'http'))

    render(<DashboardPage />)

    expect(await screen.findByText('Unable to load historical prices. Please try again.')).toBeInTheDocument()
    expect(screen.queryByText(/must not be after end/)).not.toBeInTheDocument()
  })

  it('shows the same friendly message on a network failure', async () => {
    getDailyBarsMock.mockRejectedValue(new ApiError('Failed to fetch', 0, 'network'))

    render(<DashboardPage />)

    expect(await screen.findByText('Unable to load historical prices. Please try again.')).toBeInTheDocument()
  })

  it('preserves the exact Decimal close string end-to-end, down to a sub-cent value', async () => {
    getDailyBarsMock.mockResolvedValue(makeBarsResponse('AAPL', { close: '0.0001' }))

    render(<DashboardPage />)

    expect(await screen.findByText('$0.0001')).toBeInTheDocument()
  })
})

describe('DashboardPage - date range', () => {
  beforeEach(() => {
    getSecuritiesMock.mockResolvedValue([AAPL])
    getDailyBarsMock.mockImplementation(() => Promise.resolve(makeBarsResponse('AAPL')))
  })

  it('does not re-fetch while editing draft dates', async () => {
    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-01' } })

    expect(getDailyBarsMock).toHaveBeenCalledTimes(1)
  })

  it('re-fetches with the new range only after Apply', async () => {
    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-01' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-02-15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('AAPL', '2026-02-01', '2026-02-15', expect.anything()),
    )
  })

  it('blocks an invalid range and does not issue a new fetch', async () => {
    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-15' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-02-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Start date must not be after end date.')
    expect(getDailyBarsMock).toHaveBeenCalledTimes(1)
  })

  it('hides the previous range\'s bars and shows loading while a new range is in flight', async () => {
    const firstRange = createDeferred<ReturnType<typeof makeBarsResponse>>()
    const secondRange = createDeferred<ReturnType<typeof makeBarsResponse>>()
    let callCount = 0
    getDailyBarsMock.mockImplementation(() => {
      callCount += 1
      return callCount === 1 ? firstRange.promise : secondRange.promise
    })

    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))
    firstRange.resolve(makeBarsResponse('AAPL', { close: '111.0000' }))
    await screen.findByText('$111.0000')

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-01' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-02-15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    // The old range's summary must disappear immediately, before the new
    // range's request has resolved -- not stay visible until it does.
    expect(screen.queryByText('$111.0000')).not.toBeInTheDocument()
    expect(screen.getByText('Loading historical prices for AAPL…')).toBeInTheDocument()

    secondRange.resolve(makeBarsResponse('AAPL', { close: '222.0000' }))
    expect(await screen.findByText('$222.0000')).toBeInTheDocument()
  })
})

describe('DashboardPage - stale-request protection', () => {
  it('ignores a slower, earlier response that resolves after a newer selection, even though the mock ignores AbortSignal', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferredAapl = createDeferred<ReturnType<typeof makeBarsResponse>>()
    const deferredMsft = createDeferred<ReturnType<typeof makeBarsResponse>>()
    getDailyBarsMock.mockImplementation((symbol: string) => {
      // Deliberately ignores the AbortSignal passed in options -- the
      // page's own `active` flag is what must prevent the stale AAPL
      // response from overwriting the newer MSFT selection.
      return symbol === 'AAPL' ? deferredAapl.promise : deferredMsft.promise
    })

    render(<DashboardPage />)
    await screen.findByLabelText('Security')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()))

    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()))

    // Resolve the newer request first, then the stale one arrives after.
    deferredMsft.resolve(makeBarsResponse('MSFT', { close: '999.0000' }))
    await screen.findByText('$999.0000')

    deferredAapl.resolve(makeBarsResponse('AAPL', { close: '1.0000' }))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.getByText('$999.0000')).toBeInTheDocument()
    expect(screen.queryByText('$1.0000')).not.toBeInTheDocument()
  })

  it('aborts the in-flight bars request when the selected security changes', async () => {
    const abortSpy = vi.spyOn(AbortController.prototype, 'abort')
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    getDailyBarsMock.mockImplementation(() => new Promise(() => {})) // never resolves

    render(<DashboardPage />)
    await screen.findByLabelText('Security')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))

    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })

    await waitFor(() => expect(abortSpy).toHaveBeenCalled())
  })

  it('ignores a stale error from a superseded request once the current request has already succeeded', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferredAapl = createDeferred<ReturnType<typeof makeBarsResponse>>()
    const deferredMsft = createDeferred<ReturnType<typeof makeBarsResponse>>()
    getDailyBarsMock.mockImplementation((symbol: string) =>
      symbol === 'AAPL' ? deferredAapl.promise : deferredMsft.promise,
    )

    render(<DashboardPage />)
    await screen.findByLabelText('Security')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()))

    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()))

    deferredMsft.resolve(makeBarsResponse('MSFT', { close: '999.0000' }))
    await screen.findByText('$999.0000')

    // The stale AAPL request fails only after MSFT has already succeeded.
    deferredAapl.reject(new ApiError('stale failure', 500, 'http'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.getByText('$999.0000')).toBeInTheDocument()
    expect(screen.queryByText('Unable to load historical prices. Please try again.')).not.toBeInTheDocument()
  })

  it('shows the current request\'s failure correctly even when an earlier, now-stale request would have succeeded', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferredAapl = createDeferred<ReturnType<typeof makeBarsResponse>>()
    const deferredMsft = createDeferred<ReturnType<typeof makeBarsResponse>>()
    getDailyBarsMock.mockImplementation((symbol: string) =>
      symbol === 'AAPL' ? deferredAapl.promise : deferredMsft.promise,
    )

    render(<DashboardPage />)
    await screen.findByLabelText('Security')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()))

    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()))

    deferredMsft.reject(new ApiError('current failure', 500, 'http'))
    expect(await screen.findByText('Unable to load historical prices. Please try again.')).toBeInTheDocument()

    // The stale AAPL request succeeds afterward and must not override the
    // correctly-displayed failure for the current (MSFT) selection.
    deferredAapl.resolve(makeBarsResponse('AAPL', { close: '1.0000' }))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.getByText('Unable to load historical prices. Please try again.')).toBeInTheDocument()
    expect(screen.queryByText('$1.0000')).not.toBeInTheDocument()
  })

  it('returning to a previously selected security never shows an unrelated security\'s data, and a background re-fetch for it still resolves correctly', async () => {
    // Request identity here is (symbol, start, end) -- exactly as specified
    // -- not a unique token per call. So returning to AAPL with the same
    // unchanged applied range re-issues a request for that same identity,
    // and its last known-good result for that identity is shown immediately
    // (no spinner flash) while the new request silently re-confirms it in
    // the background. What must never happen is showing MSFT's data (a
    // genuinely different identity) under the AAPL selection, in either
    // direction.
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const requests: Record<string, ReturnType<typeof createDeferred<ReturnType<typeof makeBarsResponse>>>[]> = {
      AAPL: [],
      MSFT: [],
    }
    getDailyBarsMock.mockImplementation((symbol: string) => {
      const deferred = createDeferred<ReturnType<typeof makeBarsResponse>>()
      requests[symbol].push(deferred)
      return deferred.promise
    })

    render(<DashboardPage />)
    await screen.findByLabelText('Security')
    await waitFor(() => expect(requests.AAPL).toHaveLength(1))
    requests.AAPL[0].resolve(makeBarsResponse('AAPL', { close: '10.0000' }))
    await screen.findByText('$10.0000')

    // Switch to MSFT -- a genuinely new identity -- without resolving it yet.
    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })
    await waitFor(() => expect(requests.MSFT).toHaveLength(1))
    expect(screen.queryByText('$10.0000')).not.toBeInTheDocument()
    expect(screen.getByText('Loading historical prices for MSFT…')).toBeInTheDocument()

    // Switch back to AAPL before MSFT resolves. This issues a brand new
    // AAPL request (no caching layer), but AAPL's last known-good result is
    // shown right away rather than flashing a spinner -- and it must never
    // be MSFT's data.
    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'AAPL' } })
    await waitFor(() => expect(requests.AAPL).toHaveLength(2))
    expect(screen.getByText('$10.0000')).toBeInTheDocument()

    // The abandoned MSFT request resolving late must not leak through.
    requests.MSFT[0].resolve(makeBarsResponse('MSFT', { close: '20.0000' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByText('$20.0000')).not.toBeInTheDocument()
    expect(screen.getByText('$10.0000')).toBeInTheDocument()

    // The new background AAPL request still governs the final state once
    // it resolves -- the cached value isn't frozen forever.
    requests.AAPL[1].resolve(makeBarsResponse('AAPL', { close: '30.0000' }))
    expect(await screen.findByText('$30.0000')).toBeInTheDocument()
  })

  it('shows loading for a date range never fetched before, even for an already-selected security', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferredFirst = createDeferred<ReturnType<typeof makeBarsResponse>>()
    const deferredSecond = createDeferred<ReturnType<typeof makeBarsResponse>>()
    let callCount = 0
    getDailyBarsMock.mockImplementation(() => {
      callCount += 1
      return callCount === 1 ? deferredFirst.promise : deferredSecond.promise
    })

    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))
    deferredFirst.resolve(makeBarsResponse('AAPL', { close: '10.0000' }))
    await screen.findByText('$10.0000')

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-03-01' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-03-31' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(screen.queryByText('$10.0000')).not.toBeInTheDocument()
    expect(screen.getByText('Loading historical prices for AAPL…')).toBeInTheDocument()

    deferredSecond.resolve(makeBarsResponse('AAPL', { close: '40.0000' }))
    expect(await screen.findByText('$40.0000')).toBeInTheDocument()
  })
})

describe('DashboardPage - performance metrics', () => {
  beforeEach(() => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
  })

  function makeTwoBarResponse(symbol: string, firstClose: string, secondClose: string) {
    const response = makeBarsResponse(symbol, { close: secondClose, session_date: '2026-01-06' })
    return {
      ...response,
      bars: [
        { ...response.bars[0], close: firstClose, session_date: '2026-01-05' },
        response.bars[0],
      ],
    }
  }

  it('shows the metrics panel alongside the summary on success', async () => {
    getDailyBarsMock.mockResolvedValue(makeTwoBarResponse('AAPL', '100.0000', '101.5000'))

    render(<DashboardPage />)

    expect(await screen.findByText('Daily Change')).toBeInTheDocument()
    expect(screen.getByText('Period Return')).toBeInTheDocument()
    expect(screen.getByText('+$1.5000 (+1.50%)')).toBeInTheDocument()
  })

  it('hides the metrics panel while bars are loading', async () => {
    const deferred = createDeferred<ReturnType<typeof makeBarsResponse>>()
    getDailyBarsMock.mockReturnValue(deferred.promise)

    render(<DashboardPage />)

    expect(await screen.findByText('Loading historical prices for AAPL…')).toBeInTheDocument()
    expect(screen.queryByText('Daily Change')).not.toBeInTheDocument()
  })

  it('hides the metrics panel for an empty bars result', async () => {
    getDailyBarsMock.mockResolvedValue({ ...makeBarsResponse('AAPL'), bars: [] })

    render(<DashboardPage />)

    expect(await screen.findByText(/No historical data available for AAPL between/)).toBeInTheDocument()
    expect(screen.queryByText('Daily Change')).not.toBeInTheDocument()
  })

  it('hides the metrics panel on a bars fetch failure', async () => {
    getDailyBarsMock.mockRejectedValue(new ApiError('boom', 500, 'http'))

    render(<DashboardPage />)

    expect(await screen.findByText('Unable to load historical prices. Please try again.')).toBeInTheDocument()
    expect(screen.queryByText('Daily Change')).not.toBeInTheDocument()
  })

  it('updates to the newly selected security\'s metrics with no stale values left over', async () => {
    getDailyBarsMock.mockImplementation((symbol: string) =>
      Promise.resolve(
        symbol === 'AAPL'
          ? makeTwoBarResponse('AAPL', '100.0000', '101.5000')
          : makeTwoBarResponse('MSFT', '200.0000', '198.0000'),
      ),
    )

    render(<DashboardPage />)
    expect(await screen.findByText('+$1.5000 (+1.50%)')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })

    expect(await screen.findByText('-$2.0000 (-1.00%)')).toBeInTheDocument()
    expect(screen.queryByText('+$1.5000 (+1.50%)')).not.toBeInTheDocument()
  })
})

describe('DashboardPage - initial selection', () => {
  it('falls back to the existing default-pick when no initialSymbol is given', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    getDailyBarsMock.mockImplementation((symbol: string) => Promise.resolve(makeBarsResponse(symbol)))

    render(<DashboardPage />)

    expect(await screen.findByLabelText('Security')).toHaveValue('AAPL')
  })

  it('seeds the selected security from initialSymbol instead of the default-pick', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    getDailyBarsMock.mockImplementation((symbol: string) => Promise.resolve(makeBarsResponse(symbol)))

    render(<DashboardPage initialSymbol="MSFT" />)

    expect(await screen.findByLabelText('Security')).toHaveValue('MSFT')
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()),
    )
    expect(getDailyBarsMock).not.toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything())
  })

  it('does not let the default-pick effect override a seeded initialSymbol once securities resolve asynchronously', async () => {
    const deferredSecurities = createDeferred<Security[]>()
    getSecuritiesMock.mockReturnValue(deferredSecurities.promise)
    getDailyBarsMock.mockImplementation((symbol: string) => Promise.resolve(makeBarsResponse(symbol)))

    render(<DashboardPage initialSymbol="MSFT" />)

    // The selector isn't even rendered yet while securities are still
    // loading -- nothing to assert about the *visible* selection here.
    // The registry resolves afterward with AAPL listed first; the
    // default-pick logic (`if (current !== null) return current`) must
    // still leave the already-seeded MSFT selected rather than
    // overriding it with AAPL once the selector does appear.
    deferredSecurities.resolve([AAPL, MSFT])
    expect(await screen.findByLabelText('Security')).toHaveValue('MSFT')
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()),
    )
    expect(getDailyBarsMock).not.toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything())
  })

  it('treats an empty initialSymbol the same as no handoff at all', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    getDailyBarsMock.mockImplementation((symbol: string) => Promise.resolve(makeBarsResponse(symbol)))

    render(<DashboardPage initialSymbol="" />)

    expect(await screen.findByLabelText('Security')).toHaveValue('AAPL')
  })

  it('remains fully user-editable after being seeded from initialSymbol', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    getDailyBarsMock.mockImplementation((symbol: string) => Promise.resolve(makeBarsResponse(symbol)))

    render(<DashboardPage initialSymbol="MSFT" />)
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()),
    )

    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'AAPL' } })

    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()),
    )
    expect(screen.getByLabelText('Security')).toHaveValue('AAPL')
  })

  it('preserves existing loading/chart behavior when seeded from initialSymbol', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferred = createDeferred<ReturnType<typeof makeBarsResponse>>()
    getDailyBarsMock.mockReturnValue(deferred.promise)

    render(<DashboardPage initialSymbol="MSFT" />)

    expect(await screen.findByText('Loading historical prices for MSFT…')).toBeInTheDocument()

    deferred.resolve(makeBarsResponse('MSFT', { close: '50.0000' }))
    expect(await screen.findByText('$50.0000')).toBeInTheDocument()
  })
})

describe('DashboardPage - StrictMode safety', () => {
  it('reaches the correct final state under StrictMode double-invoked effects', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL])
    getDailyBarsMock.mockResolvedValue(makeBarsResponse('AAPL', { close: '345.7300' }))

    render(
      <StrictMode>
        <DashboardPage />
      </StrictMode>,
    )

    expect(await screen.findByLabelText('Security')).toHaveValue('AAPL')
    expect(await screen.findByText('$345.7300')).toBeInTheDocument()
    expect(screen.queryByText('Unable to load historical prices. Please try again.')).not.toBeInTheDocument()
    expect(screen.queryByText('Unable to load registered securities.')).not.toBeInTheDocument()
  })
})

describe('DashboardPage - date range presets', () => {
  beforeEach(() => {
    getSecuritiesMock.mockResolvedValue([AAPL])
    getDailyBarsMock.mockImplementation(() => Promise.resolve(makeBarsResponse('AAPL')))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 5, 15)) // June 15, 2026 local
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders the four preset buttons', async () => {
    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))

    expect(screen.getByRole('button', { name: '1M' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '3M' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '6M' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '1Y' })).toBeInTheDocument()
  })

  it('clicking 1M immediately applies the correct range and fetches, with no Apply click', async () => {
    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: '1M' }))

    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('AAPL', '2026-05-15', '2026-06-15', expect.anything()),
    )
  })

  it('clicking 3M/6M/1Y applies the correct calendar-month ranges', async () => {
    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: '3M' }))
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('AAPL', '2026-03-15', '2026-06-15', expect.anything()),
    )

    fireEvent.click(screen.getByRole('button', { name: '6M' }))
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('AAPL', '2025-12-15', '2026-06-15', expect.anything()),
    )

    fireEvent.click(screen.getByRole('button', { name: '1Y' }))
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('AAPL', '2025-06-15', '2026-06-15', expect.anything()),
    )
  })

  it('preserves the currently selected security across a preset click', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    render(<DashboardPage />)
    await screen.findByLabelText('Security')
    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenLastCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()))

    fireEvent.click(screen.getByRole('button', { name: '1M' }))

    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('MSFT', '2026-05-15', '2026-06-15', expect.anything()),
    )
    expect(screen.getByLabelText('Security')).toHaveValue('MSFT')
  })

  it('shows only the newest preset\'s bars when two presets are clicked in rapid succession', async () => {
    const deferred1M = createDeferred<ReturnType<typeof makeBarsResponse>>()
    const deferred3M = createDeferred<ReturnType<typeof makeBarsResponse>>()
    let callCount = 0
    getDailyBarsMock.mockImplementation(() => {
      callCount += 1
      if (callCount === 1) return Promise.resolve(makeBarsResponse('AAPL', { close: '10.0000' }))
      return callCount === 2 ? deferred1M.promise : deferred3M.promise
    })

    render(<DashboardPage />)
    await screen.findByText('$10.0000')

    fireEvent.click(screen.getByRole('button', { name: '1M' }))
    fireEvent.click(screen.getByRole('button', { name: '3M' }))

    deferred1M.resolve(makeBarsResponse('AAPL', { close: '111.0000' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The 1M request was superseded by the 3M click before it resolved --
    // its result must never be shown, even though it resolves here.
    expect(screen.queryByText('$111.0000')).not.toBeInTheDocument()

    deferred3M.resolve(makeBarsResponse('AAPL', { close: '333.0000' }))
    expect(await screen.findByText('$333.0000')).toBeInTheDocument()
  })

  it('does not fetch while manually editing dates after a preset click, until Apply', async () => {
    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: '1M' }))
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(2))

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-01-01' } })
    expect(getDailyBarsMock).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('AAPL', '2026-01-01', '2026-06-15', expect.anything()),
    )
  })

  it('replaces an invalid custom draft with a preset\'s valid range and applies it, clearing the validation error', async () => {
    render(<DashboardPage />)
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledTimes(1))

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-01-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Start date must not be after end date.')

    fireEvent.click(screen.getByRole('button', { name: '1M' }))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('AAPL', '2026-05-15', '2026-06-15', expect.anything()),
    )
  })

  it('applies a preset correctly for a security seeded via a Watchlists handoff', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    render(<DashboardPage initialSymbol="MSFT" />)
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()),
    )

    fireEvent.click(screen.getByRole('button', { name: '1M' }))

    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenLastCalledWith('MSFT', '2026-05-15', '2026-06-15', expect.anything()),
    )
    expect(screen.getByLabelText('Security')).toHaveValue('MSFT')
  })
})

describe('DashboardPage - accessibility', () => {
  it('exposes labeled, keyboard-operable controls', async () => {
    getSecuritiesMock.mockResolvedValue([AAPL])
    getDailyBarsMock.mockResolvedValue(makeBarsResponse('AAPL'))

    render(<DashboardPage />)
    await screen.findByLabelText('Security')

    expect(screen.getByLabelText('Security').tagName).toBe('SELECT')
    expect(screen.getByLabelText('Start date')).toHaveAttribute('type', 'date')
    expect(screen.getByLabelText('End date')).toHaveAttribute('type', 'date')
    expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled()
  })
})
