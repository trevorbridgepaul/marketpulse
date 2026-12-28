import { useState } from 'react'
import { nextSelectedDate, type ChartNavigationKey } from './chartObservationNavigation'

/**
 * Tags a keyboard selection with the exact dataset reference it was made
 * against. Compared by reference at render time (see `selectedDate` below)
 * so a selection from a now-superseded security, comparison selection, or
 * date range is never mistaken for current -- without any effect resetting
 * state. Mirrors the existing `InspectedPoint`/`forBars`/`forSeries`
 * convention already used for mouse hover in HistoricalPriceChart.tsx and
 * ComparisonChart.tsx; `TOwner` stands in for whatever reference identity a
 * given chart already uses for that purpose (its `bars` array, its
 * `series` array, or anything else with the same "changes identity when the
 * underlying data changes" property).
 */
interface SelectedObservation<TOwner> {
  sessionDate: string
  forOwner: TOwner
}

export interface KeyboardDateSelection {
  /**
   * The current keyboard-selected observation date, or `null` if nothing
   * has been explicitly selected yet, or if the prior selection was made
   * against a dataset that's since been replaced (see `forOwner` above).
   *
   * This hook makes no assumption that a non-null value should currently
   * be shown anywhere, or that it should be cleared on blur -- that policy
   * belongs entirely to whichever chart consumes this hook (see `clear`).
   */
  selectedDate: string | null
  /** Steps the selection by one keyboard-navigation action, against the
   * same `axis` this hook was given. */
  navigate: (key: ChartNavigationKey) => void
  /**
   * Explicitly clears the current selection. Deliberately the one and only
   * way to clear state here -- a future Escape-key handler and a blur
   * handler are both just "the UI decided the selection should end," which
   * from this hook's point of view is exactly the same action, so both can
   * call this directly without this hook needing to know which one fired.
   * Never traps focus: this hook owns no DOM focus itself, so there is
   * nothing here to release.
   */
  clear: () => void
}

/**
 * Owns one chart's keyboard-selected observation date, independent of any
 * mouse-hover state, any chart library, and any DOM event handling.
 *
 * Deliberately excluded from this hook, by design: it never imports
 * `lightweight-charts`, never touches the DOM, never subscribes to a
 * global keyboard event, never fetches anything, and never knows whether a
 * date's value is a price or a percent return -- all of that is left to
 * the chart component that calls `navigate`/`clear` from its own
 * `onKeyDown`/`onBlur` handlers and resolves `selectedDate` into whatever
 * it actually displays.
 *
 * `axis` must be the same chronological, deduplicated observation-date
 * list described in chartObservationNavigation.ts. `owner` is the
 * reference-identity value this hook tags a selection with -- pass the
 * same array/object a chart already uses to invalidate its own mouse-hover
 * state (its `bars`, its `series`, or an object specifically constructed
 * for that purpose), not a copy or a derived value that could compare
 * equal across two genuinely different datasets.
 */
export function useKeyboardDateSelection<TOwner>(
  axis: readonly string[],
  owner: TOwner,
): KeyboardDateSelection {
  const [selection, setSelection] = useState<SelectedObservation<TOwner> | null>(null)

  // Derived, not reset by an effect: a selection is only ever current if it
  // was captured against this *exact* `owner` reference. The instant
  // `owner` changes -- a new security, a new comparison selection, a new
  // applied date range -- any previously stored selection stops matching
  // and this falls back to `null`, the same "revert on supersession"
  // behavior as the existing mouse-hover state this mirrors.
  const selectedDate = selection && selection.forOwner === owner ? selection.sessionDate : null

  function navigate(key: ChartNavigationKey) {
    // Navigates from the *derived* `selectedDate`, not the raw stored
    // `selection?.sessionDate` -- a selection left over from a superseded
    // owner must be treated exactly like no selection at all, consistent
    // with the derivation above, never resurrected just because it's the
    // first navigation against the new owner.
    const next = nextSelectedDate(axis, selectedDate, key)
    setSelection(next === null ? null : { sessionDate: next, forOwner: owner })
  }

  function clear() {
    setSelection(null)
  }

  return { selectedDate, navigate, clear }
}
