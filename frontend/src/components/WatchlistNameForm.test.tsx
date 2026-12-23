import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import WatchlistNameForm from './WatchlistNameForm'

describe('WatchlistNameForm - create mode', () => {
  it('has an accessible, mode-specific labeled input, starting blank', () => {
    render(<WatchlistNameForm mode="create" onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('Watchlist name')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Create watchlist' })).toBeInTheDocument()
  })

  it('submits the trimmed name on button click', () => {
    const onSubmit = vi.fn()
    render(<WatchlistNameForm mode="create" onSubmit={onSubmit} />)

    fireEvent.change(screen.getByLabelText('Watchlist name'), { target: { value: '  Tech  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create watchlist' }))

    expect(onSubmit).toHaveBeenCalledWith('Tech')
  })

  it('submits on Enter within the input, via native form submission', () => {
    const onSubmit = vi.fn()
    render(<WatchlistNameForm mode="create" onSubmit={onSubmit} />)

    const input = screen.getByLabelText('Watchlist name')
    fireEvent.change(input, { target: { value: 'Tech' } })
    fireEvent.submit(input.closest('form')!)

    expect(onSubmit).toHaveBeenCalledWith('Tech')
  })

  it('rejects a blank name without calling onSubmit', () => {
    const onSubmit = vi.fn()
    render(<WatchlistNameForm mode="create" onSubmit={onSubmit} />)

    fireEvent.click(screen.getByRole('button', { name: 'Create watchlist' }))

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Name must not be blank.')
  })

  it('rejects a whitespace-only name without calling onSubmit', () => {
    const onSubmit = vi.fn()
    render(<WatchlistNameForm mode="create" onSubmit={onSubmit} />)

    fireEvent.change(screen.getByLabelText('Watchlist name'), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create watchlist' }))

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Name must not be blank.')
  })

  it('preserves the draft after a rejected blank submission', () => {
    render(<WatchlistNameForm mode="create" onSubmit={vi.fn()} />)

    fireEvent.change(screen.getByLabelText('Watchlist name'), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create watchlist' }))

    expect(screen.getByLabelText('Watchlist name')).toHaveValue('   ')
  })

  it('preserves the draft after a server-reported failure (parent-owned error + pending=false)', () => {
    const { rerender } = render(<WatchlistNameForm mode="create" onSubmit={vi.fn()} pending={false} />)

    fireEvent.change(screen.getByLabelText('Watchlist name'), { target: { value: 'Tech' } })
    rerender(
      <WatchlistNameForm
        mode="create"
        onSubmit={vi.fn()}
        pending={false}
        error="A watchlist named 'Tech' already exists"
      />,
    )

    expect(screen.getByLabelText('Watchlist name')).toHaveValue('Tech')
    expect(screen.getByRole('alert')).toHaveTextContent("A watchlist named 'Tech' already exists")
  })

  it('disables the input and submit button while pending, preventing duplicate submission', () => {
    const onSubmit = vi.fn()
    render(<WatchlistNameForm mode="create" onSubmit={onSubmit} pending />)

    expect(screen.getByLabelText('Watchlist name')).toBeDisabled()
    const submitButton = screen.getByRole('button', { name: 'Create watchlist' })
    expect(submitButton).toBeDisabled()

    fireEvent.click(submitButton)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('renders no Cancel control when onCancel is not provided', () => {
    render(<WatchlistNameForm mode="create" onSubmit={vi.fn()} />)

    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
  })
})

describe('WatchlistNameForm - rename mode', () => {
  it('seeds the draft from initialName with mode-specific labeling', () => {
    render(<WatchlistNameForm mode="rename" initialName="Tech" onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('Rename watchlist')).toHaveValue('Tech')
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
  })

  it('submits a trimmed, changed name', () => {
    const onSubmit = vi.fn()
    render(<WatchlistNameForm mode="rename" initialName="Tech" onSubmit={onSubmit} />)

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: '  Tech Stocks  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(onSubmit).toHaveBeenCalledWith('Tech Stocks')
  })

  it('does not call onSubmit when the trimmed draft is unchanged from initialName', () => {
    const onSubmit = vi.fn()
    render(<WatchlistNameForm mode="rename" initialName="Tech" onSubmit={onSubmit} />)

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: '  Tech  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('cancel reverts the draft to initialName and calls onCancel, without submitting', () => {
    const onSubmit = vi.fn()
    const onCancel = vi.fn()
    render(<WatchlistNameForm mode="rename" initialName="Tech" onSubmit={onSubmit} onCancel={onCancel} />)

    fireEvent.change(screen.getByLabelText('Rename watchlist'), { target: { value: 'Something Else' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByLabelText('Rename watchlist')).toHaveValue('Tech')
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('disables Cancel while pending', () => {
    render(<WatchlistNameForm mode="rename" initialName="Tech" onSubmit={vi.fn()} onCancel={vi.fn()} pending />)

    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  })

  it('surfaces a 409 conflict passed in as the error prop', () => {
    render(
      <WatchlistNameForm
        mode="rename"
        initialName="Tech"
        onSubmit={vi.fn()}
        error="A watchlist named 'Growth' already exists"
      />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent("A watchlist named 'Growth' already exists")
  })
})
