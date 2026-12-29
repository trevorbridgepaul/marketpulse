import { StrictMode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Security, Watchlist } from '../api/types'
import WatchlistsPage from './WatchlistsPage'

const {
  getWatchlistsMock,
  getSecuritiesMock,
  createWatchlistMock,
  renameWatchlistMock,
  deleteWatchlistMock,
  addWatchlistSecurityMock,
  removeWatchlistSecurityMock,
} = vi.hoisted(() => ({
  getWatchlistsMock: vi.fn(),
  getSecuritiesMock: vi.fn(),
  createWatchlistMock: vi.fn(),
  renameWatchlistMock: vi.fn(),
  deleteWatchlistMock: vi.fn(),
  addWatchlistSecurityMock: vi.fn(),
  removeWatchlistSecurityMock: vi.fn(),
}))

vi.mock('../api/watchlistsApi', () => ({
  getWatchlists: getWatchlistsMock,
  createWatchlist: createWatchlistMock,
  renameWatchlist: renameWatchlistMock,
  deleteWatchlist: deleteWatchlistMock,
  addWatchlistSecurity: addWatchlistSecurityMock,
  removeWatchlistSecurity: removeWatchlistSecurityMock,
}))

vi.mock('../api/marketDataApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/marketDataApi')>()
  return {
    ...actual,
    getSecurities: getSecuritiesMock,
  }
})

// The real WatchlistPerformanceOverview mounts whenever a watchlist is
// selected -- only its own data-fetching call is mocked here (mirroring
// how DashboardPage.test.tsx/ComparisonPage.test.tsx mock the chart
// *library*, not the chart *component*), so this suite exercises the
// real mount/unmount/remount/prop-passing integration, not a stand-in.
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

const { ApiError } = await import('../api/marketDataApi')

const AAPL: Security = { id: 1, symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', is_active: true }
const MSFT: Security = { id: 2, symbol: 'MSFT', name: 'Microsoft Corp.', exchange: 'NASDAQ', is_active: true }
const GOOG: Security = { id: 3, symbol: 'GOOG', name: 'Alphabet Inc.', exchange: 'NASDAQ', is_active: true }

function membership(security: Security, added_at = '2026-01-01T00:00:00+00:00') {
  return { security, added_at }
}

function makeWatchlist(overrides: Partial<Watchlist> = {}): Watchlist {
  return {
    id: 1,
    name: 'Tech',
    created_at: '2026-01-01T00:00:00+00:00',
    updated_at: '2026-01-01T00:00:00+00:00',
    securities: [],
    ...overrides,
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

/** Renders exactly as main.tsx does -- StrictMode double-invokes this
 * page's mount effects once, synchronously, in development. A plain
 * `render(<WatchlistsPage />)` (used by every other test in this file)
 * never exercises that path, which is exactly why the isMountedRef
 * regression below was invisible to the rest of this suite. */
function renderStrict() {
  return render(
    <StrictMode>
      <WatchlistsPage />
    </StrictMode>,
  )
}

beforeEach(() => {
  getWatchlistsMock.mockReset()
  getSecuritiesMock.mockReset()
  createWatchlistMock.mockReset()
  renameWatchlistMock.mockReset()
  deleteWatchlistMock.mockReset()
  addWatchlistSecurityMock.mockReset()
  removeWatchlistSecurityMock.mockReset()
  // A harmless default so every existing test here -- none of which are
  // about performance data -- doesn't leave WatchlistPerformanceOverview
  // stuck loading forever once it mounts for a selected watchlist. Must
  // resolve with exactly one entry per requested symbol, in the same
  // order -- the real fetchWatchlistPerformance's own proven contract
  // (Phase 3A) -- never a fixed-length array, which the component
  // correctly assumes it can rely on positionally. Tests that actually
  // care about this behavior override it explicitly.
  fetchWatchlistPerformanceMock.mockReset()
  fetchWatchlistPerformanceMock.mockImplementation((symbols: string[]) =>
    Promise.resolve(symbols.map((symbol) => ({ symbol, status: 'unavailable' as const, reason: 'no-data' as const }))),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WatchlistsPage - initial loading', () => {
  it('shows a loading status before either request resolves', () => {
    getWatchlistsMock.mockReturnValue(new Promise(() => {}))
    getSecuritiesMock.mockReturnValue(new Promise(() => {}))

    render(<WatchlistsPage />)

    expect(screen.getByText('Loading watchlists…')).toBeInTheDocument()
  })

  it('shows an empty-state message when there are no watchlists', async () => {
    getWatchlistsMock.mockResolvedValue([])
    getSecuritiesMock.mockResolvedValue([])

    render(<WatchlistsPage />)

    expect(await screen.findByText('No watchlists yet.')).toBeInTheDocument()
  })

  it('loads watchlists and securities successfully, selecting nothing by default', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])

    render(<WatchlistsPage />)

    expect(await screen.findByText('Tech')).toBeInTheDocument()
    expect(screen.getByText('Select a watchlist to view its securities.')).toBeInTheDocument()
  })

  it('shows a watchlists load error without ever trying to render a selection', async () => {
    getWatchlistsMock.mockRejectedValue(new ApiError('boom', 500, 'http'))
    getSecuritiesMock.mockResolvedValue([AAPL])

    render(<WatchlistsPage />)

    expect(await screen.findByText('Unable to load watchlists.')).toBeInTheDocument()
  })

  it('still shows a loaded watchlist and lets it be selected when the securities registry fails to load', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockRejectedValue(new ApiError('boom', 500, 'http'))

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.getByText('AAPL — Apple Inc.')).toBeInTheDocument()
    expect(screen.getByText(/Adding securities to a watchlist is unavailable/)).toBeInTheDocument()
  })

  it('shows the no-securities-registered message when the registry loads successfully but is empty', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.getByText('No securities are registered yet.')).toBeInTheDocument()
  })
})

