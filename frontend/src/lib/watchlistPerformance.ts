/**
 * Pure aggregation over already-computed, independent per-security period
 * returns for a watchlist's current members -- no fetching, no React
 * state, no DOM, and no chart logic. This module never calculates a
 * return itself: each member's `returnPercent` (when present) must
 * already be `computePerformanceMetrics(bars).periodReturnPercent`
 * (see performanceMetrics.ts) verbatim, never a shared-baseline value
 * from comparisonReturns.ts, a weighted/portfolio figure, or a
 * synthesized/interpolated one.
 *
 * `status` is supplied by the caller, not inferred here. In particular,
 * this module never guesses "partial coverage" from a date difference or
 * any other threshold -- that classification belongs to the future
 * data-fetching layer, which can apply a real calendar/trading-session-
 * aware policy; this module only aggregates whatever status it's given.
 */

import { parseDecimalToScaledBigInt } from './decimal'

const PERCENT_SCALE = 2

/**
 * - `'full'`: a reliable period return over the requested range.
 *   `returnPercent` is required, and must be
 *   `computePerformanceMetrics(bars).periodReturnPercent` verbatim.
 * - `'partial'`: a numeric return may exist, but it reflects less than
 *   the requested period's actual observed coverage (e.g. the security's
 *   own history starts partway through the requested range) -- real
 *   data, deliberately excluded from this module's positive/negative/
 *   unchanged and best/worst metrics, so a partial-period number is
 *   never silently presented as if it were a full-period one.
 *   `returnPercent` is optional here: a caller that has no number to
 *   show for it (or chooses not to expose one) may omit it, since a
 *   partial member's number is excluded from aggregation either way.
 * - `'unavailable'`: fewer than two observations in range, or any other
 *   reason the caller has no usable number -- with no request failure.
 * - `'failed'`: the per-symbol historical-data request itself failed.
 *
 * `'unavailable'` and `'failed'` are kept distinct here -- different root
 * causes a future UI may want to tell apart per row (e.g. only a failed
 * request is worth a retry affordance) -- even though the V1 summary
 * below folds both into one count.
 */
export type WatchlistMemberReturnStatus = 'full' | 'partial' | 'unavailable' | 'failed'

export type WatchlistMemberReturn =
  | { symbol: string; status: 'full'; returnPercent: string }
  | { symbol: string; status: 'partial'; returnPercent?: string }
  | { symbol: string; status: 'unavailable' }
  | { symbol: string; status: 'failed' }

export interface WatchlistPerformanceSummary {
  totalCount: number
  positiveCount: number
  negativeCount: number
  /** A `'full'`-status member at exactly 0% -- unchanged, never counted
   * as positive or negative. */
  unchangedCount: number
  /** Real, partial-period returns -- excluded from the direction counts
   * and from best/worst (see module doc) but counted separately from
   * `unavailableCount`, so a genuine partial number is never
   * indistinguishable from having no data at all. */
  partialCount: number
  /** Combines the `'unavailable'` and `'failed'` input statuses -- from
   * this summary's point of view, both simply mean "no usable return";
   * a future per-row UI can still tell them apart via each member's own
   * `status`. */
  unavailableCount: number
  /** The `'full'`-status member with the highest return, or `null` if
   * none are eligible. Ties keep the earliest-in-input-order member. */
  best: Extract<WatchlistMemberReturn, { status: 'full' }> | null
  /** The `'full'`-status member with the lowest return, or `null` if
   * none are eligible. Ties keep the earliest-in-input-order member. */
  worst: Extract<WatchlistMemberReturn, { status: 'full' }> | null
}

/**
 * `members` is read once, in order, and never mutated or re-sorted --
 * the caller's existing watchlist order is the only order this module
 * knows about or cares about. Only `'full'`-status members ever
 * contribute to `positiveCount`/`negativeCount`/`unchangedCount`/`best`/
 * `worst`; a missing, partial, or failed result is never treated as a
 * 0% return.
 *
 * `returnPercent` on a `'full'` member is parsed into a scaled `bigint`
 * for comparison -- never compared as a plain string. Two decimal
 * strings of different magnitude (e.g. `"12.00"` vs `"9.00"`) do not
 * compare correctly as strings (`"12.00" < "9.00"` lexicographically,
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
  let partialCount = 0
  let unavailableCount = 0

  let best: Extract<WatchlistMemberReturn, { status: 'full' }> | null = null
  let bestScaled: bigint | null = null
  let worst: Extract<WatchlistMemberReturn, { status: 'full' }> | null = null
  let worstScaled: bigint | null = null

  for (const member of members) {
    if (member.status === 'partial') {
      partialCount += 1
      continue
    }
    if (member.status === 'unavailable' || member.status === 'failed') {
      unavailableCount += 1
      continue
    }

    // member.status === 'full' from here on.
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
    partialCount,
    unavailableCount,
    best,
    worst,
  }
}
