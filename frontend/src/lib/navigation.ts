import type { AppView } from '../components/AppShell'

/** A one-shot payload for whichever page a navigation action is
 * switching to -- never both views' payloads at once, and `view` here
 * always matches the `activeView` it was set alongside (see
 * `navigationReducer` below), which is what lets `App` extract exactly
 * the right field for whichever page is about to mount with no
 * possibility of handing a Dashboard symbol to Compare or vice versa --
 * TypeScript itself rejects that at the construction site, not just at
 * the read site. */
export type NavigationHandoff = { view: 'dashboard'; symbol: string } | { view: 'compare'; symbols: string[] } | null

export interface NavigationState {
  activeView: AppView
  /** Consumed exactly once, by whichever page mounts immediately after
   * this state is set -- via that page's own `useState` lazy
   * initializer, which only ever runs at mount, never re-read on a
   * later render. Never cleared by an effect: every action below,
   * including ordinary navigation, decides the full next
   * `{ activeView, handoff }` pair in one synchronous step, so there is
   * no window in which a stale handoff from an earlier, unrelated
   * navigation could be read by a page it was never meant for. */
  handoff: NavigationHandoff
}

export type NavigationAction =
  | { type: 'navigate'; view: AppView }
  | { type: 'openInDashboard'; symbol: string }
  | { type: 'compareFromWatchlist'; symbols: string[] }

export const INITIAL_NAVIGATION_STATE: NavigationState = { activeView: 'dashboard', handoff: null }

/** Pure by design so the one-shot-handoff invariant is directly
 * unit-testable without rendering anything -- see navigation.test.ts.
 * Every action fully determines the next state on its own, independent
 * of the previous state: `'navigate'` always clears `handoff` outright,
 * and `'openInDashboard'`/`'compareFromWatchlist'` always set
 * `activeView` and `handoff` together. That independence from the
 * previous state is exactly what guarantees an old handoff can never
 * leak into a later, unrelated action -- there is no path through this
 * function that carries a prior `handoff` forward.
 *
 * `'openInDashboard'`/`'compareFromWatchlist'` are not dispatched by any
 * UI yet -- wiring a Watchlist control to `dispatch({ type:
 * 'openInDashboard', symbol })` (or the Compare equivalent) is a later
 * phase's job. Exporting this reducer and its action union now is what
 * lets that future work wire in without touching this state shape. */
export function navigationReducer(_previousState: NavigationState, action: NavigationAction): NavigationState {
  switch (action.type) {
    case 'navigate':
      return { activeView: action.view, handoff: null }
    case 'openInDashboard':
      return { activeView: 'dashboard', handoff: { view: 'dashboard', symbol: action.symbol } }
    case 'compareFromWatchlist':
      return { activeView: 'compare', handoff: { view: 'compare', symbols: action.symbols } }
  }
}
