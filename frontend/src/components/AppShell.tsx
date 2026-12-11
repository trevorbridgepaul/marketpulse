import type { ReactNode } from 'react'

interface AppShellProps {
  children: ReactNode
}

function AppShell({ children }: AppShellProps) {
  return (
    <div className="app-shell">
      <header className="app-shell__header">
        <span className="app-shell__brand">MarketPulse</span>
        <span className="app-shell__section">Markets</span>
      </header>
      <main className="app-shell__content">{children}</main>
    </div>
  )
}

export default AppShell
