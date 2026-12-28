import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Security } from './api/types'
import App from './App'

const { getSecuritiesMock, getDailyBarsMock, getWatchlistsMock } = vi.hoisted(() => ({
  getSecuritiesMock: vi.fn(),
  getDailyBarsMock: vi.fn(),
  getWatchlistsMock: vi.fn(),
}))

vi.mock('./api/marketDataApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api/marketDataApi')>()
  return {
    ...actual,
    getSecurities: getSecuritiesMock,
    getDailyBars: getDailyBarsMock,
  }
})

// WatchlistsPage's own write operations aren't exercised by this suite --
// only its initial GET needs a mock so mounting it in these navigation
// tests never reaches the real network.
vi.mock('./api/watchlistsApi', () => ({
  getWatchlists: getWatchlistsMock,
  createWatchlist: vi.fn(),
  renameWatchlist: vi.fn(),
  deleteWatchlist: vi.fn(),
  addWatchlistSecurity: vi.fn(),
  removeWatchlistSecurity: vi.fn(),
}))

// jsdom has no real <canvas> 2D context or ResizeObserver -- neither
// page's chart can initialize for real here regardless. These tests
// aren't exercising chart internals (see HistoricalPriceChart.test.tsx
// and ComparisonChart.test.tsx), just that each page mounts cleanly.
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

const AAPL: Security = { id: 1, symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', is_active: true }
const MSFT: Security = { id: 2, symbol: 'MSFT', name: 'Microsoft Corp.', exchange: 'NASDAQ', is_active: true }
const NVDA: Security = { id: 3, symbol: 'NVDA', name: 'NVIDIA Corp.', exchange: 'NASDAQ', is_active: true }

function makeBarsResponse(symbol: string) {
  return {
    symbol,
    security_id: 1,
    start: '2026-01-01',
    end: '2026-01-31',
    bars: [
      {
        session_date: '2026-01-05',
        open: '100.0000',
        high: '105.0000',
        low: '99.0000',
        close: '100.0000',
        volume: 1_000_000,
        data_provider: 'alpaca',
        feed: 'iex',
      },
    ],
  }
}

beforeEach(() => {
  getSecuritiesMock.mockReset()
  getDailyBarsMock.mockReset()
  getWatchlistsMock.mockReset()
  getSecuritiesMock.mockResolvedValue([AAPL, MSFT, NVDA])
  getDailyBarsMock.mockImplementation((symbol: string) => Promise.resolve(makeBarsResponse(symbol)))
  getWatchlistsMock.mockResolvedValue([])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('App navigation', () => {
  it('shows DashboardPage by default', async () => {
    render(<App />)

    expect(await screen.findByLabelText('Security')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page')
  })

  it('switches to ComparisonPage when Compare is clicked', async () => {
    render(<App />)
    await screen.findByLabelText('Security')

    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))

    expect(await screen.findByText('Compare securities')).toBeInTheDocument()
  })

  it('switches back to DashboardPage when Dashboard is clicked', async () => {
    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    await screen.findByText('Compare securities')

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))

    expect(await screen.findByLabelText('Security')).toBeInTheDocument()
    expect(screen.queryByText('Compare securities')).not.toBeInTheDocument()
  })

  it('marks exactly one nav button as the active view at a time', async () => {
    render(<App />)
    await screen.findByLabelText('Security')
    expect(screen.getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Compare' })).not.toHaveAttribute('aria-current')

    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    await screen.findByText('Compare securities')

    expect(screen.getByRole('button', { name: 'Compare' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Dashboard' })).not.toHaveAttribute('aria-current')
  })

  it('exposes the nav controls as real, keyboard-focusable buttons', async () => {
    render(<App />)
    await screen.findByLabelText('Security')

    const compareButton = screen.getByRole('button', { name: 'Compare' })
    expect(compareButton.tagName).toBe('BUTTON')
    expect(compareButton).toHaveAttribute('type', 'button')

    compareButton.focus()
    expect(compareButton).toHaveFocus()
    fireEvent.click(compareButton)

    expect(await screen.findByText('Compare securities')).toBeInTheDocument()
  })

  it('never mounts both pages at the same time', async () => {
    render(<App />)
    await screen.findByLabelText('Security')
    expect(screen.queryByText('Compare securities')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))

    expect(await screen.findByText('Compare securities')).toBeInTheDocument()
    expect(screen.queryByLabelText('Security')).not.toBeInTheDocument()
  })

  it('still calls getSecurities/getDailyBars with the same signature as before on the Dashboard view', async () => {
    render(<App />)

    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()),
    )
  })

  it('aborts the outgoing Dashboard page\'s in-flight bars request when switching to Compare', async () => {
    const abortSpy = vi.spyOn(AbortController.prototype, 'abort')
    getDailyBarsMock.mockImplementation(() => new Promise(() => {})) // never resolves

    render(<App />)
    await screen.findByLabelText('Security')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))

    await waitFor(() => expect(abortSpy).toHaveBeenCalled())
  })

  it('aborts the outgoing Compare page\'s in-flight batch when switching to Dashboard', async () => {
    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    await screen.findByText('Compare securities')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalled())

    const abortSpy = vi.spyOn(AbortController.prototype, 'abort')
    getDailyBarsMock.mockImplementation(() => new Promise(() => {}))

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))

    await waitFor(() => expect(abortSpy).toHaveBeenCalled())
  })

  it('resets view-local state on remount -- switching away and back loses the prior selection, by design', async () => {
    render(<App />)
    await screen.findByLabelText('Security')

    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()))

    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    await screen.findByText('Compare securities')
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))

    // DashboardPage remounted fresh -- back to its own default (first
    // active security), not the MSFT selection from before switching away.
    expect(await screen.findByLabelText('Security')).toHaveValue('AAPL')
  })
})

