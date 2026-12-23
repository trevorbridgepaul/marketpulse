import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Security, WatchlistSecurityMembership } from '../api/types'
import AddSecurityToWatchlist from './AddSecurityToWatchlist'

const AAPL: Security = { id: 1, symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', is_active: true }
const MSFT: Security = { id: 2, symbol: 'MSFT', name: 'Microsoft Corp.', exchange: 'NASDAQ', is_active: true }
const DELISTED: Security = { id: 3, symbol: 'ZZZZ', name: 'Defunct Co.', exchange: 'NASDAQ', is_active: false }

function membership(security: Security): WatchlistSecurityMembership {
  return { security, added_at: '2026-01-01T00:00:00+00:00' }
}

describe('AddSecurityToWatchlist', () => {
  it('lists securities not already in the watchlist, excluding current members', () => {
    render(<AddSecurityToWatchlist securities={[AAPL, MSFT]} currentSecurities={[membership(AAPL)]} onAdd={vi.fn()} />)

    expect(screen.queryByText('AAPL — Apple Inc.')).not.toBeInTheDocument()
    expect(screen.getByText('MSFT — Microsoft Corp.')).toBeInTheDocument()
  })

  it('labels an inactive, still-eligible security clearly', () => {
    render(<AddSecurityToWatchlist securities={[DELISTED]} currentSecurities={[]} onAdd={vi.fn()} />)

    expect(screen.getByText('ZZZZ — Defunct Co. (inactive)')).toBeInTheDocument()
  })

  it('disables Add until a security is selected', () => {
    render(<AddSecurityToWatchlist securities={[AAPL]} currentSecurities={[]} onAdd={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
  })

  it('calls onAdd with the selected security id', () => {
    const onAdd = vi.fn()
    render(<AddSecurityToWatchlist securities={[AAPL, MSFT]} currentSecurities={[]} onAdd={onAdd} />)

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(onAdd).toHaveBeenCalledWith(2)
  })

  it('disables the select and Add button while pending, preventing duplicate submission', () => {
    const onAdd = vi.fn()
    render(<AddSecurityToWatchlist securities={[AAPL]} currentSecurities={[]} onAdd={onAdd} pending />)

    expect(screen.getByLabelText('Add security')).toBeDisabled()
    const addButton = screen.getByRole('button', { name: 'Add' })
    expect(addButton).toBeDisabled()

    fireEvent.click(addButton)
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('preserves the selection after a failed add (currentSecurities unchanged)', () => {
    const { rerender } = render(
      <AddSecurityToWatchlist securities={[AAPL, MSFT]} currentSecurities={[]} onAdd={vi.fn()} pending={false} />,
    )

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '2' } })
    // Simulate the parent re-rendering after a failed mutation: pending
    // clears, but the security was never actually added.
    rerender(<AddSecurityToWatchlist securities={[AAPL, MSFT]} currentSecurities={[]} onAdd={vi.fn()} pending={false} />)

    expect(screen.getByLabelText('Add security')).toHaveValue('2')
  })

  it('clears a stale selection once that security becomes a member (e.g. after a successful add)', () => {
    const { rerender } = render(
      <AddSecurityToWatchlist securities={[AAPL, MSFT]} currentSecurities={[]} onAdd={vi.fn()} />,
    )

    fireEvent.change(screen.getByLabelText('Add security'), { target: { value: '2' } })
    rerender(<AddSecurityToWatchlist securities={[AAPL, MSFT]} currentSecurities={[membership(MSFT)]} onAdd={vi.fn()} />)

    expect(screen.getByLabelText('Add security')).toHaveValue('')
    expect(screen.queryByText('MSFT — Microsoft Corp.')).not.toBeInTheDocument()
  })

  it('shows an empty-registry message when there are no securities at all', () => {
    render(<AddSecurityToWatchlist securities={[]} currentSecurities={[]} onAdd={vi.fn()} />)

    expect(screen.getByText('No securities are registered yet.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Add security')).not.toBeInTheDocument()
  })

  it('shows an all-added message when every registered security is already a member', () => {
    render(<AddSecurityToWatchlist securities={[AAPL, MSFT]} currentSecurities={[membership(AAPL), membership(MSFT)]} onAdd={vi.fn()} />)

    expect(screen.getByText('All registered securities are already in this watchlist.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Add security')).not.toBeInTheDocument()
  })

  it('is keyboard- and screen-reader-accessible via native select/label association', () => {
    render(<AddSecurityToWatchlist securities={[AAPL]} currentSecurities={[]} onAdd={vi.fn()} />)

    const select = screen.getByLabelText('Add security')
    expect(select.tagName).toBe('SELECT')
  })
})
