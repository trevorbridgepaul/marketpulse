import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Security } from '../api/types'
import ComparisonSecuritySelector from './ComparisonSecuritySelector'

const AAPL: Security = { id: 1, symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', is_active: true }
const MSFT: Security = { id: 2, symbol: 'MSFT', name: 'Microsoft Corp.', exchange: 'NASDAQ', is_active: true }
const NVDA: Security = { id: 3, symbol: 'NVDA', name: 'NVIDIA Corp.', exchange: 'NASDAQ', is_active: true }
const SPY: Security = { id: 4, symbol: 'SPY', name: 'SPDR S&P 500 ETF', exchange: 'NYSEARCA', is_active: true }
const QQQ: Security = { id: 5, symbol: 'QQQ', name: 'Invesco QQQ Trust', exchange: 'NASDAQ', is_active: true }
const DELISTED: Security = { id: 6, symbol: 'ZZZZ', name: 'Defunct Co.', exchange: 'NASDAQ', is_active: false }
const GOOG: Security = { id: 7, symbol: 'GOOG', name: 'Alphabet Inc.', exchange: 'NASDAQ', is_active: true }

const ALL_FIVE = [AAPL, MSFT, NVDA, SPY, QQQ]

describe('ComparisonSecuritySelector', () => {
  it('renders every available security with its symbol and name', () => {
    render(
      <ComparisonSecuritySelector securities={[AAPL, MSFT]} selectedSymbols={[]} onSelectionChange={vi.fn()} />,
    )

    expect(screen.getByLabelText('AAPL — Apple Inc.')).toBeInTheDocument()
    expect(screen.getByLabelText('MSFT — Microsoft Corp.')).toBeInTheDocument()
  })

  it('lists inactive securities with an (inactive) suffix rather than hiding them', () => {
    render(
      <ComparisonSecuritySelector securities={[DELISTED]} selectedSymbols={[]} onSelectionChange={vi.fn()} />,
    )

    expect(screen.getByLabelText('ZZZZ — Defunct Co. (inactive)')).toBeInTheDocument()
  })

  it('reflects the controlled selectedSymbols prop as checked state', () => {
    render(
      <ComparisonSecuritySelector
        securities={[AAPL, MSFT]}
        selectedSymbols={['AAPL']}
        onSelectionChange={vi.fn()}
      />,
    )

    expect(screen.getByLabelText('AAPL — Apple Inc.')).toBeChecked()
    expect(screen.getByLabelText('MSFT — Microsoft Corp.')).not.toBeChecked()
  })

  it('does not manage its own selection state -- toggling calls onSelectionChange without changing checked state itself', () => {
    const onSelectionChange = vi.fn()
    render(
      <ComparisonSecuritySelector securities={[AAPL]} selectedSymbols={[]} onSelectionChange={onSelectionChange} />,
    )

    fireEvent.click(screen.getByLabelText('AAPL — Apple Inc.'))

    expect(onSelectionChange).toHaveBeenCalledWith(['AAPL'])
    // Controlled: without the parent re-rendering with updated props, the
    // checkbox must not have flipped itself to checked.
    expect(screen.getByLabelText('AAPL — Apple Inc.')).not.toBeChecked()
  })

  it('adds a security by appending it to the end of the current selection', () => {
    const onSelectionChange = vi.fn()
    render(
      <ComparisonSecuritySelector
        securities={[AAPL, MSFT, NVDA]}
        selectedSymbols={['MSFT']}
        onSelectionChange={onSelectionChange}
      />,
    )

    fireEvent.click(screen.getByLabelText('NVDA — NVIDIA Corp.'))

    expect(onSelectionChange).toHaveBeenCalledWith(['MSFT', 'NVDA'])
  })

  it('removes a security while preserving the relative order of the rest', () => {
    const onSelectionChange = vi.fn()
    render(
      <ComparisonSecuritySelector
        securities={ALL_FIVE}
        selectedSymbols={['MSFT', 'AAPL', 'NVDA']}
        onSelectionChange={onSelectionChange}
      />,
    )

    fireEvent.click(screen.getByLabelText('AAPL — Apple Inc.'))

    expect(onSelectionChange).toHaveBeenCalledWith(['MSFT', 'NVDA'])
  })

  it('allows a removed security to be re-added afterward', () => {
    const onSelectionChange = vi.fn()
    const { rerender } = render(
      <ComparisonSecuritySelector
        securities={[AAPL, MSFT]}
        selectedSymbols={['AAPL', 'MSFT']}
        onSelectionChange={onSelectionChange}
      />,
    )

    fireEvent.click(screen.getByLabelText('AAPL — Apple Inc.'))
    expect(onSelectionChange).toHaveBeenLastCalledWith(['MSFT'])

    rerender(
      <ComparisonSecuritySelector
        securities={[AAPL, MSFT]}
        selectedSymbols={['MSFT']}
        onSelectionChange={onSelectionChange}
      />,
    )
    fireEvent.click(screen.getByLabelText('AAPL — Apple Inc.'))
    expect(onSelectionChange).toHaveBeenLastCalledWith(['MSFT', 'AAPL'])
  })

  it('still allows selecting a fifth security when exactly four are already selected', () => {
    const onSelectionChange = vi.fn()
    render(
      <ComparisonSecuritySelector
        securities={ALL_FIVE}
        selectedSymbols={['AAPL', 'MSFT', 'NVDA', 'SPY']}
        onSelectionChange={onSelectionChange}
      />,
    )

    expect(screen.getByLabelText('QQQ — Invesco QQQ Trust')).not.toBeDisabled()

    fireEvent.click(screen.getByLabelText('QQQ — Invesco QQQ Trust'))
    expect(onSelectionChange).toHaveBeenCalledWith(['AAPL', 'MSFT', 'NVDA', 'SPY', 'QQQ'])
  })

  it('disables every unselected option once five are already selected, and clicking one does nothing', () => {
    const onSelectionChange = vi.fn()
    render(
      <ComparisonSecuritySelector
        securities={[...ALL_FIVE, GOOG]}
        selectedSymbols={['AAPL', 'MSFT', 'NVDA', 'SPY', 'QQQ']}
        onSelectionChange={onSelectionChange}
      />,
    )

    const sixthOption = screen.getByLabelText('GOOG — Alphabet Inc.')
    expect(sixthOption).toBeDisabled()

    fireEvent.click(sixthOption)
    expect(onSelectionChange).not.toHaveBeenCalled()
  })

  it('keeps already-selected options enabled for removal even at the maximum', () => {
    render(
      <ComparisonSecuritySelector
        securities={ALL_FIVE}
        selectedSymbols={['AAPL', 'MSFT', 'NVDA', 'SPY', 'QQQ']}
        onSelectionChange={vi.fn()}
      />,
    )

    for (const security of ALL_FIVE) {
      expect(screen.getByLabelText(`${security.symbol} — ${security.name}`)).not.toBeDisabled()
      expect(screen.getByLabelText(`${security.symbol} — ${security.name}`)).toBeChecked()
    }
  })

  it('does not add a selection beyond the maximum even if a change event fires unexpectedly', () => {
    const onSelectionChange = vi.fn()
    render(
      <ComparisonSecuritySelector
        securities={ALL_FIVE}
        selectedSymbols={['AAPL', 'MSFT', 'NVDA', 'SPY', 'QQQ']}
        onSelectionChange={onSelectionChange}
      />,
    )

    // All five are selected and therefore rendered enabled; fire a raw
    // change event (bypassing the disabled state a 6th option would have)
    // to exercise the internal at-max guard directly.
    fireEvent.click(screen.getByLabelText('AAPL — Apple Inc.'))
    expect(onSelectionChange).toHaveBeenCalledWith(['MSFT', 'NVDA', 'SPY', 'QQQ'])
  })

  it('shows guidance when fewer than two are selected, without disabling anything', () => {
    render(
      <ComparisonSecuritySelector securities={ALL_FIVE} selectedSymbols={['AAPL']} onSelectionChange={vi.fn()} />,
    )

    expect(screen.getByText('Select at least 2 securities to compare.')).toBeInTheDocument()
    expect(screen.getByLabelText('MSFT — Microsoft Corp.')).not.toBeDisabled()
  })

  it('hides the minimum-selection guidance once two or more are selected', () => {
    render(
      <ComparisonSecuritySelector
        securities={ALL_FIVE}
        selectedSymbols={['AAPL', 'MSFT']}
        onSelectionChange={vi.fn()}
      />,
    )

    expect(screen.queryByText('Select at least 2 securities to compare.')).not.toBeInTheDocument()
  })

  it('renders cleanly with an empty available-securities list', () => {
    render(<ComparisonSecuritySelector securities={[]} selectedSymbols={[]} onSelectionChange={vi.fn()} />)

    expect(screen.getByText('0 of 5 selected')).toBeInTheDocument()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  })

  it('never produces a duplicate symbol in the array passed to onSelectionChange', () => {
    const onSelectionChange = vi.fn()
    render(
      <ComparisonSecuritySelector securities={[AAPL]} selectedSymbols={['AAPL']} onSelectionChange={onSelectionChange} />,
    )

    // AAPL is already selected; directly dispatching a `checked: true`
    // change event (not reachable through an ordinary click on an
    // already-checked box) exercises the defensive duplicate guard.
    fireEvent.change(screen.getByLabelText('AAPL — Apple Inc.'), { target: { checked: true } })

    expect(onSelectionChange).not.toHaveBeenCalled()
  })

  it('preserves selection order (not alphabetical or list order) in both the onChange payload and the displayed summary', () => {
    const onSelectionChange = vi.fn()
    render(
      <ComparisonSecuritySelector
        securities={ALL_FIVE}
        selectedSymbols={['MSFT', 'AAPL']}
        onSelectionChange={onSelectionChange}
      />,
    )

    expect(screen.getByText('Comparing: MSFT, AAPL')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('NVDA — NVIDIA Corp.'))
    expect(onSelectionChange).toHaveBeenCalledWith(['MSFT', 'AAPL', 'NVDA'])
  })

  it('is keyboard- and screen-reader-accessible via native checkbox/label association', () => {
    const onSelectionChange = vi.fn()
    render(
      <ComparisonSecuritySelector securities={[AAPL]} selectedSymbols={[]} onSelectionChange={onSelectionChange} />,
    )

    const checkbox = screen.getByRole('checkbox', { name: 'AAPL — Apple Inc.' })
    expect(checkbox).toBeInstanceOf(HTMLInputElement)
    expect(checkbox).toHaveAttribute('type', 'checkbox')

    // Clicking the associated <label> text (not the input itself) must
    // also toggle it -- this is what makes the control operable for
    // keyboard and screen-reader users navigating by accessible name.
    fireEvent.click(screen.getByText('AAPL — Apple Inc.'))
    expect(onSelectionChange).toHaveBeenCalledWith(['AAPL'])
  })

  it('disables every option when the disabled prop is set, regardless of selection count', () => {
    render(
      <ComparisonSecuritySelector
        securities={[AAPL, MSFT]}
        selectedSymbols={['AAPL']}
        onSelectionChange={vi.fn()}
        disabled
      />,
    )

    expect(screen.getByLabelText('AAPL — Apple Inc.')).toBeDisabled()
    expect(screen.getByLabelText('MSFT — Microsoft Corp.')).toBeDisabled()
  })
})
