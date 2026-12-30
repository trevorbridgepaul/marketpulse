import { useEffect, useRef, useState } from 'react'
import { ApiError, getSecurities, isAbortError } from '../api/marketDataApi'
import {
  addWatchlistSecurity,
  createWatchlist,
  deleteWatchlist,
  getWatchlists,
  removeWatchlistSecurity,
  renameWatchlist,
} from '../api/watchlistsApi'
import type { Security, Watchlist } from '../api/types'
import WatchlistList from '../components/WatchlistList'
import WatchlistNameForm from '../components/WatchlistNameForm'
import WatchlistSecurityList from '../components/WatchlistSecurityList'
import AddSecurityToWatchlist from '../components/AddSecurityToWatchlist'
import WatchlistPerformanceOverview from '../components/WatchlistPerformanceOverview'
import DataStatus from '../components/DataStatus'
// Reused rather than redeclared -- ComparisonPage.tsx already imports
// these same two constants from here, so this is the existing,
// established source of truth for the comparison bounds, not a new
// dependency pattern invented for this page.
import { MAX_COMPARISON_SELECTION, MIN_COMPARISON_SELECTION } from '../components/ComparisonSecuritySelector'

type WatchlistsState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'success'; watchlists: Watchlist[] }

type SecuritiesState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'success'; securities: Security[] }

type RefreshState = { status: 'idle' } | { status: 'pending' } | { status: 'error'; error: ApiError }

interface AsyncSlot {
  pending: boolean
  error: string | null
}

/** One slot per watchlist, not per (watchlist, security) -- a deliberate
 * V1 simplification: at most one membership operation, add *or* remove,
 * may be in flight per watchlist at a time. A second concurrent
 * add/remove for a *different* security in the *same* watchlist is
 * rejected by `handleAddSecurity`/`handleRemoveSecurity` below (each
 * checks *both* `addSlots` and `removeSlots` for that watchlist, not
 * just its own slot) -- and `membershipBusy`, derived from these same
 * two slots, disables every other control that could otherwise attempt
 * one, so the restriction is visible rather than a silent no-op. Two
 * different watchlists' memberships can still be mutated fully
 * concurrently, since each gets its own pair of slots. */
interface MembershipSlot extends AsyncSlot {
  securityId: number
}

const WATCHLISTS_ERROR_MESSAGE = 'Unable to load watchlists.'
const SECURITIES_ERROR_MESSAGE =
  'Unable to load the securities registry. Adding securities to a watchlist is unavailable until this is retried.'
const REFRESH_ERROR_MESSAGE = "Your last change was saved, but the watchlist list couldn't be refreshed."

function describeMutationError(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return 'Something went wrong. Please try again.'
}

/** A 404/409 specifically means this page's view of server state is
 * outdated (the target vanished, or already matches what was being
 * requested) -- worth a refresh. A network/validation/5xx failure gives
 * no reason to believe the list itself changed, so it isn't treated as
 * stale-state and doesn't trigger an extra request. */
function isStaleStateError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 409)
}

interface WatchlistsPageProps {
  /** Forwarded as-is to `WatchlistSecurityList` -- see its own prop
   * doc for why this is never disabled by any mutation in flight.
   * `App` owns the actual navigation; this page only threads the
   * callback through, same as every other prop here. */
  onOpenInDashboard?: (symbol: string) => void
  /** Called with the selected watchlist's member symbols, in watchlist
   * order, capped at `MAX_COMPARISON_SELECTION` -- never numeric ids or
   * full `Security` objects, and never more members than Compare can
   * actually use. `App` owns the actual navigation; this page only
   * decides *which* symbols to hand off, the same separation of
   * concerns as `onOpenInDashboard`. Omit to hide the control entirely. */
  onCompareWatchlist?: (symbols: string[]) => void
}

