import { useReducer } from 'react'
import AppShell from './components/AppShell'
import DashboardPage from './pages/DashboardPage'
import ComparisonPage from './pages/ComparisonPage'
import WatchlistsPage from './pages/WatchlistsPage'
import { INITIAL_NAVIGATION_STATE, navigationReducer } from './lib/navigation'
import './App.css'

function App() {
  // Owned here, not in AppShell: this is the smallest common ancestor of
  // the nav control and the three pages it switches between. Only one
  // page is ever rendered at a time, so switching views unmounts the
  // outgoing page -- its component state (selections, draft dates, etc.)
  // is intentionally not preserved across a switch; it simply remounts
  // fresh, the same as a full reload of that view, rather than adding a
  // state-persistence layer for it. `handoff` is the one deliberate
  // exception: a one-shot initial-selection payload for the page about
  // to mount, never a form of persisted selection state -- see
  // lib/navigation.ts for the full rationale.
  const [{ activeView, handoff }, dispatch] = useReducer(navigationReducer, INITIAL_NAVIGATION_STATE)

  // Narrowed explicitly (not via `handoff?.view === ...`) so each page
  // only ever receives the field shape it actually declared -- never an
  // `as`/cast, just a plain discriminant check.
  const dashboardInitialSymbol = handoff !== null && handoff.view === 'dashboard' ? handoff.symbol : undefined
  const compareInitialSymbols = handoff !== null && handoff.view === 'compare' ? handoff.symbols : undefined

  return (
    <AppShell activeView={activeView} onNavigate={(view) => dispatch({ type: 'navigate', view })}>
      {activeView === 'dashboard' && <DashboardPage initialSymbol={dashboardInitialSymbol} />}
      {activeView === 'compare' && <ComparisonPage initialSymbols={compareInitialSymbols} />}
      {activeView === 'watchlists' && (
        <WatchlistsPage
          onOpenInDashboard={(symbol) => dispatch({ type: 'openInDashboard', symbol })}
          onCompareWatchlist={(symbols) => dispatch({ type: 'compareFromWatchlist', symbols })}
        />
      )}
    </AppShell>
  )
}

export default App
