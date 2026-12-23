import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import AppShell from './AppShell'

describe('AppShell', () => {
  it('renders the MarketPulse brand and the Markets section label', () => {
    render(
      <AppShell activeView="dashboard" onNavigate={vi.fn()}>
        content
      </AppShell>,
    )

    expect(screen.getByText('MarketPulse')).toBeInTheDocument()
    expect(screen.getByText('Markets')).toBeInTheDocument()
  })

  it('renders its children inside the main content area', () => {
    render(
      <AppShell activeView="dashboard" onNavigate={vi.fn()}>
        <p>dashboard content</p>
      </AppShell>,
    )

    expect(screen.getByRole('main')).toContainElement(screen.getByText('dashboard content'))
  })

  it('renders Dashboard, Compare, and Watchlists as real, labeled nav buttons', () => {
    render(
      <AppShell activeView="dashboard" onNavigate={vi.fn()}>
        content
      </AppShell>,
    )

    expect(screen.getByRole('button', { name: 'Dashboard' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Compare' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Watchlists' })).toBeInTheDocument()
  })

  it('marks the active view with aria-current="page" and leaves the others unmarked', () => {
    render(
      <AppShell activeView="compare" onNavigate={vi.fn()}>
        content
      </AppShell>,
    )

    expect(screen.getByRole('button', { name: 'Compare' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Dashboard' })).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('button', { name: 'Watchlists' })).not.toHaveAttribute('aria-current')
  })

  it('marks Watchlists as the active view when selected', () => {
    render(
      <AppShell activeView="watchlists" onNavigate={vi.fn()}>
        content
      </AppShell>,
    )

    expect(screen.getByRole('button', { name: 'Watchlists' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Dashboard' })).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('button', { name: 'Compare' })).not.toHaveAttribute('aria-current')
  })

  it('calls onNavigate with the clicked view', () => {
    const onNavigate = vi.fn()
    render(
      <AppShell activeView="dashboard" onNavigate={onNavigate}>
        content
      </AppShell>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    expect(onNavigate).toHaveBeenCalledWith('compare')

    fireEvent.click(screen.getByRole('button', { name: 'Watchlists' }))
    expect(onNavigate).toHaveBeenCalledWith('watchlists')
  })

  it('exposes exactly three nav buttons', () => {
    render(
      <AppShell activeView="dashboard" onNavigate={vi.fn()}>
        content
      </AppShell>,
    )

    expect(screen.getAllByRole('button')).toHaveLength(3)
  })
})
