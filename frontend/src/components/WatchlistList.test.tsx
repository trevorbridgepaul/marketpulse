import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Security, Watchlist } from '../api/types'
import WatchlistList from './WatchlistList'

const AAPL: Security = { id: 1, symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', is_active: true }
const MSFT: Security = { id: 2, symbol: 'MSFT', name: 'Microsoft Corp.', exchange: 'NASDAQ', is_active: true }

function membership(security: Security, added_at = '2026-01-01T00:00:00+00:00') {
  return { security, added_at }
}

const TECH: Watchlist = {
  id: 1,
  name: 'Tech',
  created_at: '2026-01-01T00:00:00+00:00',
  updated_at: '2026-01-01T00:00:00+00:00',
  securities: [membership(AAPL), membership(MSFT)],
}

const EMPTY_LIST: Watchlist = {
  id: 2,
  name: 'Empty List',
  created_at: '2026-01-01T00:00:00+00:00',
  updated_at: '2026-01-01T00:00:00+00:00',
  securities: [],
}

describe('WatchlistList', () => {
  it('renders watchlists in the order given, with a security count for each', () => {
    render(<WatchlistList watchlists={[TECH, EMPTY_LIST]} selectedWatchlistId={null} onSelect={vi.fn()} />)

    const buttons = screen.getAllByRole('button')
    expect(buttons[0]).toHaveTextContent('Tech')
    expect(buttons[0]).toHaveTextContent('2 securities')
    expect(buttons[1]).toHaveTextContent('Empty List')
    expect(buttons[1]).toHaveTextContent('0 securities')
  })

  it('uses singular "security" for a watchlist with exactly one member', () => {
    const oneSecurity: Watchlist = { ...TECH, securities: [membership(AAPL)] }
    render(<WatchlistList watchlists={[oneSecurity]} selectedWatchlistId={null} onSelect={vi.fn()} />)

    expect(screen.getByRole('button')).toHaveTextContent('1 security')
  })

  it('calls onSelect with the clicked watchlist id', () => {
    const onSelect = vi.fn()
    render(<WatchlistList watchlists={[TECH, EMPTY_LIST]} selectedWatchlistId={null} onSelect={onSelect} />)

    fireEvent.click(screen.getByText('Empty List'))

    expect(onSelect).toHaveBeenCalledWith(2)
  })

  it('marks the selected watchlist via aria-current and leaves others unmarked', () => {
    render(<WatchlistList watchlists={[TECH, EMPTY_LIST]} selectedWatchlistId={1} onSelect={vi.fn()} />)

    expect(screen.getByText('Tech').closest('button')).toHaveAttribute('aria-current', 'true')
    expect(screen.getByText('Empty List').closest('button')).not.toHaveAttribute('aria-current')
  })

  it('marks no watchlist as selected when selectedWatchlistId is null', () => {
    render(<WatchlistList watchlists={[TECH]} selectedWatchlistId={null} onSelect={vi.fn()} />)

    expect(screen.getByText('Tech').closest('button')).not.toHaveAttribute('aria-current')
  })

  it('does not auto-select anything -- rendering alone never calls onSelect', () => {
    const onSelect = vi.fn()
    render(<WatchlistList watchlists={[TECH]} selectedWatchlistId={null} onSelect={onSelect} />)

    expect(onSelect).not.toHaveBeenCalled()
  })

  it('shows an empty-state message and no buttons when there are no watchlists', () => {
    render(<WatchlistList watchlists={[]} selectedWatchlistId={null} onSelect={vi.fn()} />)

    expect(screen.getByText('No watchlists yet.')).toBeInTheDocument()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  it('renders each watchlist as a native, keyboard-operable button', () => {
    render(<WatchlistList watchlists={[TECH]} selectedWatchlistId={null} onSelect={vi.fn()} />)

    const button = screen.getByRole('button', { name: /Tech/ })
    expect(button.tagName).toBe('BUTTON')
    expect(button).toHaveAttribute('type', 'button')
  })
})