describe('App navigation - Watchlists', () => {
  it('switches to WatchlistsPage from Dashboard', async () => {
    render(<App />)
    await screen.findByLabelText('Security')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))

    expect(await screen.findByText('No watchlists yet.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Security')).not.toBeInTheDocument()
  })

  it('switches to WatchlistsPage from Compare', async () => {
    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    await screen.findByText('Compare securities')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))

    expect(await screen.findByText('No watchlists yet.')).toBeInTheDocument()
    expect(screen.queryByText('Compare securities')).not.toBeInTheDocument()
  })

  it('switches from Watchlists back to Dashboard', async () => {
    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('No watchlists yet.')

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))

    expect(await screen.findByLabelText('Security')).toBeInTheDocument()
    expect(screen.queryByText('No watchlists yet.')).not.toBeInTheDocument()
  })

  it('switches from Watchlists back to Compare', async () => {
    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('No watchlists yet.')

    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))

    expect(await screen.findByText('Compare securities')).toBeInTheDocument()
    expect(screen.queryByText('No watchlists yet.')).not.toBeInTheDocument()
  })

  it('marks Watchlists as the active nav item, and only Watchlists, while selected', async () => {
    render(<App />)
    await screen.findByLabelText('Security')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('No watchlists yet.')

    expect(screen.getByRole('button', { name: 'Watchlists' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Dashboard' })).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('button', { name: 'Compare' })).not.toHaveAttribute('aria-current')
  })

  it('never mounts Watchlists alongside Dashboard or Compare', async () => {
    render(<App />)
    await screen.findByLabelText('Security')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))

    await screen.findByText('No watchlists yet.')
    expect(screen.queryByLabelText('Security')).not.toBeInTheDocument()
    expect(screen.queryByText('Compare securities')).not.toBeInTheDocument()
  })

  it('handles repeated navigation across all three views without losing coherence', async () => {
    render(<App />)
    await screen.findByLabelText('Security')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('No watchlists yet.')
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    await screen.findByText('Compare securities')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('No watchlists yet.')
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))

    expect(await screen.findByLabelText('Security')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page')
  })

  it('fetches exactly once per Watchlists mount -- no extra fetch is issued by navigating within it', async () => {
    render(<App />)
    await screen.findByLabelText('Security')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('No watchlists yet.')
    expect(getWatchlistsMock).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('No watchlists yet.')

    // One fetch for each of the two mounts -- the same remount-on-switch
    // convention Dashboard/Compare already use, not an extra request.
    expect(getWatchlistsMock).toHaveBeenCalledTimes(2)
  })

  it('does not disturb Dashboard\'s own fetch after visiting Watchlists and returning', async () => {
    render(<App />)
    await screen.findByLabelText('Security')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()))

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('No watchlists yet.')
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))

    expect(await screen.findByLabelText('Security')).toHaveValue('AAPL')
    await waitFor(() => expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()))
  })

  it('exposes Watchlists as a real, keyboard-focusable button', async () => {
    render(<App />)
    await screen.findByLabelText('Security')

    const watchlistsButton = screen.getByRole('button', { name: 'Watchlists' })
    expect(watchlistsButton.tagName).toBe('BUTTON')
    expect(watchlistsButton).toHaveAttribute('type', 'button')

    watchlistsButton.focus()
    expect(watchlistsButton).toHaveFocus()
    fireEvent.click(watchlistsButton)

    expect(await screen.findByText('No watchlists yet.')).toBeInTheDocument()
  })
})

