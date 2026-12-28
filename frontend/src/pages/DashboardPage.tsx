import { useEffect, useMemo, useState } from 'react'
import { ApiError, getDailyBars, getSecurities, isAbortError } from '../api/marketDataApi'
import type { DailyBar, Security } from '../api/types'
import { defaultDateRange } from '../lib/calendarDate'
import SecuritySelector from '../components/SecuritySelector'
import DateRangeControls from '../components/DateRangeControls'
import DataStatus from '../components/DataStatus'
import BasicPriceSummary from '../components/BasicPriceSummary'
import PerformanceMetrics from '../components/PerformanceMetrics'
import HistoricalPriceChart from '../components/HistoricalPriceChart'

type SecuritiesState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'success'; securities: Security[] }

type BarsState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'success'; bars: DailyBar[] }

// The outcome of one completed bars request, tagged with the exact request
// (symbol + applied range) that produced it. 'loading' is never stored here
// -- it's derived during render (see `barsState` below) by comparing this
// record's identity against the *current* selection, which is also how a
// request that's still in flight is told apart from one that's already
// been superseded by a newer selection.
type BarsResult =
  | { status: 'error'; error: ApiError }
  | { status: 'success'; bars: DailyBar[] }

interface BarsRequestRecord {
  symbol: string
  start: string
  end: string
  result: BarsResult
}

const SECURITIES_ERROR_MESSAGE = 'Unable to load registered securities.'
const BARS_ERROR_MESSAGE = 'Unable to load historical prices. Please try again.'

interface DashboardPageProps {
  /** A one-shot initial selection -- e.g. from a Watchlists handoff --
   * consumed only as `selectedSymbol`'s starting value below, never
   * re-read on a later render. Omit (or pass an empty string) for the
   * existing default behavior: nothing selected until the securities
   * load, then the first active security. Does not validate that this
   * symbol is actually registered or active -- the existing bars-fetch
   * and `selectedSecurity` lookup below already handle an unmatched or
   * inactive symbol the same way they handle any other selection. */
  initialSymbol?: string
}

