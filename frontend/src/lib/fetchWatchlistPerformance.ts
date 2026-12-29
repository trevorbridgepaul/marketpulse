/**
 * Fetches historical daily bars for a watchlist's current members and
 * turns each one into a typed per-security result, with at most
 * `MAX_CONCURRENT_WATCHLIST_REQUESTS` historical-data requests in flight
 * at any moment -- unlike ComparisonPage's own unbounded
 * `Promise.allSettled` batch, which is safe only because Compare caps
 * its own selection at 5 securities; watchlists have no such cap.
 *
 * This module owns no React state, no batch identity, and no stale-
 * response protection -- that remains the future React integration's
 * job, exactly as it already is for Dashboard/Compare's own
 * AbortController-based effects. This module's only job is: fetch,
 * bound concurrency, and classify -- nothing here retries a failed
 * request or caches a result across calls.
 */

import { getDailyBars, isAbortError } from '../api/marketDataApi'
import type { DailyBarHistoryResponse } from '../api/types'
import {
  deriveObservedWindowResult,
  type ObservedWindowReturn,
  type ObservedWindowUnavailable,
  type WatchlistMemberReturn,
} from './watchlistPerformance'

export const MAX_CONCURRENT_WATCHLIST_REQUESTS = 4

type FetchBarsFn = (
  symbol: string,
  start: string,
  end: string,
  options?: { signal?: AbortSignal },
) => Promise<DailyBarHistoryResponse>

export interface FetchWatchlistPerformanceOptions {
  signal?: AbortSignal
  /** Narrowly scoped test-only injection point, replacing the real
   * `getDailyBars` call below -- same signature, nothing more. Never
   * used for retries or caching; this module introduces neither. */
  fetchBars?: FetchBarsFn
}

/**
 * One security's fetch-and-classify outcome. The `'observed'`/
 * `'unavailable'` cases are `deriveObservedWindowResult`'s own result
 * types, reused verbatim -- this module never recomputes a return or
 * reinterprets those two cases itself. `'failed'` is the one case
 * `deriveObservedWindowResult` deliberately never produces (see its own
 * doc comment in watchlistPerformance.ts): a request that never
 * produced a `bars` array to classify at all.
 */
export type WatchlistMemberFetchResult = ObservedWindowReturn | ObservedWindowUnavailable | { symbol: string; status: 'failed' }

/**
 * Fetches one symbol's bars and classifies the outcome. Never throws for
 * an ordinary request failure -- that becomes a `'failed'` result, so one
 * security's failure never discards another's success (the caller never
 * needs a try/catch of its own per symbol). A genuine abort is the one
 * exception: it is re-thrown, never converted into a `'failed'` result,
 * so the batch-level cancellation contract below (never per-security) is
 * what actually observes it.
 *
 * Relies entirely on the existing `getDailyBars` client's own ascending-
 * order validation (`assertAscending` in api/marketDataApi.ts) -- this
 * function never re-validates, silently reverses, or re-sorts `bars`
 * itself. A malformed (non-ascending) response is already a thrown
 * `ApiError` by the time it would reach here, caught by the same
 * non-abort branch as any other request failure.
 */
async function fetchOneMember(
  symbol: string,
  requestedStart: string,
  requestedEnd: string,
  signal: AbortSignal | undefined,
  fetchBars: FetchBarsFn,
): Promise<WatchlistMemberFetchResult> {
  try {
    const response = await fetchBars(symbol, requestedStart, requestedEnd, { signal })
    return deriveObservedWindowResult(symbol, response.bars, requestedStart, requestedEnd)
  } catch (error) {
    if (isAbortError(error)) {
      throw error
    }
    return { symbol, status: 'failed' }
  }
}

function newAbortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError')
}

/**
 * Runs `worker` over `inputs` with at most `limit` calls in flight at
 * once. A fixed pool of `min(limit, inputs.length)` loops each claims the
 * next unclaimed index and awaits its own call before claiming another --
 * the moment one call settles, that same loop immediately starts the
 * next queued one, so a freed slot is reused right away rather than
 * waiting for every call in the current "round" to finish.
 *
 * `results[index]` is written directly by index, not pushed in
 * completion order, so the returned array always matches `inputs`'
 * original order regardless of which calls settle first.
 *
 * Every one of the pool's own loop-promises is awaited via
 * `Promise.allSettled`, never a bare `Promise.all` -- if two or more
 * in-flight calls reject at roughly the same moment (e.g. a shared abort
 * firing mid-batch), `Promise.all` would leave every rejection after the
 * first one it sees unobserved, which is exactly how an "unhandled
 * promise rejection" warning happens. `allSettled` guarantees every one
 * of them is observed here before this function decides what to do next.
 */