describe('WatchlistsPage - selection', () => {
  it('switches the detail pane between watchlists without any additional network request', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    const growth = makeWatchlist({ id: 2, name: 'Growth', securities: [membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech, growth])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])

    render(<WatchlistsPage />)
    await screen.findByText('Tech')

    fireEvent.click(screen.getByText('Tech'))
    expect(screen.getByText('AAPL — Apple Inc.')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Growth'))
    expect(screen.getByText('MSFT — Microsoft Corp.')).toBeInTheDocument()
    // AAPL is still a valid *addable* option for Growth (it's just not a
    // member of Growth), so only the membership-specific control is
    // checked here, not the text itself.
    expect(screen.queryByRole('button', { name: 'Remove AAPL from this watchlist' })).not.toBeInTheDocument()

    expect(getWatchlistsMock).toHaveBeenCalledTimes(1)
  })

  it('does not leak a rename draft from one watchlist into another', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    const growth = makeWatchlist({ id: 2, name: 'Growth' })
    getWatchlistsMock.mockResolvedValue([tech, growth])
    getSecuritiesMock.mockResolvedValue([])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Stocks Draft' } })

    fireEvent.click(screen.getByText('Growth'))
    expect(screen.getByLabelText('Rename watchlist')).toHaveValue('Growth')
  })
})

describe('WatchlistsPage - create', () => {
  it('creates a watchlist, selects it, and refreshes the list', async () => {
    getWatchlistsMock.mockResolvedValueOnce([])
    getSecuritiesMock.mockResolvedValue([])
    const created = makeWatchlist({ id: 9, name: 'New List' })
    createWatchlistMock.mockResolvedValue(created)
    getWatchlistsMock.mockResolvedValueOnce([created])

    render(<WatchlistsPage />)
    await screen.findByText('No watchlists yet.')

    fireEvent.change(screen.getByLabelText('Watchlist name'), { target: { value: 'New List' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create watchlist' }))

    await waitFor(() => expect(createWatchlistMock).toHaveBeenCalledWith('New List'))
    expect(await screen.findByLabelText('Rename watchlist')).toHaveValue('New List')
    expect(getWatchlistsMock).toHaveBeenCalledTimes(2)
  })

  it('shows a 409 name conflict next to the create form and preserves the draft', async () => {
    getWatchlistsMock.mockResolvedValue([])
    getSecuritiesMock.mockResolvedValue([])
    createWatchlistMock.mockRejectedValue(new ApiError("A watchlist named 'Tech' already exists", 409, 'http'))

    render(<WatchlistsPage />)
    await screen.findByText('No watchlists yet.')

    fireEvent.change(screen.getByLabelText('Watchlist name'), { target: { value: 'Tech' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create watchlist' }))

    expect(await screen.findByRole('alert')).toHaveTextContent("A watchlist named 'Tech' already exists")
    expect(screen.getByLabelText('Watchlist name')).toHaveValue('Tech')
  })

  it('does not issue a second create request while one is pending', async () => {
    getWatchlistsMock.mockResolvedValue([])
    getSecuritiesMock.mockResolvedValue([])
    const deferred = createDeferred<Watchlist>()
    createWatchlistMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    await screen.findByText('No watchlists yet.')

    fireEvent.change(screen.getByLabelText('Watchlist name'), { target: { value: 'Tech' } })
    const submitButton = screen.getByRole('button', { name: 'Create watchlist' })
    fireEvent.click(submitButton)
    // The button is now disabled; a direct form submit still hits the
    // handler's own `pending` guard rather than relying on the button
    // alone.
    fireEvent.submit(screen.getByLabelText('Watchlist name').closest('form')!)

    expect(createWatchlistMock).toHaveBeenCalledTimes(1)

    deferred.resolve(makeWatchlist({ id: 5, name: 'Tech' }))
    await waitFor(() => expect(createWatchlistMock).toHaveBeenCalledTimes(1))
  })
})

describe('WatchlistsPage - rename', () => {
  it('renames the selected watchlist and refreshes', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([])
    renameWatchlistMock.mockResolvedValue({ ...tech, name: 'Tech Stocks' })
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, name: 'Tech Stocks' }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Stocks' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(renameWatchlistMock).toHaveBeenCalledWith(1, 'Tech Stocks'))
    expect(await screen.findByText('Tech Stocks')).toBeInTheDocument()
  })

  it('shows a rename error next to the form and preserves the draft', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])
    renameWatchlistMock.mockRejectedValue(new ApiError("A watchlist named 'Growth' already exists", 409, 'http'))

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Growth' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent("A watchlist named 'Growth' already exists")
    expect(screen.getByLabelText('Rename watchlist')).toHaveValue('Growth')
  })

  it('keeps a pending rename for one watchlist correctly disabled after switching away and back', async () => {
    const a = makeWatchlist({ id: 1, name: 'A' })
    const b = makeWatchlist({ id: 2, name: 'B' })
    getWatchlistsMock.mockResolvedValue([a, b])
    getSecuritiesMock.mockResolvedValue([])
    const deferred = createDeferred<Watchlist>()
    renameWatchlistMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('A'))
    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'A Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    // Switch away before the rename resolves -- B's own form is unaffected.
    fireEvent.click(screen.getByText('B'))
    expect(screen.getByLabelText('Rename watchlist')).toHaveValue('B')
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()

    // Switch back to A -- the in-flight rename is still correctly pending.
    fireEvent.click(screen.getByText('A'))
    expect(screen.getByLabelText('Rename watchlist')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    deferred.resolve({ ...a, name: 'A Renamed' })
    await waitFor(() => expect(renameWatchlistMock).toHaveBeenCalledWith(1, 'A Renamed'))
  })
})

describe('WatchlistsPage - delete', () => {
  it('requires confirmation before deleting, and supports cancel', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    expect(screen.getByText(/Delete "Tech"\?/)).toBeInTheDocument()
    expect(deleteWatchlistMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(/Delete "Tech"\?/)).not.toBeInTheDocument()
  })

  it('cancels an in-progress delete confirmation when the selection changes', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    const growth = makeWatchlist({ id: 2, name: 'Growth' })
    getWatchlistsMock.mockResolvedValue([tech, growth])
    getSecuritiesMock.mockResolvedValue([])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    expect(screen.getByText(/Delete "Tech"\?/)).toBeInTheDocument()

    fireEvent.click(screen.getByText('Growth'))
    fireEvent.click(screen.getByText('Tech'))

    expect(screen.queryByText(/Delete "Tech"\?/)).not.toBeInTheDocument()
  })

  it('deletes on confirm, clears the selection, and refreshes', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([])
    deleteWatchlistMock.mockResolvedValue(undefined)
    getWatchlistsMock.mockResolvedValueOnce([])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deleting Tech' }))

    await waitFor(() => expect(deleteWatchlistMock).toHaveBeenCalledWith(1))
    expect(await screen.findByText('No watchlists yet.')).toBeInTheDocument()
    expect(screen.getByText('Select a watchlist to view its securities.')).toBeInTheDocument()
  })

  it('surfaces a 404 when the watchlist is already gone, and refreshes to reflect it', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([])
    deleteWatchlistMock.mockRejectedValue(new ApiError('No watchlist registered for id 1', 404, 'http'))
    getWatchlistsMock.mockResolvedValueOnce([])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deleting Tech' }))

    await waitFor(() => expect(getWatchlistsMock).toHaveBeenCalledTimes(2))
    expect(screen.getByText('Select a watchlist to view its securities.')).toBeInTheDocument()
  })

  it('shows a deleting status in place of the detail controls while the delete is pending', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])
    const deferred = createDeferred<void>()
    deleteWatchlistMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deleting Tech' }))

    expect(await screen.findByText('Deleting "Tech"…')).toBeInTheDocument()
    expect(screen.queryByLabelText('Rename watchlist')).not.toBeInTheDocument()

    deferred.resolve()
  })
})

