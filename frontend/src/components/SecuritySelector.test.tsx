import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Security } from '../api/types'
import SecuritySelector from './SecuritySelector'

const AAPL: Security = { id: 1, symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', is_active: true }
const MSFT: Security = { id: 2, symbol: 'MSFT', name: 'Microsoft Corp.', exchange: 'NASDAQ', is_active: true }
const DELISTED: Security = { id: 3, symbol: 'ZZZZ', name: 'Defunct Co.', exchange: 'NASDAQ', is_active: false }

describe('SecuritySelector', () => {
  it('renders securities in the order given, with symbol and name', () => {
    render(<SecuritySelector securities={[AAPL, MSFT]} selectedSymbol="AAPL" onSelect={vi.fn()} />)

    const select = screen.getByLabelText('Security')
    const options = Array.from(select.querySelectorAll('option')).map((option) => option.textContent)
    expect(options).toEqual(['AAPL — Apple Inc.', 'MSFT — Microsoft Corp.'])
  })

  it('lists inactive securities with an (inactive) suffix rather than hiding them', () => {
    render(<SecuritySelector securities={[DELISTED]} selectedSymbol={null} onSelect={vi.fn()} />)

    expect(screen.getByText('ZZZZ — Defunct Co. (inactive)')).toBeInTheDocument()
  })

  it('shows a disabled placeholder option when nothing is selected yet', () => {
    render(<SecuritySelector securities={[AAPL]} selectedSymbol={null} onSelect={vi.fn()} />)

    expect(screen.getByRole('option', { name: 'Select a security' })).toBeDisabled()
  })

  it('calls onSelect with the chosen symbol', () => {
    const onSelect = vi.fn()
    render(<SecuritySelector securities={[AAPL, MSFT]} selectedSymbol="AAPL" onSelect={onSelect} />)

    fireEvent.change(screen.getByLabelText('Security'), { target: { value: 'MSFT' } })

    expect(onSelect).toHaveBeenCalledWith('MSFT')
  })

  it('is disabled when there are no securities', () => {
    render(<SecuritySelector securities={[]} selectedSymbol={null} onSelect={vi.fn()} />)

    expect(screen.getByLabelText('Security')).toBeDisabled()
  })

  it('is disabled when explicitly asked to be, even with securities present', () => {
    render(<SecuritySelector securities={[AAPL]} selectedSymbol="AAPL" disabled onSelect={vi.fn()} />)

    expect(screen.getByLabelText('Security')).toBeDisabled()
  })
})
