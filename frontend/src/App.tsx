import { useState } from 'react'
import AppShell, { type AppView } from './components/AppShell'
import DashboardPage from './pages/DashboardPage'
import ComparisonPage from './pages/ComparisonPage'
import WatchlistsPage from './pages/WatchlistsPage'
import './App.css'

function App() {
  // Owned here, not in AppShell: this is the smallest common ancestor of
  // the nav control and the three pages it switches between. Only one
  // page is ever rendered at a time, so switching views unmounts the
  // outgoing page -- its component state (selections, draft dates, etc.)
  // is intentionally not preserved across a switch; it simply remounts
  // fresh, the same as a full reload of that view, rather than adding a
  // state-persistence layer for it.
  const [activeView, setActiveView] = useState<AppView>('dashboard')

  return (
    <AppShell activeView={activeView} onNavigate={setActiveView}>
      {activeView === 'dashboard' && <DashboardPage />}
      {activeView === 'compare' && <ComparisonPage />}
      {activeView === 'watchlists' && <WatchlistsPage />}
    </AppShell>
  )
}

export default App
