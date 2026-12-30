/**
 * Pure watchlist-performance helpers -- no fetching, no React state, no
 * DOM, and no chart logic anywhere in this module.
 *
 * Two separate concerns live here:
 *
 * - `deriveObservedWindowResult` turns one security's already-fetched
 *   `DailyBar[]` into a typed, UI-ready result. It never calculates a
 *   return itself -- the actual arithmetic always comes from
 *   `computePerformanceMetrics(bars).periodReturnPercent`
 *   (performanceMetrics.ts), never a shared-baseline value from
 *   comparisonReturns.ts, a weighted/portfolio figure, or a synthesized
 *   observation. The API this app has today cannot establish verified
 *   trading-session completeness (no trading calendar, no listing-date
 *   or coverage metadata exists anywhere in this backend -- confirmed
 *   directly, not assumed) -- so every calculable return is described as
 *   an OBSERVED-WINDOW return, carrying its own actual first/last
 *   observed dates, never implied to verify the full requested calendar
 *   period. Whether those observed dates happen to match the requested
 *   ones is exposed as plain, factual metadata only (see
 *   `startMatchesRequested`/`endMatchesRequested` below) -- an exact
 *   match is still just an observed fact, never relabeled "complete
 *   coverage," and a mismatch never excludes an otherwise valid return
 *   from anything.
 * - `summarizeWatchlistPerformance` aggregates already-classified,
 *   independent per-security results for a watchlist's current members.
 *   `status` is supplied by the caller (or by `deriveObservedWindowResult`
 *   above), never inferred inside the summary itself.
 */

import type { DailyBar } from '../api/types'
import { parseDecimalToScaledBigInt } from './decimal'
import { computePerformanceMetrics } from './performanceMetrics'

const PERCENT_SCALE = 2

// --- Per-security aggregation input -----------------------------------
//
// The smallest shape `summarizeWatchlistPerformance` needs -- deliberately
// not the richer `ObservedWindowResult` below, so a pure counting/
// best-worst test never has to supply irrelevant dates or prices.

/**
 * - `'observed'`: a computable return from at least two valid
 *   observations inside the requested range. `returnPercent` is
 *   required, and must be
 *   `computePerformanceMetrics(bars).periodReturnPercent` verbatim (or
 *   `ObservedWindowReturn.returnPercent` below, which is the same
 *   value). This status makes no claim about calendar-period
 *   completeness -- see the module doc.
 * - `'unavailable'`: fewer than two usable observations, or any other
 *   reason there's no usable number -- with no request failure.
 * - `'failed'`: the per-symbol historical-data request itself failed.
 *   This is never guessed from an empty `bars` array -- an empty
 *   successful response is `'unavailable'`, not `'failed'`. A future
 *   fetching layer is responsible for producing this status directly
 *   from a rejected request, not from this module.
 *
 * `'unavailable'` and `'failed'` are kept distinct here -- different root
 * causes a future UI may want to tell apart per row (e.g. only a failed
 * request is worth a retry affordance) -- even though the summary below
 * folds both into one count.
 */
export type WatchlistMemberReturnStatus = 'observed' | 'unavailable' | 'failed'

export type WatchlistMemberReturn =
  | { symbol: string; status: 'observed'; returnPercent: string }
  | { symbol: string; status: 'unavailable' }
  | { symbol: string; status: 'failed' }

export interface WatchlistPerformanceSummary {
  totalCount: number
  positiveCount: number
  negativeCount: number
  /** An `'observed'` member at exactly 0% -- unchanged, never counted as
   * positive or negative. */
  unchangedCount: number
  /** Combines the `'unavailable'` and `'failed'` input statuses -- from
   * this summary's point of view, both simply mean "no usable return";
   * a future per-row UI can still tell them apart via each member's own
   * `status`. */
  unavailableCount: number
  /** The `'observed'` member with the highest return, or `null` if none
   * are eligible. Ties keep the earliest-in-input-order member. */
  best: Extract<WatchlistMemberReturn, { status: 'observed' }> | null
  /** The `'observed'` member with the lowest return, or `null` if none
   * are eligible. Ties keep the earliest-in-input-order member. */
  worst: Extract<WatchlistMemberReturn, { status: 'observed' }> | null
}

/**
 * `members` is read once, in order, and never mutated or re-sorted --
 * the caller's existing watchlist order is the only order this module
 * knows about or cares about. Only `'observed'`-status members ever
 * contribute to `positiveCount`/`negativeCount`/`unchangedCount`/`best`/
 * `worst`; a missing or failed result is never treated as a 0% return.
 *
 * `returnPercent` on an `'observed'` member is parsed into a scaled
 * `bigint` for comparison -- never compared as a plain string. Two
 * decimal strings of different magnitude (e.g. `"12.00"` vs `"9.00"`) do
 * not compare correctly as strings (`"12.00" < "9.00"` lexicographically,
 * the opposite of the numeric truth), so sign and best/worst are both
 * decided from the parsed value. Assumes the existing contract that
 * `returnPercent` is already a well-formed, exact-2-decimal string (the
 * same assumption `performanceMetrics.ts` itself makes of its inputs) --
 * a malformed value here indicates that contract was violated and is
 * allowed to throw rather than guess.
 */
