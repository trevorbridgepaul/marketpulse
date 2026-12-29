import { useEffect, useMemo, useState } from 'react'
import { isAbortError } from '../api/marketDataApi'
import type { WatchlistSecurityMembership } from '../api/types'
import { formatReadoutDate, defaultDateRange } from '../lib/calendarDate'
import { formatDecimalPrice } from '../lib/formatPrice'
import {
  fetchWatchlistPerformance,
  toWatchlistMemberReturn,
  type WatchlistMemberFetchResult,
} from '../lib/fetchWatchlistPerformance'
import { summarizeWatchlistPerformance, type WatchlistPerformanceSummary } from '../lib/watchlistPerformance'
import DateRangeControls from './DateRangeControls'
import DataStatus from './DataStatus'

interface WatchlistPerformanceOverviewProps {
  /** The selected watchlist's members, in the same server-provided order
   * `WatchlistSecurityList` already renders -- never re-sorted here
   * either. A future parent (`WatchlistsPage`) is expected to key this
   * component by the selected watchlist's own id, so switching
   * watchlists remounts it fresh; this component itself knows nothing
   * about watchlist ids, CRUD, navigation, or any chart state -- it only
   * ever reads `members`. */
  members: WatchlistSecurityMembership[]
}

// --- tone/sign presentation helpers --------------------------------------
//
// Deliberately mirrors PerformanceMetrics.tsx's own splitSign/signPrefix
// convention (that component's helpers are file-local, not exported, so
// this is a parallel copy of the same small, already-established
// pattern, not a divergent one) -- the calculation layer never includes
// a "+"/"-"/"%", only this presentation layer does.

type Tone = 'positive' | 'negative' | 'neutral'
const ZERO_PATTERN = /^0(\.0+)?$/

function splitSign(value: string): { tone: Tone; magnitude: string } {
  if (value.startsWith('-')) {
    return { tone: 'negative', magnitude: value.slice(1) }
  }
  return { tone: ZERO_PATTERN.test(value) ? 'neutral' : 'positive', magnitude: value }
}

function signPrefix(tone: Tone): string {
  return tone === 'positive' ? '+' : tone === 'negative' ? '-' : ''
}

function formatSignedReturn(returnPercent: string): { tone: Tone; text: string } {
  const { tone, magnitude } = splitSign(returnPercent)
  return { tone, text: `${signPrefix(tone)}${magnitude}%` }
}

// --- per-security unavailable/failed messaging --------------------------
//
// Four distinct, honest messages -- never conflated with each other, and
// never phrased as if any numeric return were computed.

function unavailableMessage(result: Extract<WatchlistMemberFetchResult, { status: 'unavailable' }>): string {
  switch (result.reason) {
    case 'no-data':
      return 'No historical data in this range.'
    case 'insufficient-observations':
      return 'Only one observation in this range -- not enough to compute a return.'
    case 'invalid-price':
      return 'Unable to compute a reliable return for this range.'
  }
}

const FAILED_MESSAGE = 'Unable to load historical data for this security. Please try again.'

// --- stable membership identity ------------------------------------------
//
// `members` can be a brand-new array/object reference after *any*
// successful mutation anywhere on WatchlistsPage (see refreshWatchlists
// there) even when this watchlist's own membership hasn't changed at
// all. Sorting is deliberate and local to this one signature -- it never
// affects the order rows are actually rendered in below, which always
// comes from `members` itself, untouched.

function deriveMembershipSignature(members: readonly WatchlistSecurityMembership[]): string {
  return members
    .map((member) => member.security.symbol)
    .slice()
    .sort()
    .join(',')
}

interface PerformanceBatchRecord {
  signature: string
  start: string
  end: string
  results: WatchlistMemberFetchResult[] | null
}

