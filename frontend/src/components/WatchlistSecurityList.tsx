import { useState } from 'react'
import type { WatchlistSecurityMembership } from '../api/types'
import DataStatus from './DataStatus'

interface WatchlistSecurityListProps {
  /** In server-provided order (added_at, id -- see
   * watchlist_repository.py's _sort_memberships_deterministically). */
  securities: WatchlistSecurityMembership[]
  /** Called once the user has confirmed removal. Parent owns the actual
   * API call and resulting pending/error state -- this component never
   * calls the API itself. */
  onRemove: (securityId: number) => void
  /** Parent-owned: the security id whose removal is currently in flight,
   * or null/undefined if none. Removing this membership is never
   * described as deleting the Security itself -- only the membership. */
  pendingRemovalSecurityId?: number | null
  /** Parent-owned: true whenever *any* membership operation (this
   * removal, or an add elsewhere on the page) is in flight for this
   * watchlist. Disables every row's Remove/Confirm-remove button except
   * the one already shown mid-removal via `pendingRemovalSecurityId` --
   * so a second row can't be clicked into starting (and silently
   * failing) a removal the parent would reject anyway. Cancelling an
   * already-open confirmation step stays available regardless, since
   * that never calls the API. */
  membershipBusy?: boolean
  /** Called with the membership's own `security.symbol` when the user
   * asks to open it on the Dashboard view. Parent owns the actual
   * navigation -- this component never touches `activeView` itself.
   * Omit to hide the control entirely (e.g. when nothing above this
   * component is wired to a navigable App yet).
   *
   * Deliberately never disabled by `isPending`/`membershipBusy`: unlike
   * Remove/Confirm-remove, opening a security on Dashboard calls no API
   * and mutates nothing, so there is no single-flight or duplicate-
   * request risk to guard against. Plain top-nav navigation to
   * Dashboard is never blocked by a pending watchlist mutation either
   * (mutations are never cancelled by navigating away -- see
   * WatchlistsPage), so this row-level navigation shortcut stays
   * consistent with that rather than introducing a stricter rule just
   * because it happens to live next to the Remove button. */
  onOpenInDashboard?: (symbol: string) => void
}

function WatchlistSecurityList({
  securities,
  onRemove,
  pendingRemovalSecurityId = null,
  membershipBusy = false,
  onOpenInDashboard,
}: WatchlistSecurityListProps) {
  // Only one row's confirmation step is ever open at a time; the step
  // collapses back to the base "Remove" state the instant Confirm is
  // clicked, regardless of how long the resulting request takes -- the
  // row's own in-flight appearance afterward comes entirely from the
  // parent-owned `pendingRemovalSecurityId` prop, never from this state.
  const [confirmingSecurityId, setConfirmingSecurityId] = useState<number | null>(null)

  if (securities.length === 0) {
    return <DataStatus state="empty" message="This watchlist has no securities yet." />
  }

  function handlePrimaryClick(securityId: number, isConfirming: boolean, blocked: boolean) {
    if (blocked) return
    if (!isConfirming) {
      setConfirmingSecurityId(securityId)
      return
    }
    setConfirmingSecurityId(null)
    onRemove(securityId)
  }

  return (
    <ul className="watchlist-security-list">
      {securities.map(({ security }) => {
        const isConfirming = confirmingSecurityId === security.id
        const isPending = pendingRemovalSecurityId === security.id
        // Another security's add/remove is in flight for this watchlist
        // -- this row can't start its own until that settles, even
        // though it isn't the one currently pending.
        const isBlockedByOtherOperation = membershipBusy && !isPending

        return (
          <li key={security.id} className="watchlist-security-list__item">
            <span className="watchlist-security-list__label">
              {security.symbol} — {security.name}
              {security.is_active ? '' : ' (inactive)'}
            </span>
            <span className="watchlist-security-list__actions">
              {onOpenInDashboard && (
                <button
                  type="button"
                  className="watchlist-security-list__open-button"
                  onClick={() => onOpenInDashboard(security.symbol)}
                  aria-label={`Open ${security.symbol} in Dashboard`}
                >
                  Open in Dashboard
                </button>
              )}
              {isPending ? (
                <button type="button" disabled>
                  Removing…
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => handlePrimaryClick(security.id, isConfirming, isBlockedByOtherOperation)}
                    disabled={isBlockedByOtherOperation}
                    aria-label={
                      isConfirming
                        ? `Confirm removing ${security.symbol} from this watchlist`
                        : `Remove ${security.symbol} from this watchlist`
                    }
                  >
                    {isConfirming ? 'Confirm remove' : 'Remove'}
                  </button>
                  {isConfirming && (
                    <button
                      type="button"
                      onClick={() => setConfirmingSecurityId(null)}
                      aria-label={`Cancel removing ${security.symbol}`}
                    >
                      Cancel
                    </button>
                  )}
                </>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export default WatchlistSecurityList
