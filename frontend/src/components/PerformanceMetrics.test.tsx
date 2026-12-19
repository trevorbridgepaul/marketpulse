import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { DailyBar } from '../api/types'
import PerformanceMetrics from './PerformanceMetrics'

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

describe('PerformanceMetrics', () => {
  it('renders nothing for an empty bars array', () => {
    const { container } = render(<PerformanceMetrics bars={[]} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('shows N/A for daily change and period return with a single bar, but still shows high/low', () => {
    render(<PerformanceMetrics bars={[makeBar({ close: '100.0000', high: '105.0000', low: '99.0000' })]} />)

    const dailyChangeValue = screen.getByText('Daily Change').nextElementSibling
    const periodReturnValue = screen.getByText('Period Return').nextElementSibling
    expect(dailyChangeValue).toHaveTextContent('N/A')
    expect(periodReturnValue).toHaveTextContent('N/A')
    expect(screen.getByText('Period High').nextElementSibling).toHaveTextContent('$105.0000')
    expect(screen.getByText('Period Low').nextElementSibling).toHaveTextContent('$99.0000')
  })

  it('shows a positive daily change and period return with a plus sign and the accent tone', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000', high: '100.0000', low: '99.0000' }),
      makeBar({ session_date: '2026-01-06', close: '101.5000', high: '102.0000', low: '100.0000' }),
    ]

    render(<PerformanceMetrics bars={bars} />)

    const dailyChangeValue = screen.getByText('Daily Change').nextElementSibling
    expect(dailyChangeValue).toHaveTextContent('+$1.5000 (+1.50%)')
    expect(dailyChangeValue).toHaveClass('performance-metrics__value--positive')

    const periodReturnValue = screen.getByText('Period Return').nextElementSibling
    expect(periodReturnValue).toHaveTextContent('+1.50%')
    expect(periodReturnValue).toHaveClass('performance-metrics__value--positive')
  })

  it('shows a negative daily change and period return with a minus sign and the danger tone', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000', high: '100.0000', low: '98.0000' }),
      makeBar({ session_date: '2026-01-06', close: '98.5000', high: '101.0000', low: '98.0000' }),
    ]

    render(<PerformanceMetrics bars={bars} />)

    const dailyChangeValue = screen.getByText('Daily Change').nextElementSibling
    expect(dailyChangeValue).toHaveTextContent('-$1.5000 (-1.50%)')
    expect(dailyChangeValue).toHaveClass('performance-metrics__value--negative')

    const periodReturnValue = screen.getByText('Period Return').nextElementSibling
    expect(periodReturnValue).toHaveTextContent('-1.50%')
    expect(periodReturnValue).toHaveClass('performance-metrics__value--negative')
  })

  it('shows an exact zero daily change and period return with neutral tone and no sign', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '100.0000' }),
    ]

    render(<PerformanceMetrics bars={bars} />)

    const dailyChangeValue = screen.getByText('Daily Change').nextElementSibling
    expect(dailyChangeValue).toHaveTextContent('$0.0000 (0.00%)')
    expect(dailyChangeValue).toHaveClass('performance-metrics__value--neutral')

    const periodReturnValue = screen.getByText('Period Return').nextElementSibling
    expect(periodReturnValue).toHaveTextContent('0.00%')
    expect(periodReturnValue).toHaveClass('performance-metrics__value--neutral')
  })

  it('keeps the negative/danger tone for a sub-cent negative change whose percentage rounds to 0.00%', () => {
    // previousClose=100.0000, latestClose=99.9999: the dollar change is a
    // genuinely negative -0.0001, but the true percent change (-0.0001%)
    // rounds to 0.00 at 2 decimals. The percent must not show a signed
    // "-0.00%" -- that would misrepresent a value that rounds to exactly
    // zero -- but the combined cell's tone still follows the (unrounded)
    // dollar amount, which is genuinely negative.
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '99.9999' }),
    ]

    render(<PerformanceMetrics bars={bars} />)

    const dailyChangeValue = screen.getByText('Daily Change').nextElementSibling
    expect(dailyChangeValue).toHaveTextContent('-$0.0001 (0.00%)')
    expect(dailyChangeValue).not.toHaveTextContent('-0.00%')
    expect(dailyChangeValue).toHaveClass('performance-metrics__value--negative')
  })

  it('keeps the positive/accent tone for a sub-cent positive change whose percentage rounds to 0.00%', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '100.0001' }),
    ]

    render(<PerformanceMetrics bars={bars} />)

    const dailyChangeValue = screen.getByText('Daily Change').nextElementSibling
    expect(dailyChangeValue).toHaveTextContent('+$0.0001 (0.00%)')
    expect(dailyChangeValue).not.toHaveTextContent('+0.00%')
    expect(dailyChangeValue).toHaveClass('performance-metrics__value--positive')
  })

  it('formats period high and low to exactly four decimal places with a dollar sign', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000', high: '110.0000', low: '95.0000' }),
      makeBar({ session_date: '2026-01-06', close: '102.0000', high: '103.0000', low: '101.0000' }),
    ]

    render(<PerformanceMetrics bars={bars} />)

    expect(screen.getByText('Period High').nextElementSibling).toHaveTextContent('$110.0000')
    expect(screen.getByText('Period Low').nextElementSibling).toHaveTextContent('$95.0000')
  })

  it('finds period high and low across many bars, not just the first or last', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000', high: '101.0000', low: '99.0000' }),
      makeBar({ session_date: '2026-01-06', close: '103.0000', high: '110.0000', low: '95.0000' }),
      makeBar({ session_date: '2026-01-07', close: '101.0000', high: '104.0000', low: '100.0000' }),
      makeBar({ session_date: '2026-01-08', close: '102.0000', high: '103.0000', low: '101.0000' }),
      makeBar({ session_date: '2026-01-09', close: '104.0000', high: '105.0000', low: '103.0000' }),
    ]

    render(<PerformanceMetrics bars={bars} />)

    expect(screen.getByText('Period High').nextElementSibling).toHaveTextContent('$110.0000')
    expect(screen.getByText('Period Low').nextElementSibling).toHaveTextContent('$95.0000')
  })

  it('does not display the latest close (already shown by BasicPriceSummary)', () => {
    const bars = [makeBar({ close: '102.0000' })]

    render(<PerformanceMetrics bars={bars} />)

    expect(screen.queryByText('Latest close')).not.toBeInTheDocument()
    expect(screen.queryByText('102.0000')).not.toBeInTheDocument()
  })

  it('notes that period return excludes dividends', () => {
    render(<PerformanceMetrics bars={[makeBar()]} />)

    expect(screen.getByText(/excluding dividends/i)).toBeInTheDocument()
  })
})