function WatchlistPerformanceOverview({ members }: WatchlistPerformanceOverviewProps) {
  const initialRange = useMemo(() => defaultDateRange(), [])
  const [draftStart, setDraftStart] = useState(initialRange.start)
  const [draftEnd, setDraftEnd] = useState(initialRange.end)
  const [appliedStart, setAppliedStart] = useState(initialRange.start)
  const [appliedEnd, setAppliedEnd] = useState(initialRange.end)

  const [batchRecord, setBatchRecord] = useState<PerformanceBatchRecord | null>(null)

  // Shared by both the Apply button and a preset click -- mirrors
  // DashboardPage/ComparisonPage's own applyRange exactly.
  function applyRange(start: string, end: string) {
    setAppliedStart(start)
    setAppliedEnd(end)
  }

  // Recomputed every render from `members` -- cheap (one map over a
  // small list) and deliberately *not* the thing this effect depends on
  // directly; see `membershipSignature` below for why.
  const symbols = members.map((member) => member.security.symbol)
  const membershipSignature = deriveMembershipSignature(members)

  // Fetches whenever the *content* of the membership, or the applied
  // range, actually changes -- never merely because `members` itself got
  // a new array reference from an unrelated page mutation (see the
  // module doc above). `symbols` is read fresh from this render's
  // closure when the effect runs, but is intentionally not listed in the
  // dependency array itself: `membershipSignature` is the stable,
  // content-based value this effect should react to instead.
  useEffect(() => {
    if (symbols.length === 0) {
      return
    }

    const controller = new AbortController()
    let active = true

    fetchWatchlistPerformance(symbols, appliedStart, appliedEnd, { signal: controller.signal })
      .then((results) => {
        if (!active) return
        setBatchRecord({ signature: membershipSignature, start: appliedStart, end: appliedEnd, results })
      })
      .catch((error) => {
        if (isAbortError(error)) return
        if (!active) return
        // A genuinely unexpected rejection from fetchWatchlistPerformance
        // itself, never a per-symbol failure -- that case is already a
        // normal, resolved 'failed' entry inside `results` above, not a
        // rejection at all.
        setBatchRecord({ signature: membershipSignature, start: appliedStart, end: appliedEnd, results: null })
      })

    return () => {
      active = false
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [membershipSignature, appliedStart, appliedEnd])

  const isBatchCurrent =
    batchRecord !== null &&
    batchRecord.signature === membershipSignature &&
    batchRecord.start === appliedStart &&
    batchRecord.end === appliedEnd

  type FetchState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'error' }
    | { status: 'ready'; results: WatchlistMemberFetchResult[] }

  const fetchState: FetchState =
    symbols.length === 0
      ? { status: 'idle' }
      : !isBatchCurrent
        ? { status: 'loading' }
        : batchRecord!.results === null
          ? { status: 'error' }
          : { status: 'ready', results: batchRecord!.results }

  const summary: WatchlistPerformanceSummary | null =
    fetchState.status === 'ready' ? summarizeWatchlistPerformance(fetchState.results.map(toWatchlistMemberReturn)) : null

  return (
    <section className="watchlist-performance-overview" aria-label="Watchlist performance overview">
      {/* h2, not h3: WatchlistsPage (and the rest of this frontend) has no
          existing heading element at all today, confirmed directly in
          source -- an h3 here would skip a level with nothing above it
          to anchor to. h2 is the smallest correct choice given that,
          without adding a heading anywhere else just to justify a
          deeper one. */}
      <h2 className="watchlist-performance-overview__heading">Performance Overview</h2>
      <p className="watchlist-performance-overview__disclaimer">
        Price-based historical returns only -- no holdings, position weighting, dividends, or real-time prices are
        reflected here.
      </p>

      <DateRangeControls
        draftStart={draftStart}
        draftEnd={draftEnd}
        onDraftStartChange={setDraftStart}
        onDraftEndChange={setDraftEnd}
        onApply={applyRange}
        onPresetSelect={(_preset, start, end) => applyRange(start, end)}
        disabled={symbols.length === 0}
      />

      {fetchState.status === 'idle' && (
        <DataStatus state="empty" message="Select securities to see their historical performance." />
      )}
      {fetchState.status === 'loading' && (
        <DataStatus
          state="loading"
          message={`Loading performance for ${symbols.length} ${symbols.length === 1 ? 'security' : 'securities'}…`}
        />
      )}
      {fetchState.status === 'error' && (
        <DataStatus state="error" message="Unable to load performance data. Please try again." />
      )}

      {fetchState.status === 'ready' && summary && (
        <>
          <p className="watchlist-performance-overview__range">
            Showing the requested range {formatReadoutDate(appliedStart)} – {formatReadoutDate(appliedEnd)}; each
            security's own actual observed dates are shown below.
          </p>

          <dl className="watchlist-performance-overview__summary">
            <div className="watchlist-performance-overview__summary-item">
              <dt>Total</dt>
              <dd>{summary.totalCount}</dd>
            </div>
            <div className="watchlist-performance-overview__summary-item">
              <dt>Positive</dt>
              <dd>{summary.positiveCount}</dd>
            </div>
            <div className="watchlist-performance-overview__summary-item">
              <dt>Negative</dt>
              <dd>{summary.negativeCount}</dd>
            </div>
            <div className="watchlist-performance-overview__summary-item">
              <dt>Unchanged</dt>
              <dd>{summary.unchangedCount}</dd>
            </div>
            <div className="watchlist-performance-overview__summary-item">
              <dt>Unavailable</dt>
              <dd>{summary.unavailableCount}</dd>
            </div>
            <div className="watchlist-performance-overview__summary-item">
              <dt>Best performer</dt>
              <dd>
                {summary.best ? `${summary.best.symbol} ${formatSignedReturn(summary.best.returnPercent).text}` : '—'}
              </dd>
            </div>
            <div className="watchlist-performance-overview__summary-item">
              <dt>Worst performer</dt>
              <dd>
                {summary.worst
                  ? `${summary.worst.symbol} ${formatSignedReturn(summary.worst.returnPercent).text}`
                  : '—'}
              </dd>
            </div>
          </dl>

          <ul className="watchlist-performance-overview__list">
            {members.map((member, index) => {
              const result = fetchState.results[index]
              return (
                <li key={member.security.id} className="watchlist-performance-overview__item">
                  <span className="watchlist-performance-overview__symbol">{member.security.symbol}</span>
                  {result.status === 'observed' ? (
                    <>
                      <span
                        className={`watchlist-performance-overview__return watchlist-performance-overview__return--${formatSignedReturn(result.returnPercent).tone}`}
                      >
                        {formatSignedReturn(result.returnPercent).text}
                      </span>
                      <span className="watchlist-performance-overview__detail">
                        Latest close {formatDecimalPrice(result.latestClose)} on{' '}
                        {formatReadoutDate(result.observedEnd)}
                      </span>
                      <span className="watchlist-performance-overview__detail">
                        Observed {formatReadoutDate(result.observedStart)} – {formatReadoutDate(result.observedEnd)}
                        {(!result.startMatchesRequested || !result.endMatchesRequested) &&
                          ' (differs from the requested range)'}
                      </span>
                    </>
                  ) : result.status === 'unavailable' ? (
                    <span className="watchlist-performance-overview__detail">{unavailableMessage(result)}</span>
                  ) : (
                    <span className="watchlist-performance-overview__detail">{FAILED_MESSAGE}</span>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </section>
  )
}

export default WatchlistPerformanceOverview