describe('WatchlistsPage - add security', () => {
  it('adds a security and refreshes', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    addWatchlistSecurityMock.mockResolvedValue({ ...tech, securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [membership(AAPL)] }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(() => expect(addWatchlistSecurityMock).toHaveBeenCalledWith(1, 1))
    expect(await screen.findByText('AAPL — Apple Inc.')).toBeInTheDocument()
  })

  it('shows a 409 message when the security is already a member, and refreshes', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    addWatchlistSecurityMock.mockRejectedValue(new ApiError('Security 1 is already in watchlist 1', 409, 'http'))
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [membership(AAPL)] }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByText('Security 1 is already in watchlist 1')).toBeInTheDocument()
    await waitFor(() => expect(getWatchlistsMock).toHaveBeenCalledTimes(2))
  })

  it('does not issue a second add-security request for the same watchlist while one is pending', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferred = createDeferred<Watchlist>()
    addWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    const addButton = screen.getByRole('button', { name: 'Add' })
    fireEvent.click(addButton)
    fireEvent.click(addButton)

    expect(addWatchlistSecurityMock).toHaveBeenCalledTimes(1)

    deferred.resolve({ ...tech, securities: [membership(AAPL)] })
    await waitFor(() => expect(addWatchlistSecurityMock).toHaveBeenCalledTimes(1))
  })
})

describe('WatchlistsPage - remove security', () => {
  it('removes a membership after confirmation, and refreshes', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    removeWatchlistSecurityMock.mockResolvedValue(undefined)
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [] }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    await waitFor(() => expect(removeWatchlistSecurityMock).toHaveBeenCalledWith(1, 1))
    expect(await screen.findByText('This watchlist has no securities yet.')).toBeInTheDocument()
  })

  it('surfaces a 404 when the membership is already gone', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    removeWatchlistSecurityMock.mockRejectedValue(
      new ApiError('Security 1 is not a member of watchlist 1', 404, 'http'),
    )
    getWatchlistsMock.mockResolvedValueOnce([tech])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    expect(await screen.findByText('Security 1 is not a member of watchlist 1')).toBeInTheDocument()
  })
})