function WatchlistsPage({ onOpenInDashboard, onCompareWatchlist }: WatchlistsPageProps) {
  const [watchlistsState, setWatchlistsState] = useState<WatchlistsState>({ status: 'loading' })
  const [securitiesState, setSecuritiesState] = useState<SecuritiesState>({ status: 'loading' })
  // Never auto-selected -- stays null until the user picks one.
  const [selectedWatchlistId, setSelectedWatchlistId] = useState<number | null>(null)
  const [deleteConfirmingId, setDeleteConfirmingId] = useState<number | null>(null)

  const [createSlot, setCreateSlot] = useState<AsyncSlot>({ pending: false, error: null })
  const [renameSlots, setRenameSlots] = useState<Record<number, AsyncSlot>>({})
  const [deleteSlots, setDeleteSlots] = useState<Record<number, AsyncSlot>>({})
  const [addSlots, setAddSlots] = useState<Record<number, MembershipSlot>>({})
  const [removeSlots, setRemoveSlots] = useState<Record<number, MembershipSlot>>({})
  const [refreshState, setRefreshState] = useState<RefreshState>({ status: 'idle' })

  // Guards every imperative (non-effect) async callback below against
  // applying state after this page has unmounted -- the analogue of the
  // per-effect `active` flag used for the two reads below, but shared
  // across every mutation handler and the refresh helper, since none of
  // those originate inside an effect with its own cleanup.
  //
  // The effect body itself must set the ref back to `true`, not just
  // `useRef(true)`'s initial value -- under React StrictMode (dev mode,
  // e.g. `npm run dev` via main.tsx), this effect's cleanup runs once
  // synchronously right after the first mount to simulate an unmount,
  // then the effect re-runs to simulate the remount. A plain `let active
  // = true` declared *inside* an effect (as the two reads below do) gets
  // a fresh binding on that re-run and is unaffected; a `useRef`'s value
  // persists across it, so without this line the cleanup's `= false`
  // would never be undone and every mutation handler's `if
  // (!isMountedRef.current) return` guard would then treat the page as
  // permanently unmounted -- silently skipping the state update that
  // clears a pending flag or applies a refresh, even though the page is
  // actually still mounted and visible.
  const isMountedRef = useRef(true)
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  // Monotonic counter guarding `refreshWatchlists` below: only the most
  // recently *triggered* refresh's result is ever applied, regardless of
  // resolve order -- this is what makes two overlapping refresh GETs (two
  // mutations each triggering their own refresh, or a manual Retry
  // racing a mutation's refresh) resolve to one coherent outcome instead
  // of whichever happens to land last on the wire.
  const refreshSequenceRef = useRef(0)

  // Load the watchlist list once on mount -- same AbortController +
  // active-flag convention as DashboardPage's own securities load.
  useEffect(() => {
    const controller = new AbortController()
    let active = true

    getWatchlists({ signal: controller.signal })
      .then((watchlists) => {
        if (!active) return
        setWatchlistsState({ status: 'success', watchlists })
      })
      .catch((error) => {
        if (isAbortError(error)) return
        if (!active) return
        setWatchlistsState({ status: 'error', error })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [])

  // Load the securities registry once on mount, independently of the
  // watchlist load above -- a failure here never hides watchlists that
  // already loaded successfully; it only disables the "add security"
  // control (see the render below).
  useEffect(() => {
    const controller = new AbortController()
    let active = true

    getSecurities({ signal: controller.signal })
      .then((securities) => {
        if (!active) return
        setSecuritiesState({ status: 'success', securities })
      })
      .catch((error) => {
        if (isAbortError(error)) return
        if (!active) return
        setSecuritiesState({ status: 'error', error })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [])

  // Re-fetches the authoritative watchlist list. Called after every
  // successful mutation, and from the "Retry" affordance when a previous
  // refresh failed -- never replays a write, only re-GETs.
  async function refreshWatchlists() {
    const sequence = ++refreshSequenceRef.current
    setRefreshState({ status: 'pending' })
    try {
      const watchlists = await getWatchlists()
      if (!isMountedRef.current || sequence !== refreshSequenceRef.current) return
      setWatchlistsState({ status: 'success', watchlists })
      setRefreshState({ status: 'idle' })
    } catch (error) {
      if (!isMountedRef.current || sequence !== refreshSequenceRef.current) return
      if (isAbortError(error)) return
      setRefreshState({
        status: 'error',
        error: error instanceof ApiError ? error : new ApiError(REFRESH_ERROR_MESSAGE, 0, 'network'),
      })
    }
  }

  function handleSelect(watchlistId: number) {
    setSelectedWatchlistId(watchlistId)
    // Switching the selection cancels any delete-confirmation step in
    // progress for whichever watchlist was selected before.
    setDeleteConfirmingId(null)
  }

  async function handleCreate(name: string) {
    if (createSlot.pending) return
    setCreateSlot({ pending: true, error: null })
    try {
      const created = await createWatchlist(name)
      if (!isMountedRef.current) return
      setCreateSlot({ pending: false, error: null })
      setSelectedWatchlistId(created.id)
      setDeleteConfirmingId(null)
      await refreshWatchlists()
    } catch (error) {
      if (!isMountedRef.current) return
      // Never reachable today -- this page passes no AbortSignal to any
      // mutation, so none of them can be cancelled by anything this page
      // does (e.g. switching the selected watchlist). Kept so an aborted
      // write is never misread as a known success or failure, should
      // that assumption ever change.
      if (isAbortError(error)) return
      setCreateSlot({ pending: false, error: describeMutationError(error) })
    }
  }

  async function handleRename(watchlistId: number, name: string) {
    // Defensive only: the rename form is already hidden whenever a delete
    // is pending for this watchlist (see the `isDeletingSelected` render
    // gate below), so this branch is unreachable through the UI today --
    // kept so handleRename never starts a rename mid-delete even if that
    // gate is ever bypassed some other way.
    if (renameSlots[watchlistId]?.pending || deleteSlots[watchlistId]?.pending) return
    setRenameSlots((prev) => ({ ...prev, [watchlistId]: { pending: true, error: null } }))
    try {
      await renameWatchlist(watchlistId, name)
      if (!isMountedRef.current) return
      setRenameSlots((prev) => ({ ...prev, [watchlistId]: { pending: false, error: null } }))
      await refreshWatchlists()
    } catch (error) {
      if (!isMountedRef.current) return
      if (isAbortError(error)) return
      setRenameSlots((prev) => ({ ...prev, [watchlistId]: { pending: false, error: describeMutationError(error) } }))
      if (isStaleStateError(error)) {
        await refreshWatchlists()
      }
    }
  }

  function handleRequestDelete(watchlistId: number) {
    setDeleteConfirmingId(watchlistId)
  }

  function handleCancelDelete() {
    setDeleteConfirmingId(null)
  }

  async function handleConfirmDelete(watchlistId: number) {
    // Refuses to start a delete while *any* other operation -- a second
    // delete attempt, a rename, or a membership add/remove -- is already
    // pending for this same watchlist. This is what makes the Delete
    // button's own `disabled` state (below, in the render) a real
    // restriction rather than cosmetic: even if that render-level gate
    // were ever bypassed, a confirmation that was already open before
    // one of these started still can't actually be confirmed through to
    // a request while it's in flight.
    if (
      deleteSlots[watchlistId]?.pending ||
      renameSlots[watchlistId]?.pending ||
      addSlots[watchlistId]?.pending ||
      removeSlots[watchlistId]?.pending
    ) {
      return
    }
    setDeleteConfirmingId(null)
    setDeleteSlots((prev) => ({ ...prev, [watchlistId]: { pending: true, error: null } }))
    try {
      await deleteWatchlist(watchlistId)
      if (!isMountedRef.current) return
      setDeleteSlots((prev) => {
        const { [watchlistId]: _removed, ...rest } = prev
        return rest
      })
      setSelectedWatchlistId((current) => (current === watchlistId ? null : current))
      await refreshWatchlists()
    } catch (error) {
      if (!isMountedRef.current) return
      if (isAbortError(error)) return
      setDeleteSlots((prev) => ({ ...prev, [watchlistId]: { pending: false, error: describeMutationError(error) } }))
      if (isStaleStateError(error)) {
        await refreshWatchlists()
      }
    }
  }

  async function handleAddSecurity(watchlistId: number, securityId: number) {
    // Only one membership operation -- add *or* remove -- may be in
    // flight per watchlist at a time (see the `MembershipSlot` comment
    // above). Checking both slots here, not just this operation's own,
    // is what makes that restriction real rather than merely intended:
    // without it, starting an add while a remove was already pending for
    // this same watchlist would actually issue a second, overlapping
    // write instead of being rejected. The `deleteSlots` check is
    // defensive only -- these controls are already hidden whenever a
    // delete is pending for this watchlist (see `isDeletingSelected`
    // below) -- kept so a membership write can never start mid-delete
    // even if that render-level gate is ever bypassed.
    if (addSlots[watchlistId]?.pending || removeSlots[watchlistId]?.pending || deleteSlots[watchlistId]?.pending) {
      return
    }
    setAddSlots((prev) => ({ ...prev, [watchlistId]: { securityId, pending: true, error: null } }))
    try {
      await addWatchlistSecurity(watchlistId, securityId)
      if (!isMountedRef.current) return
      setAddSlots((prev) => {
        const { [watchlistId]: _removed, ...rest } = prev
        return rest
      })
      await refreshWatchlists()
    } catch (error) {
      if (!isMountedRef.current) return
      if (isAbortError(error)) return
      setAddSlots((prev) => ({
        ...prev,
        [watchlistId]: { securityId, pending: false, error: describeMutationError(error) },
      }))
      if (isStaleStateError(error)) {
        await refreshWatchlists()
      }
    }
  }

  async function handleRemoveSecurity(watchlistId: number, securityId: number) {
    // Mirrors the guard in handleAddSecurity above -- an add already in
    // flight for this watchlist blocks a new remove just as a second
    // remove would block another remove. The `deleteSlots` check is
    // defensive only, for the same reason noted there.
    if (
      removeSlots[watchlistId]?.pending ||
      addSlots[watchlistId]?.pending ||
      deleteSlots[watchlistId]?.pending
    ) {
      return
    }
    setRemoveSlots((prev) => ({ ...prev, [watchlistId]: { securityId, pending: true, error: null } }))
    try {
      await removeWatchlistSecurity(watchlistId, securityId)
      if (!isMountedRef.current) return
      setRemoveSlots((prev) => {
        const { [watchlistId]: _removed, ...rest } = prev
        return rest
      })
      await refreshWatchlists()
    } catch (error) {
      if (!isMountedRef.current) return
      if (isAbortError(error)) return
      setRemoveSlots((prev) => ({
        ...prev,
        [watchlistId]: { securityId, pending: false, error: describeMutationError(error) },
      }))
      if (isStaleStateError(error)) {
        await refreshWatchlists()
      }
    }
  }

  const watchlists = watchlistsState.status === 'success' ? watchlistsState.watchlists : []
  const securities = securitiesState.status === 'success' ? securitiesState.securities : []
  // Derived, not stored: once the authoritative list no longer contains
  // `selectedWatchlistId` (deleted here, deleted elsewhere, or not yet
  // loaded), the detail pane falls back to its placeholder on its own --
  // no separate reconciliation step needed beyond this lookup.
  const selectedWatchlist = watchlists.find((watchlist) => watchlist.id === selectedWatchlistId) ?? null

  const renameSlot = selectedWatchlist ? renameSlots[selectedWatchlist.id] : undefined
  const deleteSlot = selectedWatchlist ? deleteSlots[selectedWatchlist.id] : undefined
  const addSlot = selectedWatchlist ? addSlots[selectedWatchlist.id] : undefined
  const removeSlot = selectedWatchlist ? removeSlots[selectedWatchlist.id] : undefined
  const isDeletingSelected = deleteSlot?.pending ?? false
  // True whenever *either* an add or a remove is in flight for the
  // selected watchlist -- passed to both membership components so every
  // control that could start a *second* membership operation visibly
  // reflects the restriction, not just the one control whose own
  // operation happens to be pending. Scoped to `selectedWatchlist.id`, so
  // it never leaks into a different watchlist's controls.
  const membershipBusy = Boolean(addSlot?.pending || removeSlot?.pending)
  // True whenever a rename or a membership operation is in flight for
  // the selected watchlist -- disables Delete/Confirm-delete so an
  // already-open confirmation can't be pushed through mid-operation, and
  // so a fresh delete attempt can't even start one. Deliberately omits
  // `deleteSlot?.pending` itself: once a delete is actually pending,
  // `isDeletingSelected` below replaces this whole block with a
  // "Deleting..." status, so the button isn't rendered at all by then.
  const deleteBlockedByOtherOperation = Boolean(renameSlot?.pending || membershipBusy)

  // Watchlist-level (not per-row) comparison handoff. Deliberately never
  // disabled by `deleteBlockedByOtherOperation`/`membershipBusy` -- like
  // `onOpenInDashboard`, this issues no API call and mutates nothing, so
  // there is no single-flight/duplicate-request risk to guard against;
  // the only real constraint is Compare's own minimum selection size.
  // Membership order (added_at, id -- already deterministic, see
  // WatchlistSecurityList) is preserved as-is; truncating at the max
  // rather than deduping is sufficient because `(watchlist_id,
  // security_id)` is already enforced unique at the database level, so
  // a watchlist's own member list can never contain a duplicate symbol.
  const memberSymbols = selectedWatchlist ? selectedWatchlist.securities.map((m) => m.security.symbol) : []
  const canCompareSelected = memberSymbols.length >= MIN_COMPARISON_SELECTION
  const compareSymbols = memberSymbols.slice(0, MAX_COMPARISON_SELECTION)
  const isCompareTruncated = memberSymbols.length > MAX_COMPARISON_SELECTION

  return (
    <div className="dashboard">
      <section className="dashboard__controls">
        {watchlistsState.status === 'loading' && <DataStatus state="loading" message="Loading watchlists…" />}
        {watchlistsState.status === 'error' && <DataStatus state="error" message={WATCHLISTS_ERROR_MESSAGE} />}
        {watchlistsState.status === 'success' && (
          <WatchlistList watchlists={watchlists} selectedWatchlistId={selectedWatchlistId} onSelect={handleSelect} />
        )}

        {watchlistsState.status === 'success' && (
          <WatchlistNameForm
            mode="create"
            onSubmit={handleCreate}
            pending={createSlot.pending}
            error={createSlot.error}
          />
        )}

        {refreshState.status === 'error' && (
          <div className="watchlists-page__refresh-error">
            <DataStatus state="error" message={REFRESH_ERROR_MESSAGE} />
            <button type="button" onClick={() => void refreshWatchlists()}>
              Retry
            </button>
          </div>
        )}
      </section>

      <section className="dashboard__content">
        {watchlistsState.status === 'success' && securitiesState.status === 'error' && (
          <DataStatus state="error" message={SECURITIES_ERROR_MESSAGE} />
        )}

        {watchlistsState.status === 'success' && selectedWatchlist === null && (
          <DataStatus state="empty" message="Select a watchlist to view its securities." />
        )}

        {selectedWatchlist && isDeletingSelected && (
          <DataStatus state="loading" message={`Deleting "${selectedWatchlist.name}"…`} />
        )}

        {selectedWatchlist && !isDeletingSelected && (
          <>
            <WatchlistNameForm
              key={`rename-${selectedWatchlist.id}`}
              mode="rename"
              initialName={selectedWatchlist.name}
              onSubmit={(name) => handleRename(selectedWatchlist.id, name)}
              pending={renameSlot?.pending ?? false}
              error={renameSlot?.error ?? null}
            />

            <div className="watchlists-page__delete">
              {deleteConfirmingId === selectedWatchlist.id && (
                <p className="watchlists-page__delete-copy">
                  Delete &quot;{selectedWatchlist.name}&quot;? This removes the watchlist and its{' '}
                  {selectedWatchlist.securities.length}{' '}
                  {selectedWatchlist.securities.length === 1 ? 'membership' : 'memberships'} -- the registered
                  securities themselves are not affected.
                </p>
              )}
              <button
                type="button"
                onClick={() =>
                  deleteConfirmingId === selectedWatchlist.id
                    ? handleConfirmDelete(selectedWatchlist.id)
                    : handleRequestDelete(selectedWatchlist.id)
                }
                aria-label={
                  deleteConfirmingId === selectedWatchlist.id
                    ? `Confirm deleting ${selectedWatchlist.name}`
                    : `Delete ${selectedWatchlist.name}`
                }
                disabled={deleteBlockedByOtherOperation}
              >
                {deleteConfirmingId === selectedWatchlist.id ? 'Confirm delete' : 'Delete watchlist'}
              </button>
              {deleteConfirmingId === selectedWatchlist.id && (
                // Never disabled by `deleteBlockedByOtherOperation` --
                // discarding an open confirmation is always safe, even
                // while a rename or membership operation is pending.
                <button type="button" onClick={handleCancelDelete}>
                  Cancel
                </button>
              )}
              {deleteSlot?.error && <DataStatus state="error" message={deleteSlot.error} />}
            </div>

            {onCompareWatchlist && (
              <div className="watchlists-page__compare">
                <button
                  type="button"
                  onClick={() => onCompareWatchlist(compareSymbols)}
                  disabled={!canCompareSelected}
                  aria-label={`Compare ${selectedWatchlist.name}'s securities`}
                >
                  Compare securities
                </button>
                {!canCompareSelected && (
                  <p className="watchlists-page__compare-hint" aria-live="polite">
                    Add at least {MIN_COMPARISON_SELECTION} securities to this watchlist to compare them.
                  </p>
                )}
                {canCompareSelected && isCompareTruncated && (
                  <p className="watchlists-page__compare-hint" aria-live="polite">
                    Compare will use the first {MAX_COMPARISON_SELECTION} of {memberSymbols.length} securities in
                    this watchlist.
                  </p>
                )}
              </div>
            )}

            <WatchlistSecurityList
              key={`members-${selectedWatchlist.id}`}
              securities={selectedWatchlist.securities}
              onRemove={(securityId) => handleRemoveSecurity(selectedWatchlist.id, securityId)}
              pendingRemovalSecurityId={removeSlot?.pending ? removeSlot.securityId : null}
              membershipBusy={membershipBusy}
              onOpenInDashboard={onOpenInDashboard}
            />
            {removeSlot?.error && <DataStatus state="error" message={removeSlot.error} />}

            {securitiesState.status === 'success' && (
              <AddSecurityToWatchlist
                key={`add-${selectedWatchlist.id}`}
                securities={securities}
                currentSecurities={selectedWatchlist.securities}
                onAdd={(securityId) => handleAddSecurity(selectedWatchlist.id, securityId)}
                pending={membershipBusy}
              />
            )}
            {addSlot?.error && <DataStatus state="error" message={addSlot.error} />}

            {/* Keyed by the selected watchlist's own id, mirroring the
                same remount-on-selection convention already used for
                WatchlistNameForm/WatchlistSecurityList/
                AddSecurityToWatchlist above -- switching watchlists
                unmounts the previous instance (cancelling its in-flight
                fetch via its own effect cleanup) and mounts a fresh one
                with its own default date range. `selectedWatchlist.securities`
                is passed through exactly as already-fetched -- no new
                request, state, or mutation logic lives on this page. */}
            <WatchlistPerformanceOverview
              key={`performance-${selectedWatchlist.id}`}
              members={selectedWatchlist.securities}
            />
          </>
        )}
      </section>
    </div>
  )
}

export default WatchlistsPage
