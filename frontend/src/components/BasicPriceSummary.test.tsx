import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { DailyBar, Security } from '../api/types'
import BasicPriceSummary from './BasicPriceSummary'

const AAPL: Security = { id: 1, symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', is_active: true }

function makeBar(overrides: Partial<DailyBar> = {}): DailyBar {
  return {
    session_date: '2026-01-05',
    open: '100.0000',
    high: '105.0000',
    low: '99.0000',
    close: '102.0000',
    volume: 1_000_000,
    data_provider: 'alpaca',
    feed: 'iex',
    ...overrides,
  }
}

describe('BasicPriceSummary', () => {
  it('always shows the symbol, name, and exchange', () => {
    render(<BasicPriceSummary security={AAPL} bars={[]} />)

    expect(screen.getByText('AAPL')).toBeInTheDocument()
    expect(screen.getByText('Apple Inc.')).toBeInTheDocument()
    expect(screen.getByText('NASDAQ')).toBeInTheDocument()
  })

  it('does not show bar-derived fields when there are no bars', () => {
    render(<BasicPriceSummary security={AAPL} bars={[]} />)

    expect(screen.queryByText('Most recent session')).not.toBeInTheDocument()
    expect(screen.queryByText(/Provider \/ feed/)).not.toBeInTheDocument()
    expect(screen.getByText('0')).toBeInTheDocument() // bars returned
  })

  it('shows the most recent (last) bar, not the first, when several are present', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '101.0000' }),
      makeBar({ session_date: '2026-01-07', close: '102.5000' }),
    ]
    render(<BasicPriceSummary security={AAPL} bars={bars} />)

    expect(screen.getByText('2026-01-07')).toBeInTheDocument()
    expect(screen.getByText('$102.5000')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  it('preserves a Decimal price string exactly, down to a sub-cent value', () => {
    render(<BasicPriceSummary security={AAPL} bars={[makeBar({ close: '0.0001' })]} />)

    expect(screen.getByText('$0.0001')).toBeInTheDocument()
  })

  it('shows provider and feed only when bars are present', () => {
    render(<BasicPriceSummary security={AAPL} bars={[makeBar({ data_provider: 'alpaca', feed: 'iex' })]} />)

    expect(screen.getByText('alpaca / iex')).toBeInTheDocument()
  })
})