describe('WatchlistsPage - cross-membership-operation exclusivity', () => {
  it('disables removing MSFT while AAPL is being removed', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferred = createDeferred<void>()
    removeWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    expect(await screen.findByRole('button', { name: 'Removing…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' })).toBeDisabled()

    deferred.resolve()
  })

  it('disables Add Security while a removal is pending for the same watchlist', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferred = createDeferred<void>()
    removeWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    expect(await screen.findByLabelText('Add security')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()

    deferred.resolve()
  })

  it('disables removal of an existing member while an add is pending for the same watchlist', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferred = createDeferred<Watchlist>()
    addWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByRole('button', { name: 'Remove MSFT from this watchlist' })).toBeDisabled()

    deferred.resolve(tech)
  })

  it('never issues a second API call for a blocked control, however many times it is clicked', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT, GOOG])
    const deferred = createDeferred<void>()
    removeWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    const msftButton = await screen.findByRole('button', { name: 'Remove MSFT from this watchlist' })
    fireEvent.click(msftButton)
    fireEvent.click(msftButton)
    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(removeWatchlistSecurityMock).toHaveBeenCalledTimes(1)
    expect(addWatchlistSecurityMock).not.toHaveBeenCalled()

    deferred.resolve()
  })

  it('re-enables controls once the pending operation succeeds', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferred = createDeferred<void>()
    removeWatchlistSecurityMock.mockReturnValue(deferred.promise)
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [membership(MSFT)] }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    expect(await screen.findByRole('button', { name: 'Remove MSFT from this watchlist' })).toBeDisabled()

    deferred.resolve()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' })).not.toBeDisabled(),
    )
    expect(screen.getByLabelText('Add security')).not.toBeDisabled()
  })

  it('re-enables controls once the pending operation fails', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT, GOOG])
    const deferred = createDeferred<void>()
    removeWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    expect(await screen.findByRole('button', { name: 'Remove MSFT from this watchlist' })).toBeDisabled()

    deferred.reject(new ApiError('internal error', 500, 'http'))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' })).not.toBeDisabled(),
    )
    expect(screen.getByLabelText('Add security')).not.toBeDisabled()
  })

  it('does not let one watchlist busy state block a different watchlist membership controls', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    const growth = makeWatchlist({ id: 2, name: 'Growth', securities: [membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech, growth])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const deferred = createDeferred<void>()
    removeWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))
    await screen.findByRole('button', { name: 'Removing…' })

    fireEvent.click(screen.getByText('Growth'))

    expect(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' })).not.toBeDisabled()
    expect(screen.getByLabelText('Add security')).not.toBeDisabled()

    deferred.resolve()
  })

  it('keeps blocked controls in a clear, assertable disabled state', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT, GOOG])
    const deferred = createDeferred<void>()
    removeWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    const msftButton = await screen.findByRole('button', { name: 'Remove MSFT from this watchlist' })
    expect(msftButton).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    expect(screen.getByLabelText('Add security')).toBeDisabled()

    deferred.resolve()
  })
})

describe('WatchlistsPage - delete concurrency guards', () => {
  it('disables Delete while an add is pending for the selected watchlist', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferred = createDeferred<Watchlist>()
    addWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByRole('button', { name: 'Delete Tech' })).toBeDisabled()

    deferred.resolve(tech)
  })

  it('disables Delete while a remove is pending for the selected watchlist', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferred = createDeferred<void>()
    removeWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    expect(await screen.findByRole('button', { name: 'Delete Tech' })).toBeDisabled()

    deferred.resolve()
  })

  it('disables Delete while a rename is pending for the selected watchlist', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])
    const deferred = createDeferred<Watchlist>()
    renameWatchlistMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('button', { name: 'Delete Tech' })).toBeDisabled()

    deferred.resolve({ ...tech, name: 'Tech Renamed' })
  })

  it('cannot confirm an already-open delete confirmation once another operation starts pending', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferred = createDeferred<Watchlist>()
    addWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    // Open delete confirmation first, while nothing else is pending.
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    expect(screen.getByRole('button', { name: 'Confirm deleting Tech' })).not.toBeDisabled()

    // An add starts while the confirmation is still open.
    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    const confirmButton = await screen.findByRole('button', { name: 'Confirm deleting Tech' })
    expect(confirmButton).toBeDisabled()

    fireEvent.click(confirmButton)
    expect(deleteWatchlistMock).not.toHaveBeenCalled()

    deferred.resolve(tech)
  })

  it('still allows cancelling an open delete confirmation while blocked by another operation', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferred = createDeferred<Watchlist>()
    addWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    await screen.findByRole('button', { name: 'Confirm deleting Tech' })
    const cancelButton = screen.getByRole('button', { name: 'Cancel' })
    expect(cancelButton).not.toBeDisabled()
    fireEvent.click(cancelButton)

    expect(screen.queryByRole('button', { name: /Confirm deleting/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete Tech' })).toBeInTheDocument()

    deferred.resolve(tech)
  })

  it('re-enables Delete once a pending add settles', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferred = createDeferred<Watchlist>()
    addWatchlistSecurityMock.mockReturnValue(deferred.promise)
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [membership(AAPL)] }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByRole('button', { name: 'Delete Tech' })).toBeDisabled()

    deferred.resolve({ ...tech, securities: [membership(AAPL)] })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete Tech' })).not.toBeDisabled())
  })

  it('re-enables Delete once a pending rename settles', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([])
    const deferred = createDeferred<Watchlist>()
    renameWatchlistMock.mockReturnValue(deferred.promise)
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, name: 'Tech Renamed' }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('button', { name: 'Delete Tech' })).toBeDisabled()

    deferred.resolve({ ...tech, name: 'Tech Renamed' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete Tech Renamed' })).not.toBeDisabled())
  })

  it('hides rename, members, and add controls entirely while delete is pending, so no new operation can start', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferred = createDeferred<void>()
    deleteWatchlistMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deleting Tech' }))

    expect(await screen.findByText('Deleting "Tech"…')).toBeInTheDocument()
    expect(screen.queryByLabelText('Rename watchlist')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Remove AAPL/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Add security')).not.toBeInTheDocument()

    deferred.resolve()
  })

  it('does not carry Delete-disabled state over to a different watchlist', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    const growth = makeWatchlist({ id: 2, name: 'Growth', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech, growth])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferred = createDeferred<Watchlist>()
    addWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByRole('button', { name: 'Delete Tech' })).toBeDisabled()

    fireEvent.click(screen.getByText('Growth'))

    expect(screen.getByRole('button', { name: 'Delete Growth' })).not.toBeDisabled()

    deferred.resolve(tech)
  })

  it('never issues a delete request while blocked, however many times the button is clicked', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferred = createDeferred<Watchlist>()
    addWatchlistSecurityMock.mockReturnValue(deferred.promise)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    const confirmButton = await screen.findByRole('button', { name: 'Confirm deleting Tech' })
    fireEvent.click(confirmButton)
    fireEvent.click(confirmButton)
    fireEvent.click(confirmButton)

    expect(deleteWatchlistMock).not.toHaveBeenCalled()

    deferred.resolve(tech)
  })
})

