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
}

function WatchlistSecurityList({
  securities,
  onRemove,
  pendingRemovalSecurityId = null,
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

  function handlePrimaryClick(securityId: number, isConfirming: boolean) {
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

        return (
          <li key={security.id} className="watchlist-security-list__item">
            <span className="watchlist-security-list__label">
              {security.symbol} — {security.name}
              {security.is_active ? '' : ' (inactive)'}
            </span>
            <span className="watchlist-security-list__actions">
              {isPending ? (
                <button type="button" disabled>
                  Removing…
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => handlePrimaryClick(security.id, isConfirming)}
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