async function runWithBoundedConcurrency<TInput, TOutput>(
  inputs: readonly TInput[],
  limit: number,
  worker: (input: TInput) => Promise<TOutput>,
  signal: AbortSignal | undefined,
): Promise<TOutput[]> {
  const results: TOutput[] = new Array(inputs.length)
  let nextIndex = 0
  let abortError: unknown

  async function runLoop(): Promise<void> {
    while (nextIndex < inputs.length) {
      // Checked before claiming the next index, not just once up front --
      // a later abort (mid-batch) must still stop every loop from
      // starting another request, even though whichever requests were
      // already in flight at that moment are left to settle on their own.
      if (abortError !== undefined || signal?.aborted) {
        return
      }
      const currentIndex = nextIndex
      nextIndex += 1
      try {
        results[currentIndex] = await worker(inputs[currentIndex])
      } catch (error) {
        if (isAbortError(error)) {
          abortError = error
          return
        }
        // Unreachable given `fetchOneMember`'s own contract (it never
        // throws a non-abort error) -- re-thrown, never silently
        // swallowed, should that contract ever be violated.
        throw error
      }
    }
  }

  const loopCount = Math.min(limit, inputs.length)
  const settled = await Promise.allSettled(Array.from({ length: loopCount }, () => runLoop()))

  if (abortError !== undefined) {
    throw abortError
  }
  const unexpectedRejection = settled.find(
    (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
  )
  if (unexpectedRejection) {
    throw unexpectedRejection.reason
  }

  return results
}

/**
 * Fetches and classifies every one of `symbols`' historical bars for
 * `[requestedStart, requestedEnd]`, at most
 * `MAX_CONCURRENT_WATCHLIST_REQUESTS` requests in flight at once. Every
 * symbol is included -- this function never truncates a long list.
 *
 * Resolves with one `WatchlistMemberFetchResult` per entry of `symbols`,
 * in the exact same order, including a repeated symbol at more than one
 * position (see the deduplication note below). A single symbol's request
 * failure never discards another's success -- it becomes a `'failed'`
 * entry at that position, nothing more.
 *
 * Rejects, instead of resolving, if the batch was aborted -- via
 * `options.signal` already being aborted before this call even starts,
 * or becoming aborted while requests are still in flight. This is a
 * deliberate, batch-level outcome, never converted into a per-symbol
 * `'failed'` result: the caller (a future React effect) is expected to
 * catch this the same way `DashboardPage`/`ComparisonPage` already catch
 * an aborted fetch today -- check `isAbortError` and otherwise ignore it,
 * never treat it as a real failure to display. This function owns no
 * batch identity or stale-response guard of its own; that stays the
 * caller's responsibility.
 */
export async function fetchWatchlistPerformance(
  symbols: readonly string[],
  requestedStart: string,
  requestedEnd: string,
  options: FetchWatchlistPerformanceOptions = {},
): Promise<WatchlistMemberFetchResult[]> {
  const { signal, fetchBars = getDailyBars } = options

  if (signal?.aborted) {
    throw newAbortError()
  }

  // Each distinct symbol is fetched at most once, even if `symbols`
  // itself contains a repeat -- a real watchlist's own backend
  // uniqueness constraint makes that unreachable in practice, but this
  // function's own `string[]` signature doesn't itself guarantee it, so
  // a deterministic choice is made here rather than left unspecified:
  // the first occurrence's position decides fetch order, and every
  // later occurrence of the same symbol shares that one fetched result
  // rather than triggering a second, redundant request.
  const uniqueSymbols: string[] = []
  const seen = new Set<string>()
  for (const symbol of symbols) {
    if (!seen.has(symbol)) {
      seen.add(symbol)
      uniqueSymbols.push(symbol)
    }
  }

  const uniqueResults = await runWithBoundedConcurrency(
    uniqueSymbols,
    MAX_CONCURRENT_WATCHLIST_REQUESTS,
    (symbol) => fetchOneMember(symbol, requestedStart, requestedEnd, signal, fetchBars),
    signal,
  )

  const resultBySymbol = new Map(uniqueSymbols.map((symbol, index) => [symbol, uniqueResults[index]]))

  // Rebuilt from the original, possibly-repeating `symbols` list -- never
  // re-sorted, never collapsed to the deduplicated list's own order or
  // length.
  return symbols.map((symbol) => {
    const result = resultBySymbol.get(symbol)
    if (result === undefined) {
      throw new Error(`No fetch result was recorded for symbol "${symbol}"`)
    }
    return result
  })
}

/**
 * The small, explicit mapping from this module's richer
 * `WatchlistMemberFetchResult` down to the minimal `WatchlistMemberReturn`
 * shape `summarizeWatchlistPerformance` (watchlistPerformance.ts) actually
 * needs -- never duplicating that function's own logic, just discarding
 * the display-only fields (`observedStart`/`observedEnd`/`latestClose`/
 * the match flags) it never reads.
 */
export function toWatchlistMemberReturn(result: WatchlistMemberFetchResult): WatchlistMemberReturn {
  if (result.status === 'observed') {
    return { symbol: result.symbol, status: 'observed', returnPercent: result.returnPercent }
  }
  if (result.status === 'unavailable') {
    return { symbol: result.symbol, status: 'unavailable' }
  }
  return { symbol: result.symbol, status: 'failed' }
}