describe('WatchlistsPage - refresh races and failure recovery', () => {
  it('applies only the most recently triggered refresh even if an older one resolves later', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getSecuritiesMock.mockResolvedValue([AAPL])
    getWatchlistsMock.mockResolvedValueOnce([tech])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    const olderRefresh = createDeferred<Watchlist[]>()
    getWatchlistsMock.mockReturnValueOnce(olderRefresh.promise)
    renameWatchlistMock.mockResolvedValueOnce({ ...tech, name: 'Tech Renamed' })

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(getWatchlistsMock).toHaveBeenCalledTimes(2))

    const newerRefresh = createDeferred<Watchlist[]>()
    getWatchlistsMock.mockReturnValueOnce(newerRefresh.promise)
    addWatchlistSecurityMock.mockResolvedValueOnce({ ...tech, securities: [membership(AAPL)] })

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(() => expect(getWatchlistsMock).toHaveBeenCalledTimes(3))

    newerRefresh.resolve([{ ...tech, name: 'Fresh', securities: [membership(AAPL)] }])
    await screen.findByText('Fresh')

    olderRefresh.resolve([{ ...tech, name: 'STALE SHOULD NOT APPEAR', securities: [] }])
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.queryByText('STALE SHOULD NOT APPEAR')).not.toBeInTheDocument()
    expect(screen.getByText('Fresh')).toBeInTheDocument()
  })

  it('distinguishes a successful write from a failed refresh, and retries the refresh without replaying the write', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([])
    renameWatchlistMock.mockResolvedValueOnce({ ...tech, name: 'Tech Renamed' })
    getWatchlistsMock.mockRejectedValueOnce(new ApiError('network down', 0, 'network'))

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText(/Your last change was saved/)).toBeInTheDocument()
    // The write itself succeeded -- the rename form shows no error of its
    // own (the alert that *is* present is the refresh-failure banner,
    // asserted above, not a rename-form error).
    expect(document.querySelector('.watchlist-name-form__error')).not.toBeInTheDocument()
    expect(renameWatchlistMock).toHaveBeenCalledTimes(1)

    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, name: 'Tech Renamed' }])
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await screen.findByText('Tech Renamed')
    expect(screen.queryByText(/Your last change was saved/)).not.toBeInTheDocument()
    expect(renameWatchlistMock).toHaveBeenCalledTimes(1)
  })
})

describe('WatchlistsPage - unmount', () => {
  it('does not throw when unmounted while a request is in flight', async () => {
    getSecuritiesMock.mockResolvedValue([])
    const deferred = createDeferred<Watchlist[]>()
    getWatchlistsMock.mockReturnValue(deferred.promise)

    const { unmount } = render(<WatchlistsPage />)
    unmount()

    deferred.resolve([])
    await Promise.resolve()
  })
})

