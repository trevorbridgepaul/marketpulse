import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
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
  render(<DateRangeControls {...props} />)
  return props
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
