import { useState } from 'react'
import type { Security, WatchlistSecurityMembership } from '../api/types'
import DataStatus from './DataStatus'

interface AddSecurityToWatchlistProps {
  /** The full securities registry. */
  securities: Security[]
  /** Current memberships -- used only to exclude already-added securities
   * from the available choices, never to render anything itself. */
  currentSecurities: WatchlistSecurityMembership[]
  /** Parent owns the actual API call and resulting pending/error state. */
  onAdd: (securityId: number) => void
  pending?: boolean
}

function AddSecurityToWatchlist({
  securities,
  currentSecurities,
  onAdd,
  pending = false,
}: AddSecurityToWatchlistProps) {
  const [rawSelectedId, setRawSelectedId] = useState<number | null>(null)

  if (securities.length === 0) {
    return <DataStatus state="empty" message="No securities are registered yet." />
  }

  const memberIds = new Set(currentSecurities.map((membership) => membership.security.id))
  const eligibleSecurities = securities.filter((security) => !memberIds.has(security.id))

  if (eligibleSecurities.length === 0) {
    return <DataStatus state="empty" message="All registered securities are already in this watchlist." />
  }

  // Derived, not stored: if the previously selected security has since
  // become ineligible -- added here or elsewhere -- the control reverts
  // to its placeholder on its own. A *failed* add never changes
  // `currentSecurities`, so the selection survives that case unchanged;
  // only an actual membership appearing clears it.
  const selectedId = eligibleSecurities.some((security) => security.id === rawSelectedId) ? rawSelectedId : null

  function handleAdd() {
    if (pending || selectedId === null) return
    onAdd(selectedId)
  }

  return (
    <div className="add-security-to-watchlist">
      <label htmlFor="add-security-select">Add security</label>
      <select
        id="add-security-select"
        value={selectedId ?? ''}
        disabled={pending}
        onChange={(event) => setRawSelectedId(Number(event.target.value))}
      >
        {selectedId === null && (
          <option value="" disabled>
            Select a security
          </option>
        )}
        {eligibleSecurities.map((security) => (
          <option key={security.id} value={security.id}>
            {security.symbol} — {security.name}
            {security.is_active ? '' : ' (inactive)'}
          </option>
        ))}
      </select>
      <button type="button" onClick={handleAdd} disabled={pending || selectedId === null}>
        Add
      </button>
    </div>
  )
}

export default AddSecurityToWatchlist
