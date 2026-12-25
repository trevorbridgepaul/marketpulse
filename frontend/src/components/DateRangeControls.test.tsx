import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import DateRangeControls from './DateRangeControls'

function renderControls(overrides: Partial<Parameters<typeof DateRangeControls>[0]> = {}) {
  const props = {
    draftStart: '2026-01-01',
    draftEnd: '2026-01-31',
    onDraftStartChange: vi.fn(),
    onDraftEndChange: vi.fn(),
    onApply: vi.fn(),
    ...overrides,
  }
  const { rerender } = render(<DateRangeControls {...props} />)
  return { ...props, rerender: (nextOverrides: Partial<Parameters<typeof DateRangeControls>[0]> = {}) =>
    rerender(<DateRangeControls {...props} {...nextOverrides} />) }
}

describe('DateRangeControls', () => {
  it('has accessible, labeled start and end date inputs', () => {
    renderControls()

    expect(screen.getByLabelText('Start date')).toHaveValue('2026-01-01')
    expect(screen.getByLabelText('End date')).toHaveValue('2026-01-31')
  })

  it('reports draft edits without applying them', () => {
    const { onDraftStartChange, onApply } = renderControls()

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-02-01' } })

    expect(onDraftStartChange).toHaveBeenCalledWith('2026-02-01')
    expect(onApply).not.toHaveBeenCalled()
  })

  it('applies the draft range only when Apply is clicked', () => {
    const { onApply } = renderControls()

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(onApply).toHaveBeenCalledWith('2026-01-01', '2026-01-31')
  })

  it('rejects a reversed range and does not call onApply', () => {
    const { onApply } = renderControls({ draftStart: '2026-01-31', draftEnd: '2026-01-01' })

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(onApply).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Start date must not be after end date.')
  })

  it('rejects an incomplete range and does not call onApply', () => {
    const { onApply } = renderControls({ draftStart: '', draftEnd: '2026-01-31' })

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(onApply).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Both a start and end date are required.')
  })

  it('disables both inputs and the Apply button when disabled', () => {
    renderControls({ disabled: true })

    expect(screen.getByLabelText('Start date')).toBeDisabled()
    expect(screen.getByLabelText('End date')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled()
  })
})

describe('DateRangeControls - presets', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // June 15, 2026 local -- an ordinary mid-month date with no month-end
    // clamping, used as the shared "today" for most of these tests.
    vi.setSystemTime(new Date(2026, 5, 15))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not render the preset row when onPresetSelect is omitted (legacy behavior)', () => {
    renderControls()

    expect(screen.queryByRole('group', { name: 'Quick date range presets' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '1M' })).not.toBeInTheDocument()
  })

  it('renders exactly the four approved presets, and never an ALL preset', () => {
    renderControls({ onPresetSelect: vi.fn() })

    const group = screen.getByRole('group', { name: 'Quick date range presets' })
    expect(screen.getByRole('button', { name: '1M' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '3M' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '6M' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '1Y' })).toBeInTheDocument()
    expect(within(group).getAllByRole('button')).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'ALL' })).not.toBeInTheDocument()
  })

  it('every preset button is a native type="button" (never submits an enclosing form)', () => {
    renderControls({ onPresetSelect: vi.fn() })

    for (const name of ['1M', '3M', '6M', '1Y']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('type', 'button')
    }
  })

  it('clicking 1M reports a range exactly one calendar month before today, via the draft setters and onPresetSelect', () => {
    const { onDraftStartChange, onDraftEndChange, onPresetSelect } = renderControls({ onPresetSelect: vi.fn() })

    fireEvent.click(screen.getByRole('button', { name: '1M' }))

    expect(onDraftStartChange).toHaveBeenCalledWith('2026-05-15')
    expect(onDraftEndChange).toHaveBeenCalledWith('2026-06-15')
    expect(onPresetSelect).toHaveBeenCalledWith('1M', '2026-05-15', '2026-06-15')
  })

  it('clicking 3M reports the correct range', () => {
    const { onPresetSelect } = renderControls({ onPresetSelect: vi.fn() })

    fireEvent.click(screen.getByRole('button', { name: '3M' }))

    expect(onPresetSelect).toHaveBeenCalledWith('3M', '2026-03-15', '2026-06-15')
  })

  it('clicking 6M reports the correct range', () => {
    const { onPresetSelect } = renderControls({ onPresetSelect: vi.fn() })

    fireEvent.click(screen.getByRole('button', { name: '6M' }))

    expect(onPresetSelect).toHaveBeenCalledWith('6M', '2025-12-15', '2026-06-15')
  })

  it('clicking 1Y reports the correct range', () => {
    const { onPresetSelect } = renderControls({ onPresetSelect: vi.fn() })

    fireEvent.click(screen.getByRole('button', { name: '1Y' }))

    expect(onPresetSelect).toHaveBeenCalledWith('1Y', '2025-06-15', '2026-06-15')
  })

  it('uses calendar-month arithmetic, not fixed 30-day arithmetic, including end-of-month clamping', () => {
    vi.setSystemTime(new Date(2026, 2, 31)) // March 31, 2026 (not a leap year)
    const { onPresetSelect } = renderControls({ onPresetSelect: vi.fn() })

    fireEvent.click(screen.getByRole('button', { name: '1M' }))

    // A fixed 30-day subtraction would land on March 1; calendar-month
    // arithmetic with end-of-month clamping lands on February 28.
    expect(onPresetSelect).toHaveBeenCalledWith('1M', '2026-02-28', '2026-03-31')
  })

  it('never calls onApply when a preset is clicked -- a preset click is never a duplicate Apply', () => {
    const { onApply } = renderControls({ onPresetSelect: vi.fn() })

    fireEvent.click(screen.getByRole('button', { name: '1M' }))

    expect(onApply).not.toHaveBeenCalled()
  })

  it('marks a preset as pressed once the caller echoes its computed range back as the draft', () => {
    const { rerender } = renderControls({ onPresetSelect: vi.fn() })

    expect(screen.getByRole('button', { name: '1M' })).toHaveAttribute('aria-pressed', 'false')

    rerender({ draftStart: '2026-05-15', draftEnd: '2026-06-15' })

    expect(screen.getByRole('button', { name: '1M' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '3M' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('clears the active-preset indication once the start date is edited away from the preset range', () => {
    const { rerender } = renderControls({
      onPresetSelect: vi.fn(),
      draftStart: '2026-05-15',
      draftEnd: '2026-06-15',
    })
    expect(screen.getByRole('button', { name: '1M' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-04-01' } })
    rerender({ draftStart: '2026-04-01', draftEnd: '2026-06-15' })

    expect(screen.getByRole('button', { name: '1M' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: '3M' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: '6M' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: '1Y' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('clears the active-preset indication once the end date is edited away from the preset range', () => {
    const { rerender } = renderControls({
      onPresetSelect: vi.fn(),
      draftStart: '2026-05-15',
      draftEnd: '2026-06-15',
    })
    expect(screen.getByRole('button', { name: '1M' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-06-20' } })
    rerender({ draftStart: '2026-05-15', draftEnd: '2026-06-20' })

    expect(screen.getByRole('button', { name: '1M' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('still applies the custom draft range via Apply, unaffected by the preset row being present', () => {
    const { onApply } = renderControls({ onPresetSelect: vi.fn() })

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(onApply).toHaveBeenCalledWith('2026-01-01', '2026-01-31')
  })

  it('still shows validation errors when the preset row is present', () => {
    const { onApply } = renderControls({
      onPresetSelect: vi.fn(),
      draftStart: '2026-01-31',
      draftEnd: '2026-01-01',
    })

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    expect(onApply).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Start date must not be after end date.')
  })
})
