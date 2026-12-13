import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import AppShell from './AppShell'

describe('AppShell', () => {
  it('renders the MarketPulse brand and the Markets section label', () => {
    render(<AppShell>content</AppShell>)

    expect(screen.getByText('MarketPulse')).toBeInTheDocument()
    expect(screen.getByText('Markets')).toBeInTheDocument()
  })

  it('renders its children inside the main content area', () => {
    render(
      <AppShell>
        <p>dashboard content</p>
      </AppShell>,
    )

    expect(screen.getByRole('main')).toContainElement(screen.getByText('dashboard content'))
  })
})