describe('WatchlistsPage - accessibility', () => {
  it('exposes the create form, watchlist selection, and delete confirmation with accessible names', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.getByLabelText('Watchlist name')).toBeInTheDocument()
    expect(screen.getByLabelText('Rename watchlist')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete Tech' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    expect(screen.getByRole('button', { name: 'Confirm deleting Tech' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })
})

// Regression coverage for a confirmed bug: React StrictMode (active in
// development via main.tsx) double-invokes this page's mount effects --
// mount, simulated cleanup, simulated remount -- synchronously, once, on
// first mount. `isMountedRef`'s cleanup set it to `false` on that
// simulated cleanup, and nothing ever set it back to `true` on the
// simulated remount, so it stayed `false` for the rest of the page's
// real, visible lifetime. Every mutation handler's `if
// (!isMountedRef.current) return` guard then treated the page as
// already unmounted, silently skipping the state update that clears a
// pending flag or applies a refresh -- even though the write itself (a
// real POST/DELETE/PATCH) succeeded. A plain `render(<WatchlistsPage
// />)`, used by every other test in this file, never exercises this
// path (React only double-invokes effects under StrictMode), which is
// exactly why none of them caught it.
describe('WatchlistsPage - StrictMode safety (regression)', () => {
  it('create resolves and clears pending under StrictMode', async () => {
    getWatchlistsMock.mockResolvedValue([])
    getSecuritiesMock.mockResolvedValue([])
    const created = makeWatchlist({ id: 9, name: 'New List' })
    createWatchlistMock.mockResolvedValue(created)

    renderStrict()
    await screen.findByText('No watchlists yet.')

    getWatchlistsMock.mockResolvedValueOnce([created])

    fireEvent.change(screen.getByLabelText('Watchlist name'), { target: { value: 'New List' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create watchlist' }))

    await waitFor(() => expect(createWatchlistMock).toHaveBeenCalledWith('New List'))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create watchlist' })).not.toBeDisabled())
  })

  it('rename resolves and clears pending under StrictMode', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])
    renameWatchlistMock.mockResolvedValue({ ...tech, name: 'Tech Renamed' })

    renderStrict()
    fireEvent.click(await screen.findByText('Tech'))

    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, name: 'Tech Renamed' }])

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(renameWatchlistMock).toHaveBeenCalledWith(1, 'Tech Renamed'))
    await screen.findByText('Tech Renamed')
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
  })

  it('add resolves and clears pending under StrictMode', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    addWatchlistSecurityMock.mockResolvedValue({ ...tech, securities: [membership(AAPL)] })

    renderStrict()
    fireEvent.click(await screen.findByText('Tech'))

    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [membership(AAPL)] }])

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(() => expect(addWatchlistSecurityMock).toHaveBeenCalledWith(1, 1))
    // "AAPL — Apple Inc." alone is ambiguous -- it also appears as the
    // add-security dropdown's own option before anything is added, so
    // this specifically checks for the post-add membership control,
    // which only renders once the refresh has actually applied.
    await screen.findByRole('button', { name: 'Remove AAPL from this watchlist' })
  })

  it('remove (204) resolves and exits "Removing…" under StrictMode', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    removeWatchlistSecurityMock.mockResolvedValue(undefined)

    renderStrict()
    fireEvent.click(await screen.findByText('Tech'))

    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [membership(AAPL)] }])

    fireEvent.click(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing MSFT from this watchlist' }))

    await waitFor(() => expect(removeWatchlistSecurityMock).toHaveBeenCalledWith(1, 2))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Removing…' })).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /Remove MSFT/ })).not.toBeInTheDocument()
  })

  it('delete (204) resolves and exits "Deleting…" under StrictMode', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])
    deleteWatchlistMock.mockResolvedValue(undefined)

    renderStrict()
    fireEvent.click(await screen.findByText('Tech'))

    getWatchlistsMock.mockResolvedValueOnce([])

    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deleting Tech' }))

    await waitFor(() => expect(deleteWatchlistMock).toHaveBeenCalledWith(1))
    await waitFor(() => expect(screen.queryByText('Deleting "Tech"…')).not.toBeInTheDocument())
    expect(await screen.findByText('No watchlists yet.')).toBeInTheDocument()
  })

  it('a failed write under StrictMode still clears pending and shows the error', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    addWatchlistSecurityMock.mockRejectedValue(new ApiError('Security 1 is already in watchlist 1', 409, 'http'))

    renderStrict()
    fireEvent.click(await screen.findByText('Tech'))

    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [membership(AAPL)] }])

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByText('Security 1 is already in watchlist 1')).toBeInTheDocument()
    // Pending cleared -- the select is interactable again, not stuck
    // disabled. (The "Add" button itself is separately, and correctly,
    // disabled here because AAPL -- just selected -- is no longer an
    // eligible option after the 409-triggered refresh; that's
    // AddSecurityToWatchlist's own unrelated "nothing selected" rule,
    // not the pending bug this test targets.)
    await waitFor(() => expect(screen.getByLabelText('Add security')).not.toBeDisabled())
  })

  it('a rejected network request under StrictMode still clears pending', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    addWatchlistSecurityMock.mockRejectedValue(new ApiError('Failed to fetch', 0, 'network'))

    renderStrict()
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByText('Failed to fetch')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).not.toBeDisabled())
  })

  it('a write that succeeds but whose refresh fails is not reported as a failed write, under StrictMode', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])
    renameWatchlistMock.mockResolvedValue({ ...tech, name: 'Tech Renamed' })

    renderStrict()
    fireEvent.click(await screen.findByText('Tech'))

    getWatchlistsMock.mockRejectedValueOnce(new ApiError('network down', 0, 'network'))

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText(/Your last change was saved/)).toBeInTheDocument()
    expect(document.querySelector('.watchlist-name-form__error')).not.toBeInTheDocument()
    // Pending cleared -- Save is interactable again, not stuck disabled.
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
  })

  it('a subsequent successful manual refresh still works under StrictMode', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech' })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([])
    renameWatchlistMock.mockResolvedValue({ ...tech, name: 'Tech Renamed' })

    renderStrict()
    fireEvent.click(await screen.findByText('Tech'))

    getWatchlistsMock.mockRejectedValueOnce(new ApiError('network down', 0, 'network'))
    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText(/Your last change was saved/)

    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, name: 'Tech Renamed' }])
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await screen.findByText('Tech Renamed')
    expect(screen.queryByText(/Your last change was saved/)).not.toBeInTheDocument()
  })

  it('does not throw when unmounted while a write is unresolved under StrictMode', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const deferred = createDeferred<Watchlist>()
    addWatchlistSecurityMock.mockReturnValue(deferred.promise)

    const { unmount } = renderStrict()
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    unmount()
    deferred.resolve(tech)
    await Promise.resolve()
  })
})

describe('WatchlistsPage - open in Dashboard callback forwarding', () => {
  it('forwards onOpenInDashboard to the membership list, called with the right symbol', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const onOpenInDashboard = vi.fn()

    render(<WatchlistsPage onOpenInDashboard={onOpenInDashboard} />)
    fireEvent.click(await screen.findByText('Tech'))

    fireEvent.click(screen.getByRole('button', { name: 'Open AAPL in Dashboard' }))

    expect(onOpenInDashboard).toHaveBeenCalledWith('AAPL')
  })

  it('does not render the action at all when onOpenInDashboard is omitted', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.queryByRole('button', { name: /Open AAPL/ })).not.toBeInTheDocument()
  })
})

