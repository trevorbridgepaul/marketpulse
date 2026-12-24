import { describe, expect, it } from 'vitest'
import { navigationReducer, type NavigationHandoff, type NavigationState } from './navigation'

// `openInDashboard`/`compareFromWatchlist` have no UI to dispatch them
// yet (no Watchlist control exists in this phase), so the one-shot
// handoff invariant is tested directly against this pure reducer
// instead of through `render(<App />)` -- see the Phase 1 report for
// exactly which integration-level tests (driving a real click through
// to a mounted page with the right initial prop) remain deferred until
// a later phase adds that control.
describe('navigationReducer', () => {
  const noHandoff: NavigationState = { activeView: 'watchlists', handoff: null }
  const dashboardHandoffState: NavigationState = {
    activeView: 'dashboard',
    handoff: { view: 'dashboard', symbol: 'MSFT' },
  }
  const compareHandoffState: NavigationState = {
    activeView: 'compare',
    handoff: { view: 'compare', symbols: ['AAPL', 'MSFT'] },
  }

  it('ordinary navigation to Dashboard carries no handoff', () => {
    expect(navigationReducer(noHandoff, { type: 'navigate', view: 'dashboard' })).toEqual({
      activeView: 'dashboard',
      handoff: null,
    })
  })

  it('ordinary navigation to Compare carries no handoff', () => {
    expect(navigationReducer(noHandoff, { type: 'navigate', view: 'compare' })).toEqual({
      activeView: 'compare',
      handoff: null,
    })
  })

  it('a Dashboard handoff sets the destination view and the symbol together', () => {
    expect(navigationReducer(noHandoff, { type: 'openInDashboard', symbol: 'NVDA' })).toEqual({
      activeView: 'dashboard',
      handoff: { view: 'dashboard', symbol: 'NVDA' },
    })
  })

  it('a Compare handoff sets the destination view and the symbols together', () => {
    expect(navigationReducer(noHandoff, { type: 'compareFromWatchlist', symbols: ['SPY', 'QQQ'] })).toEqual({
      activeView: 'compare',
      handoff: { view: 'compare', symbols: ['SPY', 'QQQ'] },
    })
  })

  it('ordinary navigation explicitly clears a previous Dashboard handoff, even navigating to the same view', () => {
    expect(navigationReducer(dashboardHandoffState, { type: 'navigate', view: 'dashboard' })).toEqual({
      activeView: 'dashboard',
      handoff: null,
    })
  })

  it('ordinary navigation explicitly clears a previous Compare handoff, even navigating to the same view', () => {
    expect(navigationReducer(compareHandoffState, { type: 'navigate', view: 'compare' })).toEqual({
      activeView: 'compare',
      handoff: null,
    })
  })

  it('a later, unrelated handoff never carries the previous one\'s payload forward', () => {
    const afterDashboardHandoff = navigationReducer(noHandoff, { type: 'openInDashboard', symbol: 'MSFT' })

    const afterCompareHandoff = navigationReducer(afterDashboardHandoff, {
      type: 'compareFromWatchlist',
      symbols: ['AAPL', 'NVDA'],
    })

    expect(afterCompareHandoff).toEqual({
      activeView: 'compare',
      handoff: { view: 'compare', symbols: ['AAPL', 'NVDA'] },
    })
  })

  it('is a pure function of the action alone -- a prior handoff in the previous state never changes the outcome', () => {
    const fromNoHandoff = navigationReducer(noHandoff, { type: 'navigate', view: 'watchlists' })
    const fromDashboardHandoff = navigationReducer(dashboardHandoffState, { type: 'navigate', view: 'watchlists' })
    const fromCompareHandoff = navigationReducer(compareHandoffState, { type: 'navigate', view: 'watchlists' })

    expect(fromNoHandoff).toEqual({ activeView: 'watchlists', handoff: null })
    expect(fromDashboardHandoff).toEqual(fromNoHandoff)
    expect(fromCompareHandoff).toEqual(fromNoHandoff)
  })
})

describe('NavigationHandoff - type safety', () => {
  it('rejects an invalid Dashboard/Compare payload combination at compile time', () => {
    // These exist only so `tsc -b` verifies the `@ts-expect-error`
    // comments below are actually suppressing a real type error -- if
    // `NavigationHandoff` ever allowed a 'dashboard' handoff to carry
    // `symbols`, or a 'compare' handoff to carry `symbol`, the comments
    // would stop suppressing anything and the build would fail here.
    // @ts-expect-error -- a 'dashboard' handoff has no `symbols` field
    const invalidDashboardHandoff: NavigationHandoff = { view: 'dashboard', symbols: ['AAPL'] }
    // @ts-expect-error -- a 'compare' handoff has no `symbol` field
    const invalidCompareHandoff: NavigationHandoff = { view: 'compare', symbol: 'AAPL' }

    expect(invalidDashboardHandoff).toBeDefined()
    expect(invalidCompareHandoff).toBeDefined()
  })
})