function DashboardPage({ initialSymbol }: DashboardPageProps) {
  const [securitiesState, setSecuritiesState] = useState<SecuritiesState>({ status: 'loading' })
  // A blank string is treated the same as "no handoff" -- never set as
  // a real selection, so the existing default-pick effect below still
  // runs normally rather than getting stuck on an empty symbol.
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(initialSymbol || null)

  const initialRange = useMemo(() => defaultDateRange(), [])
  const [draftStart, setDraftStart] = useState(initialRange.start)
  const [draftEnd, setDraftEnd] = useState(initialRange.end)
  const [appliedStart, setAppliedStart] = useState(initialRange.start)
  const [appliedEnd, setAppliedEnd] = useState(initialRange.end)

  const [barsRecord, setBarsRecord] = useState<BarsRequestRecord | null>(null)

  // Shared by both the Apply button and a preset click -- a preset reports
  // an already-computed, already-valid range via onPresetSelect (see
  // DateRangeControls), so it applies immediately through this same
  // setter rather than going through Apply's own validation a second time.
  function applyRange(start: string, end: string) {
    setAppliedStart(start)
    setAppliedEnd(end)
  }

  // Load the registered securities once on mount. `active` is flipped by
  // this effect's own cleanup before any later run of this effect starts,
  // so a response that arrives after cleanup -- cancelled or not, and even
  // if a fetch implementation ignores AbortSignal entirely -- is ignored.
  useEffect(() => {
    const controller = new AbortController()
    let active = true

    getSecurities({ signal: controller.signal })
      .then((securities) => {
        if (!active) return
        setSecuritiesState({ status: 'success', securities })
        setSelectedSymbol((current) => {
          if (current !== null) return current
          const firstActive = securities.find((security) => security.is_active)
          return firstActive ? firstActive.symbol : null
        })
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

  // Re-fetch whenever the selected symbol or the applied range changes.
  // This never calls setState synchronously in the effect body: the only
  // state updates happen inside the .then/.catch of the fetch itself, once
  // a request actually completes. The visible 'loading' state for a
  // request that's in flight (including the very first one) is derived
  // below from the fact that no record matching the current selection
  // exists yet -- not set here.
  useEffect(() => {
    // Nothing in this component ever sets `selectedSymbol` back to null
    // once it's chosen, so there's nothing to reset here -- just nothing
    // to fetch yet.
    if (selectedSymbol === null) {
      return
    }

    const controller = new AbortController()
    let active = true

    getDailyBars(selectedSymbol, appliedStart, appliedEnd, { signal: controller.signal })
      .then((response) => {
        if (!active) return
        setBarsRecord({
          symbol: selectedSymbol,
          start: appliedStart,
          end: appliedEnd,
          result: { status: 'success', bars: response.bars },
        })
      })
      .catch((error) => {
        if (isAbortError(error)) return
        if (!active) return
        setBarsRecord({
          symbol: selectedSymbol,
          start: appliedStart,
          end: appliedEnd,
          result: { status: 'error', error },
        })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [selectedSymbol, appliedStart, appliedEnd])

  const securities = securitiesState.status === 'success' ? securitiesState.securities : []
  const selectedSecurity = securities.find((security) => security.symbol === selectedSymbol)

  // Derived, not stored: a record only ever reflects the request that
  // produced it, so a record belonging to a since-superseded symbol or
  // date range -- even one that resolves and is written *after* a newer
  // request has already succeeded -- is simply never treated as "current".
  const barsState: BarsState =
    selectedSymbol === null
      ? { status: 'idle' }
      : barsRecord !== null &&
          barsRecord.symbol === selectedSymbol &&
          barsRecord.start === appliedStart &&
          barsRecord.end === appliedEnd
        ? barsRecord.result
        : { status: 'loading' }

  return (
    <div className="dashboard">
      <section className="dashboard__controls">
        {securitiesState.status === 'loading' && (
          <DataStatus state="loading" message="Loading registered securities…" />
        )}
        {securitiesState.status === 'error' && (
          <DataStatus state="error" message={SECURITIES_ERROR_MESSAGE} />
        )}
        {securitiesState.status === 'success' && securities.length === 0 && (
          <DataStatus state="empty" message="No securities are registered yet." />
        )}
        {securitiesState.status === 'success' && securities.length > 0 && (
          <SecuritySelector
            securities={securities}
            selectedSymbol={selectedSymbol}
            onSelect={setSelectedSymbol}
          />
        )}

        <DateRangeControls
          draftStart={draftStart}
          draftEnd={draftEnd}
          onDraftStartChange={setDraftStart}
          onDraftEndChange={setDraftEnd}
          onApply={applyRange}
          onPresetSelect={(_preset, start, end) => applyRange(start, end)}
          disabled={selectedSymbol === null}
        />
      </section>

      <section className="dashboard__content">
        {selectedSymbol === null && securitiesState.status === 'success' && securities.length > 0 && (
          <DataStatus state="empty" message="Select a security to view historical data." />
        )}

        {selectedSecurity && barsState.status === 'loading' && (
          <DataStatus state="loading" message={`Loading historical prices for ${selectedSecurity.symbol}…`} />
        )}
        {selectedSecurity && barsState.status === 'error' && (
          <DataStatus state="error" message={BARS_ERROR_MESSAGE} />
        )}
        {selectedSecurity && barsState.status === 'success' && barsState.bars.length === 0 && (
          <DataStatus
            state="empty"
            message={`No historical data available for ${selectedSecurity.symbol} between ${appliedStart} and ${appliedEnd}.`}
          />
        )}
        {selectedSecurity && barsState.status === 'success' && barsState.bars.length > 0 && (
          <BasicPriceSummary security={selectedSecurity} bars={barsState.bars} />
        )}

        {selectedSecurity && barsState.status === 'success' && barsState.bars.length > 0 && (
          <PerformanceMetrics bars={barsState.bars} />
        )}

        {selectedSecurity && barsState.status === 'success' && barsState.bars.length > 0 ? (
          <HistoricalPriceChart symbol={selectedSecurity.symbol} bars={barsState.bars} />
        ) : (
          <div className="chart-placeholder" aria-hidden="true" />
        )}
      </section>
    </div>
  )
}

export default DashboardPage
