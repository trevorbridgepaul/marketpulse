import type { ReactNode } from 'react'

export type AppView = 'dashboard' | 'compare' | 'watchlists'

interface AppShellProps {
  children: ReactNode
  activeView: AppView
  onNavigate: (view: AppView) => void
}

const NAV_ITEMS: Array<{ view: AppView; label: string }> = [
  { view: 'dashboard', label: 'Dashboard' },
  { view: 'compare', label: 'Compare' },
  { view: 'watchlists', label: 'Watchlists' },
]

function AppShell({ children, activeView, onNavigate }: AppShellProps) {
  return (
    <div className="app-shell">
      <header className="app-shell__header">
        <span className="app-shell__brand">MarketPulse</span>
        <span className="app-shell__section">Markets</span>
        <nav className="app-shell__nav" aria-label="Primary">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.view}
              type="button"
              className="app-shell__nav-button"
              aria-current={activeView === item.view ? 'page' : undefined}
              onClick={() => onNavigate(item.view)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>
      <main className="app-shell__content">{children}</main>
    </div>
  )
}

export default AppShell
