import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import DataStatus from './DataStatus'

describe('DataStatus', () => {
  it('renders a loading message with a polite, non-alarming live region', () => {
    render(<DataStatus state="loading" message="Loading registered securities…" />)

    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Loading registered securities…')
    expect(status).toHaveAttribute('aria-live', 'polite')
  })

  it('renders an empty-state message', () => {
    render(<DataStatus state="empty" message="No securities are registered yet." />)

    expect(screen.getByRole('status')).toHaveTextContent('No securities are registered yet.')
  })

  it('renders an error message as an assertive alert', () => {
    render(<DataStatus state="error" message="Unable to load registered securities." />)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Unable to load registered securities.')
    expect(alert).toHaveAttribute('aria-live', 'assertive')
  })
})