function makeTechWatchlist(members: Security[]) {
  return {
    id: 1,
    name: 'Tech',
    created_at: '2026-01-01T00:00:00+00:00',
    updated_at: '2026-01-01T00:00:00+00:00',
    securities: members.map((security) => ({ security, added_at: '2026-01-01T00:00:00+00:00' })),
  }
}

// This closes the end-to-end gap explicitly deferred in Phase 1: no
// Watchlist control existed yet to drive a real click through to a
// mounted page with the right initial prop. It does now.
describe('App navigation - Open in Dashboard from Watchlists', () => {
  it('opens NVDA in Dashboard from Watchlists, preselected, fetching its own bars rather than the default', async () => {
    getWatchlistsMock.mockResolvedValue([makeTechWatchlist([NVDA])])

    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Open NVDA in Dashboard' }))

    expect(await screen.findByLabelText('Security')).toHaveValue('NVDA')
    expect(screen.getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page')
    // AAPL was legitimately fetched once already, for the app's own
    // initial default Dashboard mount before the user ever navigated to
    // Watchlists -- the meaningful assertion is that NVDA, not AAPL, is
    // what this *handoff-triggered* mount selected and fetched.
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('NVDA', expect.any(String), expect.any(String), expect.anything()),
    )
  })

  it('does not reuse a previous Dashboard handoff after returning to Watchlists and navigating ordinarily', async () => {
    getWatchlistsMock.mockResolvedValue([makeTechWatchlist([NVDA])])

    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: 'Open NVDA in Dashboard' }))
    expect(await screen.findByLabelText('Security')).toHaveValue('NVDA')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('Tech')
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))

    // Ordinary nav-button click this time -- back to the default pick,
    // never a stale reuse of the earlier NVDA handoff.
    expect(await screen.findByLabelText('Security')).toHaveValue('AAPL')
  })

  it('handles repeated handoffs to different symbols without leaving stale handoff state', async () => {
    getWatchlistsMock.mockResolvedValue([makeTechWatchlist([NVDA, MSFT])])

    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Open NVDA in Dashboard' }))
    expect(await screen.findByLabelText('Security')).toHaveValue('NVDA')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    // WatchlistsPage remounted fresh -- its own selection (not part of
    // the handoff) must be made again before its members are shown.
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: 'Open MSFT in Dashboard' }))

    expect(await screen.findByLabelText('Security')).toHaveValue('MSFT')
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything()),
    )
  })

  it('opens an inactive registered security in Dashboard from a watchlist handoff', async () => {
    const ZZZZ: Security = { id: 4, symbol: 'ZZZZ', name: 'Defunct Co.', exchange: 'NASDAQ', is_active: false }
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT, NVDA, ZZZZ])
    getWatchlistsMock.mockResolvedValue([makeTechWatchlist([ZZZZ])])

    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Open ZZZZ in Dashboard' }))

    expect(await screen.findByLabelText('Security')).toHaveValue('ZZZZ')
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('ZZZZ', expect.any(String), expect.any(String), expect.anything()),
    )
  })

  it('switching to Compare after a Dashboard handoff still shows the ordinary Compare default, not NVDA', async () => {
    getWatchlistsMock.mockResolvedValue([makeTechWatchlist([NVDA])])

    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: 'Open NVDA in Dashboard' }))
    expect(await screen.findByLabelText('Security')).toHaveValue('NVDA')

    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))

    expect(await screen.findByText('Compare securities')).toBeInTheDocument()
    await waitFor(() =>
      expect(getDailyBarsMock).toHaveBeenCalledWith('AAPL', expect.any(String), expect.any(String), expect.anything()),
    )
  })
})