describe('WatchlistsPage - compare from watchlist', () => {
  const NVDA: Security = { id: 4, symbol: 'NVDA', name: 'NVIDIA Corp.', exchange: 'NASDAQ', is_active: true }
  const SPY: Security = { id: 5, symbol: 'SPY', name: 'SPDR S&P 500 ETF', exchange: 'NYSEARCA', is_active: true }
  const QQQ: Security = { id: 6, symbol: 'QQQ', name: 'Invesco QQQ Trust', exchange: 'NASDAQ', is_active: true }
  const TSLA: Security = { id: 7, symbol: 'TSLA', name: 'Tesla, Inc.', exchange: 'NASDAQ', is_active: true }
  const DELISTED: Security = { id: 8, symbol: 'ZZZZ', name: 'Defunct Co.', exchange: 'NASDAQ', is_active: false }
  const ALL = [AAPL, MSFT, GOOG, NVDA, SPY, QQQ, TSLA, DELISTED]

  it('renders the Compare action for the selected watchlist when the callback is provided', async () => {
    const tech = makeWatchlist({ securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)

    render(<WatchlistsPage onCompareWatchlist={vi.fn()} />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.getByRole('button', { name: "Compare Tech's securities" })).toBeInTheDocument()
  })

  it('does not render the Compare action when the callback is omitted', async () => {
    const tech = makeWatchlist({ securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.queryByRole('button', { name: /Compare/ })).not.toBeInTheDocument()
  })

  it('disables Compare for a 0-member watchlist, with an explanatory hint', async () => {
    const tech = makeWatchlist({ securities: [] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)

    render(<WatchlistsPage onCompareWatchlist={vi.fn()} />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.getByRole('button', { name: "Compare Tech's securities" })).toBeDisabled()
    expect(screen.getByText('Add at least 2 securities to this watchlist to compare them.')).toBeInTheDocument()
  })

  it('disables Compare for a 1-member watchlist, with an explanatory hint', async () => {
    const tech = makeWatchlist({ securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)

    render(<WatchlistsPage onCompareWatchlist={vi.fn()} />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.getByRole('button', { name: "Compare Tech's securities" })).toBeDisabled()
    expect(screen.getByText('Add at least 2 securities to this watchlist to compare them.')).toBeInTheDocument()
  })

  it('passes exactly 2 symbols, in watchlist order, for a 2-member watchlist', async () => {
    const tech = makeWatchlist({ securities: [membership(MSFT), membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)
    const onCompareWatchlist = vi.fn()

    render(<WatchlistsPage onCompareWatchlist={onCompareWatchlist} />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))

    expect(onCompareWatchlist).toHaveBeenCalledWith(['MSFT', 'AAPL'])
  })

  it('passes exactly 5 symbols for a 5-member watchlist', async () => {
    const members = [AAPL, MSFT, GOOG, NVDA, SPY]
    const tech = makeWatchlist({ securities: members.map((security) => membership(security)) })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)
    const onCompareWatchlist = vi.fn()

    render(<WatchlistsPage onCompareWatchlist={onCompareWatchlist} />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.getByRole('button', { name: "Compare Tech's securities" })).not.toBeDisabled()
    expect(screen.queryByText(/Compare will use the first/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))
    expect(onCompareWatchlist).toHaveBeenCalledWith(['AAPL', 'MSFT', 'GOOG', 'NVDA', 'SPY'])
  })

  it('passes only the first 5 symbols, in order, for a 6+ member watchlist, with a visible truncation note', async () => {
    const members = [AAPL, MSFT, GOOG, NVDA, SPY, QQQ, TSLA]
    const tech = makeWatchlist({ securities: members.map((security) => membership(security)) })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)
    const onCompareWatchlist = vi.fn()

    render(<WatchlistsPage onCompareWatchlist={onCompareWatchlist} />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(
      screen.getByText('Compare will use the first 5 of 7 securities in this watchlist.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: "Compare Tech's securities" })).not.toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))
    expect(onCompareWatchlist).toHaveBeenCalledWith(['AAPL', 'MSFT', 'GOOG', 'NVDA', 'SPY'])
  })

  it('includes an inactive member in the comparison payload', async () => {
    const tech = makeWatchlist({ securities: [membership(AAPL), membership(DELISTED)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)
    const onCompareWatchlist = vi.fn()

    render(<WatchlistsPage onCompareWatchlist={onCompareWatchlist} />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))

    expect(onCompareWatchlist).toHaveBeenCalledWith(['AAPL', 'ZZZZ'])
  })

  it('updates the comparison payload when a different watchlist is selected', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    const etfs = makeWatchlist({ id: 2, name: 'ETFs', securities: [membership(SPY), membership(QQQ)] })
    getWatchlistsMock.mockResolvedValue([tech, etfs])
    getSecuritiesMock.mockResolvedValue(ALL)
    const onCompareWatchlist = vi.fn()

    render(<WatchlistsPage onCompareWatchlist={onCompareWatchlist} />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))
    expect(onCompareWatchlist).toHaveBeenLastCalledWith(['AAPL', 'MSFT'])

    fireEvent.click(screen.getByText('ETFs'))
    fireEvent.click(screen.getByRole('button', { name: "Compare ETFs's securities" }))
    expect(onCompareWatchlist).toHaveBeenLastCalledWith(['SPY', 'QQQ'])
  })

  it('issues no API write when comparing', async () => {
    const tech = makeWatchlist({ securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)

    render(<WatchlistsPage onCompareWatchlist={vi.fn()} />)
    fireEvent.click(await screen.findByText('Tech'))
    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))

    expect(createWatchlistMock).not.toHaveBeenCalled()
    expect(renameWatchlistMock).not.toHaveBeenCalled()
    expect(deleteWatchlistMock).not.toHaveBeenCalled()
    expect(addWatchlistSecurityMock).not.toHaveBeenCalled()
    expect(removeWatchlistSecurityMock).not.toHaveBeenCalled()
  })

  it('leaves existing watchlist mutations and the Dashboard action available and unaffected', async () => {
    const tech = makeWatchlist({ securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue(ALL)

    render(<WatchlistsPage onOpenInDashboard={vi.fn()} onCompareWatchlist={vi.fn()} />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(screen.getByLabelText('Rename watchlist')).toHaveValue('Tech')
    expect(screen.getByRole('button', { name: 'Delete Tech' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open AAPL in Dashboard' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' })).toBeInTheDocument()
    expect(screen.getByLabelText('Add security')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: "Compare Tech's securities" })).toBeInTheDocument()
  })
})

describe('WatchlistsPage - performance overview integration', () => {
  it('renders no overview section when no watchlist is selected', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])

    render(<WatchlistsPage />)
    await screen.findByText('Tech')

    expect(screen.queryByText('Performance Overview')).not.toBeInTheDocument()
    expect(fetchWatchlistPerformanceMock).not.toHaveBeenCalled()
  })

  it('mounts the overview after selecting a watchlist, with its real membership', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))

    expect(await screen.findByText('Performance Overview')).toBeInTheDocument()
    expect(fetchWatchlistPerformanceMock).toHaveBeenCalledWith(
      ['AAPL', 'MSFT'],
      expect.any(String),
      expect.any(String),
      expect.anything(),
    )
  })

  it('remounts the overview with the newly selected watchlist\'s own membership when switching', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    const growth = makeWatchlist({ id: 2, name: 'Growth', securities: [membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech, growth])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    await waitFor(() => expect(fetchWatchlistPerformanceMock).toHaveBeenLastCalledWith(['AAPL'], expect.anything(), expect.anything(), expect.anything()))

    fireEvent.click(screen.getByText('Growth'))
    await waitFor(() =>
      expect(fetchWatchlistPerformanceMock).toHaveBeenLastCalledWith(
        ['MSFT'],
        expect.anything(),
        expect.anything(),
        expect.anything(),
      ),
    )

    expect(screen.getByText('Performance Overview')).toBeInTheDocument()
  })

  it('removes the overview entirely once the selected watchlist is deleted', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    deleteWatchlistMock.mockResolvedValue(undefined)
    getWatchlistsMock.mockResolvedValueOnce([])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    expect(await screen.findByText('Performance Overview')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Delete Tech' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deleting Tech' }))

    await waitFor(() => expect(screen.getByText('Select a watchlist to view its securities.')).toBeInTheDocument())
    expect(screen.queryByText('Performance Overview')).not.toBeInTheDocument()
  })

  it('refetches with the updated membership after a security is added', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    addWatchlistSecurityMock.mockResolvedValue({ ...tech, securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [membership(AAPL)] }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    await waitFor(() => expect(fetchWatchlistPerformanceMock).not.toHaveBeenCalled()) // empty watchlist, no fetch yet

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(() =>
      expect(fetchWatchlistPerformanceMock).toHaveBeenCalledWith(
        ['AAPL'],
        expect.anything(),
        expect.anything(),
        expect.anything(),
      ),
    )
  })

  it('refetches with the updated membership after a security is removed', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    removeWatchlistSecurityMock.mockResolvedValue(undefined)
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, securities: [membership(MSFT)] }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    await waitFor(() =>
      expect(fetchWatchlistPerformanceMock).toHaveBeenLastCalledWith(
        ['AAPL', 'MSFT'],
        expect.anything(),
        expect.anything(),
        expect.anything(),
      ),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))

    await waitFor(() =>
      expect(fetchWatchlistPerformanceMock).toHaveBeenLastCalledWith(
        ['MSFT'],
        expect.anything(),
        expect.anything(),
        expect.anything(),
      ),
    )
  })

  it('does not trigger an additional performance fetch for a mutation that leaves the selected membership unchanged', async () => {
    // Renaming the *selected* watchlist is the cleanest realistic example
    // of "a mutation that doesn't change selected membership": it never
    // touches `selectedWatchlistId` (so the overview is never unmounted
    // or remounted -- unlike switching watchlists, which necessarily
    // tears down and rebuilds it, correctly producing a fresh fetch every
    // time), yet it still replaces the *entire* watchlists array via
    // refreshWatchlists() -- a brand-new `tech` object and a brand-new
    // `securities` array, even though the actual member symbols are
    // identical to before.
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValueOnce([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    renameWatchlistMock.mockResolvedValue({ ...tech, name: 'Tech Stocks' })
    getWatchlistsMock.mockResolvedValueOnce([{ ...tech, name: 'Tech Stocks', securities: [membership(AAPL)] }])

    render(<WatchlistsPage />)
    fireEvent.click(await screen.findByText('Tech'))
    await waitFor(() => expect(fetchWatchlistPerformanceMock).toHaveBeenCalledTimes(1))

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Tech Stocks' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(renameWatchlistMock).toHaveBeenCalledWith(1, 'Tech Stocks'))
    await screen.findByText('Tech Stocks')

    // The overview was never unmounted (Tech stayed selected throughout)
    // and its own member symbols are unchanged -- no new fetch should
    // have fired for the rename's own refresh.
    expect(screen.getByText('Performance Overview')).toBeInTheDocument()
    expect(fetchWatchlistPerformanceMock).toHaveBeenCalledTimes(1)
  })

  it('still forwards onOpenInDashboard correctly with the performance section also mounted', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL])
    const onOpenInDashboard = vi.fn()

    render(<WatchlistsPage onOpenInDashboard={onOpenInDashboard} />)
    fireEvent.click(await screen.findByText('Tech'))
    await screen.findByText('Performance Overview')

    fireEvent.click(screen.getByRole('button', { name: 'Open AAPL in Dashboard' }))

    expect(onOpenInDashboard).toHaveBeenCalledWith('AAPL')
  })

  it('still forwards onCompareWatchlist correctly with the performance section also mounted', async () => {
    const tech = makeWatchlist({ id: 1, name: 'Tech', securities: [membership(AAPL), membership(MSFT)] })
    getWatchlistsMock.mockResolvedValue([tech])
    getSecuritiesMock.mockResolvedValue([AAPL, MSFT])
    const onCompareWatchlist = vi.fn()

    render(<WatchlistsPage onCompareWatchlist={onCompareWatchlist} />)
    fireEvent.click(await screen.findByText('Tech'))
    await screen.findByText('Performance Overview')

    fireEvent.click(screen.getByRole('button', { name: "Compare Tech's securities" }))

    expect(onCompareWatchlist).toHaveBeenCalledWith(['AAPL', 'MSFT'])
  })
})
