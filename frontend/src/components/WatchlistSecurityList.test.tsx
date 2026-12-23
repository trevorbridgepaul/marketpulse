import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Security, WatchlistSecurityMembership } from '../api/types'
import WatchlistSecurityList from './WatchlistSecurityList'

const AAPL: Security = { id: 1, symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', is_active: true }
const MSFT: Security = { id: 2, symbol: 'MSFT', name: 'Microsoft Corp.', exchange: 'NASDAQ', is_active: true }
const DELISTED: Security = { id: 3, symbol: 'ZZZZ', name: 'Defunct Co.', exchange: 'NASDAQ', is_active: false }

function membership(security: Security, added_at = '2026-01-01T00:00:00+00:00'): WatchlistSecurityMembership {
  return { security, added_at }
}

describe('WatchlistSecurityList', () => {
  it('renders memberships in the order given, with symbol and name', () => {
    render(<WatchlistSecurityList securities={[membership(MSFT), membership(AAPL)]} onRemove={vi.fn()} />)

    const items = screen.getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('MSFT — Microsoft Corp.')
    expect(items[1]).toHaveTextContent('AAPL — Apple Inc.')
  })

  it('marks an inactive security clearly, without implying it was removed', () => {
    render(<WatchlistSecurityList securities={[membership(DELISTED)]} onRemove={vi.fn()} />)

    expect(screen.getByText('ZZZZ — Defunct Co. (inactive)')).toBeInTheDocument()
  })

  it('shows an empty-state message via the shared DataStatus pattern when there are no members', () => {
    render(<WatchlistSecurityList securities={[]} onRemove={vi.fn()} />)

    expect(screen.getByRole('status')).toHaveTextContent('This watchlist has no securities yet.')
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
  })

  it('requires a two-step confirmation before calling onRemove', () => {
    const onRemove = vi.fn()
    render(<WatchlistSecurityList securities={[membership(AAPL)]} onRemove={onRemove} />)

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    expect(onRemove).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' }))
    expect(onRemove).toHaveBeenCalledWith(1)
  })

  it('allows canceling the confirmation step without calling onRemove', () => {
    const onRemove = vi.fn()
    render(<WatchlistSecurityList securities={[membership(AAPL)]} onRemove={onRemove} />)

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel removing AAPL' }))

    expect(onRemove).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Confirm removing/ })).not.toBeInTheDocument()
  })

  it('confirming one row does not open confirmation on another row', () => {
    render(<WatchlistSecurityList securities={[membership(AAPL), membership(MSFT)]} onRemove={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' }))

    expect(screen.getByRole('button', { name: 'Confirm removing AAPL from this watchlist' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' })).toBeInTheDocument()
  })

  it('shows a disabled, non-confirmable pending state for the row being removed', () => {
    render(
      <WatchlistSecurityList
        securities={[membership(AAPL)]}
        onRemove={vi.fn()}
        pendingRemovalSecurityId={1}
      />,
    )

    const pendingButton = screen.getByRole('button', { name: 'Removing…' })
    expect(pendingButton).toBeDisabled()
    expect(screen.queryByRole('button', { name: /Remove AAPL/ })).not.toBeInTheDocument()
  })

  it('does not block removing a different row while one row is pending', () => {
    const onRemove = vi.fn()
    render(
      <WatchlistSecurityList
        securities={[membership(AAPL), membership(MSFT)]}
        onRemove={onRemove}
        pendingRemovalSecurityId={1}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing MSFT from this watchlist' }))

    expect(onRemove).toHaveBeenCalledWith(2)
  })

  it('collapses back to the base Remove state after a failed removal (pending cleared, membership unchanged)', () => {
    const { rerender } = render(
      <WatchlistSecurityList securities={[membership(AAPL)]} onRemove={vi.fn()} pendingRemovalSecurityId={1} />,
    )

    rerender(<WatchlistSecurityList securities={[membership(AAPL)]} onRemove={vi.fn()} pendingRemovalSecurityId={null} />)

    expect(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' })).toBeInTheDocument()
  })

  describe('membershipBusy', () => {
    it('disables a different row while membershipBusy is true, without calling onRemove', () => {
      const onRemove = vi.fn()
      render(
        <WatchlistSecurityList
          securities={[membership(AAPL), membership(MSFT)]}
          onRemove={onRemove}
          pendingRemovalSecurityId={1}
          membershipBusy
        />,
      )

      const msftButton = screen.getByRole('button', { name: 'Remove MSFT from this watchlist' })
      expect(msftButton).toBeDisabled()

      fireEvent.click(msftButton)
      expect(onRemove).not.toHaveBeenCalled()
    })

    it('still shows the actively-pending row as "Removing…", not as a disabled Remove button', () => {
      render(
        <WatchlistSecurityList
          securities={[membership(AAPL), membership(MSFT)]}
          onRemove={vi.fn()}
          pendingRemovalSecurityId={1}
          membershipBusy
        />,
      )

      expect(screen.getByRole('button', { name: 'Removing…' })).toBeDisabled()
      expect(screen.queryByRole('button', { name: 'Remove AAPL from this watchlist' })).not.toBeInTheDocument()
    })

    it('disables every row when busy due to an operation elsewhere (e.g. an add), with no row pending removal', () => {
      render(
        <WatchlistSecurityList
          securities={[membership(AAPL), membership(MSFT)]}
          onRemove={vi.fn()}
          pendingRemovalSecurityId={null}
          membershipBusy
        />,
      )

      expect(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' })).toBeDisabled()
    })

    it('still allows cancelling an already-open confirmation while busy, since cancelling never calls the API', () => {
      const onRemove = vi.fn()
      const { rerender } = render(
        <WatchlistSecurityList securities={[membership(AAPL), membership(MSFT)]} onRemove={onRemove} />,
      )

      fireEvent.click(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' }))
      expect(screen.getByRole('button', { name: 'Confirm removing MSFT from this watchlist' })).toBeInTheDocument()

      // Busy now flips true (e.g. AAPL's removal started in the meantime).
      rerender(
        <WatchlistSecurityList
          securities={[membership(AAPL), membership(MSFT)]}
          onRemove={onRemove}
          pendingRemovalSecurityId={1}
          membershipBusy
        />,
      )

      const cancelButton = screen.getByRole('button', { name: 'Cancel removing MSFT' })
      expect(cancelButton).not.toBeDisabled()
      fireEvent.click(cancelButton)

      expect(onRemove).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' })).toBeDisabled()
    })

    it('re-enables every row once membershipBusy clears', () => {
      const { rerender } = render(
        <WatchlistSecurityList
          securities={[membership(AAPL), membership(MSFT)]}
          onRemove={vi.fn()}
          pendingRemovalSecurityId={1}
          membershipBusy
        />,
      )

      rerender(
        <WatchlistSecurityList
          securities={[membership(AAPL), membership(MSFT)]}
          onRemove={vi.fn()}
          pendingRemovalSecurityId={null}
          membershipBusy={false}
        />,
      )

      expect(screen.getByRole('button', { name: 'Remove AAPL from this watchlist' })).not.toBeDisabled()
      expect(screen.getByRole('button', { name: 'Remove MSFT from this watchlist' })).not.toBeDisabled()
    })
  })
})