export function summarizeWatchlistPerformance(
  members: readonly WatchlistMemberReturn[],
): WatchlistPerformanceSummary {
  let positiveCount = 0
  let negativeCount = 0
  let unchangedCount = 0
  let unavailableCount = 0

  let best: Extract<WatchlistMemberReturn, { status: 'observed' }> | null = null
  let bestScaled: bigint | null = null
  let worst: Extract<WatchlistMemberReturn, { status: 'observed' }> | null = null
  let worstScaled: bigint | null = null

  for (const member of members) {
    if (member.status === 'unavailable' || member.status === 'failed') {
      unavailableCount += 1
      continue
    }

    // member.status === 'observed' from here on.
    const scaled = parseDecimalToScaledBigInt(member.returnPercent, PERCENT_SCALE)
    if (scaled > 0n) {
      positiveCount += 1
    } else if (scaled < 0n) {
      negativeCount += 1
    } else {
      unchangedCount += 1
    }

    // Strict `>`/`<` only -- this is what makes the *first* member to
    // reach a given extreme value win a tie, matching the existing
    // watchlist order rather than whichever happens to be iterated last.
    if (bestScaled === null || scaled > bestScaled) {
      best = member
      bestScaled = scaled
    }
    if (worstScaled === null || scaled < worstScaled) {
      worst = member
      worstScaled = scaled
    }
  }

  return {
    totalCount: members.length,
    positiveCount,
    negativeCount,
    unchangedCount,
    unavailableCount,
    best,
    worst,
  }
}

// --- Per-security historical-bar transformation ------------------------
//
// Produces the richer, UI-ready result a future Watchlist Performance
// Overview will actually render -- a superset of WatchlistMemberReturn
// above. A caller feeding summarizeWatchlistPerformance picks the few
// fields it needs (`symbol`, `status`, `returnPercent`) back out of this;
// this module deliberately does not provide that extraction itself, to
// keep the aggregation function's own input free of fields it never
// reads.

/**
 * - `'no-data'`: zero observations in the requested range.
 * - `'insufficient-observations'`: exactly one observation -- a return
 *   needs two points to exist at all.
 * - `'invalid-price'`: two or more observations exist, but
 *   `computePerformanceMetrics` itself could not produce a
 *   `periodReturnPercent` (its own defensive, practically-unreachable
 *   zero-baseline-price guard -- see performanceMetrics.ts). Kept
 *   distinct from the two reasons above so this genuinely different,
 *   defensive case is never silently folded into "not enough data."
 */
export type ObservedWindowUnavailableReason = 'no-data' | 'insufficient-observations' | 'invalid-price'

export interface ObservedWindowReturn {
  symbol: string
  status: 'observed'
  /** `computePerformanceMetrics(bars).periodReturnPercent` verbatim. */
  returnPercent: string
  /** The actual first observed `session_date` in `bars` -- never the
   * requested start date itself. */
  observedStart: string
  /** The actual last observed `session_date` in `bars` -- never the
   * requested end date itself. */
  observedEnd: string
  /** The latest observation's close within the requested range -- a
   * historical closing price from already-ingested data, never a
   * live/real-time market quote. */
  latestClose: string
  /** Whether `observedStart` exactly equals the date this result was
   * requested with. Purely factual, informational metadata -- `true`
   * here (even together with `endMatchesRequested`) does NOT establish
   * verified trading-session completeness, since no trading calendar
   * exists to confirm every session in between was actually observed.
   * Never used to exclude this result from a performance summary. */
  startMatchesRequested: boolean
  /** Whether `observedEnd` exactly equals the date this result was
   * requested with. Same caveat as `startMatchesRequested` above. */
  endMatchesRequested: boolean
}

export interface ObservedWindowUnavailable {
  symbol: string
  status: 'unavailable'
  reason: ObservedWindowUnavailableReason
}

export type ObservedWindowResult = ObservedWindowReturn | ObservedWindowUnavailable

/**
 * `bars` must already be this one security's daily bars for the
 * requested `[requestedStart, requestedEnd]` range (ascending, as the
 * existing `/daily-bars` endpoint already returns them) -- this function
 * does no fetching and does not re-filter `bars` itself. Never mutates
 * `bars`.
 *
 * A request failure is never represented here: if the request itself
 * failed, there is no `bars` array to pass in at all -- that case is the
 * future fetching layer's own `'failed'` `WatchlistMemberReturn`
 * (above), produced directly from the rejected request, never guessed
 * from an empty array passed to this function.
 */
export function deriveObservedWindowResult(
  symbol: string,
  bars: readonly DailyBar[],
  requestedStart: string,
  requestedEnd: string,
): ObservedWindowResult {
  if (bars.length === 0) {
    return { symbol, status: 'unavailable', reason: 'no-data' }
  }
  if (bars.length === 1) {
    return { symbol, status: 'unavailable', reason: 'insufficient-observations' }
  }

  const metrics = computePerformanceMetrics(bars)
  if (metrics?.periodReturnPercent === undefined) {
    // bars.length >= 2 here, so this is performanceMetrics.ts's own
    // defensive zero-baseline-price guard, not a missing-data case --
    // never manufactured as a numeric value.
    return { symbol, status: 'unavailable', reason: 'invalid-price' }
  }

  const observedStart = bars[0].session_date
  const observedEnd = bars[bars.length - 1].session_date

  return {
    symbol,
    status: 'observed',
    returnPercent: metrics.periodReturnPercent,
    observedStart,
    observedEnd,
    latestClose: metrics.latestClose,
    startMatchesRequested: observedStart === requestedStart,
    endMatchesRequested: observedEnd === requestedEnd,
  }
}