describe('App navigation - Compare from Watchlists', () => {
  it('opens Compare from Watchlists with the watchlist members preselected, not the ordinary default', async () => {
    getWatchlistsMock.mockResolvedValue([makeTechWatchlist([NVDA, MSFT])])

    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))

    expect(await screen.findByText('Compare securities')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Compare' })).toHaveAttribute('aria-current', 'page')

    // The watchlist's own two members are preselected -- not the
    // ordinary three-symbol default (AAPL/MSFT/NVDA).
    expect(await screen.findByLabelText('NVDA — NVIDIA Corp.')).toBeChecked()
    expect(screen.getByLabelText('MSFT — Microsoft Corp.')).toBeChecked()
    expect(screen.getByLabelText('AAPL — Apple Inc.')).not.toBeChecked()

    await waitFor(() => {
      expect(getDailyBarsMock).toHaveBeenCalledWith('NVDA', expect.any(String), expect.any(String), expect.anything())
      expect(getDailyBarsMock).toHaveBeenCalledWith('MSFT', expect.any(String), expect.any(String), expect.anything())
    })
  })

  it('does not reuse a previous Compare handoff after returning to Watchlists and navigating ordinarily', async () => {
    getWatchlistsMock.mockResolvedValue([makeTechWatchlist([NVDA, MSFT])])

    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))
    await screen.findByText('Compare securities')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    await screen.findByText('Tech')
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))

    // Ordinary nav-button click this time -- back to the normal default
    // pick, never a stale reuse of the earlier NVDA+MSFT handoff.
    expect(await screen.findByLabelText('AAPL — Apple Inc.')).toBeChecked()
  })

  it('does not leak a stale selection across rapid Dashboard/Watchlists/Compare switching', async () => {
    getWatchlistsMock.mockResolvedValue([makeTechWatchlist([NVDA, MSFT])])

    render(<App />)
    await screen.findByLabelText('Security')
    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    fireEvent.click(await screen.findByText('Tech'))

    // The Phase 2 Open-in-Dashboard handoff, still working alongside
    // this phase's Compare handoff.
    fireEvent.click(screen.getByRole('button', { name: 'Open NVDA in Dashboard' }))
    expect(await screen.findByLabelText('Security')).toHaveValue('NVDA')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))

    expect(await screen.findByLabelText('NVDA — NVIDIA Corp.')).toBeChecked()
    expect(screen.getByLabelText('MSFT — Microsoft Corp.')).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))

    // Ordinary Dashboard click -- its own default pick, not a leaked
    // Compare selection or the earlier NVDA Dashboard handoff.
    expect(await screen.findByLabelText('Security')).toHaveValue('AAPL')
  })
})
