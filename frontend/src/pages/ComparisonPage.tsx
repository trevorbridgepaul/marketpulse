import { useEffect, useMemo, useState } from 'react'
import { ApiError, getDailyBars, getSecurities, isAbortError } from '../api/marketDataApi'
import type { DailyBar, Security } from '../api/types'
import { defaultDateRange, formatReadoutDate } from '../lib/calendarDate'
import { computeComparisonReturns, type ComparisonResult, type ExcludedReason } from '../lib/comparisonReturns'
import ComparisonSecuritySelector, { MIN_COMPARISON_SELECTION } from '../components/ComparisonSecuritySelector'
import DateRangeControls from '../components/DateRangeControls'
import DataStatus from '../components/DataStatus'
import ComparisonChart from '../components/ComparisonChart'

type SecuritiesState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'success'; securities: Security[] }

type SymbolOutcome = { status: 'success'; bars: DailyBar[] } | { status: 'error'; error: ApiError }

// The outcome of one completed fetch batch, tagged with the exact
// selection + applied range that produced it -- mirrors BarsRequestRecord
// in DashboardPage.tsx, generalized from one symbol to several. 'loading'
// is never stored here; it's derived during render by comparing this
// record's identity against the *current* selection (see `fetchState`
// below), the same way a request still in flight is told apart from one
// already superseded by a newer selection.
interface ComparisonBatchRecord {
  symbols: string[]
  start: string
  end: string
  outcomes: Record<string, SymbolOutcome>
}

const SECURITIES_ERROR_MESSAGE = 'Unable to load registered securities.'
const BARS_ERROR_MESSAGE = 'Unable to load historical prices. Please try again.'
const PREFERRED_DEFAULT_SYMBOLS = ['AAPL', 'MSFT', 'NVDA']
const DEFAULT_SELECTION_TARGET = 3
// A stable reference so the bars-fetching effect's dependency array never
// sees a "changed" array on every render while `selectedSymbols` is still
// `null` (before the securities load) -- a fresh `[] ?? []` literal each
// render would otherwise look like a new selection to that effect.
const EMPTY_SELECTED_SYMBOLS: string[] = []

function pickDefaultSymbols(securities: readonly Security[]): string[] {
  const active = securities.filter((security) => security.is_active)
  const activeSymbols = new Set(active.map((security) => security.symbol))

  const defaults = PREFERRED_DEFAULT_SYMBOLS.filter((symbol) => activeSymbols.has(symbol))

  for (const security of active) {
    if (defaults.length >= DEFAULT_SELECTION_TARGET) {
      break
    }
    if (!defaults.includes(security.symbol)) {
      defaults.push(security.symbol)
    }
  }

  return defaults
}

function reasonText(reason: ExcludedReason): string {
  return reason === 'no-data' ? 'no data in range' : 'invalid baseline price'
}

function fetchOutcome(
  symbol: string,
  start: string,
  end: string,
  signal: AbortSignal,
): Promise<[string, SymbolOutcome]> {
  return getDailyBars(symbol, start, end, { signal }).then(
    (response): [string, SymbolOutcome] => [symbol, { status: 'success', bars: response.bars }],
    (error): [string, SymbolOutcome] => {
      if (isAbortError(error)) {
        // Re-thrown, not converted to an outcome -- this lets the batch
        // effect below tell "this whole batch was superseded" apart from
        // a genuine per-symbol failure (see the `settled.some` check).
        throw error
      }
      return [symbol, { status: 'error', error }]
    },
  )
}

interface ComparisonPageProps {
  /** A one-shot initial selection -- e.g. from a Watchlists handoff --
   * consumed only as `selectedSymbols`'s starting value below, never
   * re-read on a later render. Omit (or pass an empty array) for the
   * existing default behavior (`pickDefaultSymbols`, once securities
   * load). A non-empty array skips that default-pick entirely, exactly
   * as an already-made user selection would -- this does not validate
   * that the given symbols are registered, active, or within the
   * MIN/MAX comparison bounds; that filtering/capping is a future
   * caller's responsibility (see docs for the watchlist integration),
   * not this page's. */
  initialSymbols?: string[]
}

function ComparisonPage({ initialSymbols }: ComparisonPageProps) {
  const [securitiesState, setSecuritiesState] = useState<SecuritiesState>({ status: 'loading' })
  // `null` means "defaults not applied yet" -- distinct from `[]`, which
  // is a legitimate state once the user has intentionally cleared every
  // selection. Mirrors the `selectedSymbol: string | null` sentinel in
  // DashboardPage.tsx, generalized to an array. An empty `initialSymbols`
  // is treated the same as "no handoff" -- never seeded as a real
  // selection, so the existing default-pick effect below still runs.
  const [selectedSymbols, setSelectedSymbols] = useState<string[] | null>(
    initialSymbols && initialSymbols.length > 0 ? initialSymbols : null,
  )

  const initialRange = useMemo(() => defaultDateRange(), [])
  const [draftStart, setDraftStart] = useState(initialRange.start)
  const [draftEnd, setDraftEnd] = useState(initialRange.end)
  const [appliedStart, setAppliedStart] = useState(initialRange.start)
  const [appliedEnd, setAppliedEnd] = useState(initialRange.end)

  const [batchRecord, setBatchRecord] = useState<ComparisonBatchRecord | null>(null)

  // Shared by both the Apply button and a preset click -- see the matching
  // applyRange in DashboardPage.tsx for why a preset applies immediately
  // through this same setter rather than Apply's own validation again.
  function applyRange(start: string, end: string) {
    setAppliedStart(start)
    setAppliedEnd(end)
  }

  const effectiveSelectedSymbols = selectedSymbols ?? EMPTY_SELECTED_SYMBOLS

  // Load the registered securities once on mount, then default the
  // selection -- but only the first time, exactly like DashboardPage's
  // own `selectedSymbol` default. A later re-run of this effect (there
  // isn't one today, but if there ever were) would never clobber a
  // selection the user already made, intentionally empty or not.
  useEffect(() => {
    const controller = new AbortController()
    let active = true

    getSecurities({ signal: controller.signal })
      .then((securities) => {
        if (!active) return
        setSecuritiesState({ status: 'success', securities })
        setSelectedSymbols((current) => (current !== null ? current : pickDefaultSymbols(securities)))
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

  // Fetch daily bars for every selected symbol, concurrently, whenever
  // the selection or the applied range changes. Never issues a request
  // with fewer than two symbols selected -- there is nothing to compare
  // yet. This never calls setState synchronously in the effect body: the
  // only state update happens once the whole batch settles.
  useEffect(() => {
    if (effectiveSelectedSymbols.length < MIN_COMPARISON_SELECTION) {
      return
    }

    const symbols = effectiveSelectedSymbols
    const start = appliedStart
    const end = appliedEnd
    const controller = new AbortController()
    let active = true

    Promise.allSettled(symbols.map((symbol) => fetchOutcome(symbol, start, end, controller.signal))).then(
      (settled) => {
        if (!active) return
        // Every rejection reaching here is an AbortError -- fetchOutcome
        // converts any other failure into a fulfilled [symbol, {status:
        // 'error'}] tuple instead of rejecting. All symbols in this batch
        // share one AbortSignal, so even a single rejection here means
        // this whole batch was superseded mid-flight; discard it
        // entirely rather than mixing partial results with whatever the
        // newer batch produces.
        if (settled.some((result) => result.status === 'rejected')) {
          return
        }
        const outcomes = Object.fromEntries(
          settled.map((result) => (result as PromiseFulfilledResult<[string, SymbolOutcome]>).value),
        )
        setBatchRecord({ symbols, start, end, outcomes })
      },
    )

    return () => {
      active = false
      controller.abort()
    }
  }, [effectiveSelectedSymbols, appliedStart, appliedEnd])

  const securities = securitiesState.status === 'success' ? securitiesState.securities : []

  // Derived, not stored: a record only ever reflects the request batch
  // that produced it, so a record belonging to a since-superseded
  // selection or date range -- even one that resolves and is written
  // *after* a newer batch has already succeeded -- is simply never
  // treated as "current".
  const isBatchCurrent =
    batchRecord !== null &&
    batchRecord.start === appliedStart &&
    batchRecord.end === appliedEnd &&
    batchRecord.symbols.length === effectiveSelectedSymbols.length &&
    batchRecord.symbols.every((symbol, index) => symbol === effectiveSelectedSymbols[index])

  type FetchState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; outcomes: Record<string, SymbolOutcome> }

  const fetchState: FetchState =
    effectiveSelectedSymbols.length < MIN_COMPARISON_SELECTION
      ? { status: 'idle' }
      : isBatchCurrent
        ? { status: 'ready', outcomes: batchRecord.outcomes }
        : { status: 'loading' }

  const failedSymbols =
    fetchState.status === 'ready'
      ? effectiveSelectedSymbols.filter((symbol) => fetchState.outcomes[symbol]?.status === 'error')
      : []

  // Only symbols that fetched successfully are ever passed in -- a
  // symbol with a successful, empty bars array is still passed through
  // (computeComparisonReturns already reports that as excluded with
  // reason 'no-data', so this never duplicates that logic here); a
  // symbol whose fetch failed outright has no bars to offer at all and
  // is surfaced separately via `failedSymbols` instead.
  const barsBySymbol: Record<string, DailyBar[]> =
    fetchState.status === 'ready'
      ? Object.fromEntries(
          effectiveSelectedSymbols
            .map((symbol): [string, SymbolOutcome | undefined] => [symbol, fetchState.outcomes[symbol]])
            .filter((entry): entry is [string, SymbolOutcome & { status: 'success' }] => entry[1]?.status === 'success')
            .map(([symbol, outcome]) => [symbol, outcome.bars]),
        )
      : {}

  const comparisonResult: ComparisonResult | undefined =
    fetchState.status === 'ready' ? computeComparisonReturns(barsBySymbol) : undefined

  function renderComparisonContent() {
    if (fetchState.status === 'idle') {
      return <DataStatus state="empty" message="Select at least 2 securities to compare." />
    }

    if (fetchState.status === 'loading') {
      return (
        <DataStatus
          state="loading"
          message={`Loading historical prices for ${effectiveSelectedSymbols.join(', ')}…`}
        />
      )
    }

    return (
      <>
        {failedSymbols.length > 0 && (
          <DataStatus state="error" message={`${BARS_ERROR_MESSAGE} Affected: ${failedSymbols.join(', ')}.`} />
        )}

        {comparisonResult?.status === 'insufficient-data' && (
          <DataStatus
            state="empty"
            message="Not enough of the selected securities have usable historical data in this range to compare."
          />
        )}

        {comparisonResult?.status === 'insufficient-overlap' && (
          <DataStatus
            state="empty"
            message="The selected securities have no common trading session in this date range."
          />
        )}

        {comparisonResult?.status === 'ok' && (
          <>
            <p className="comparison-page__baseline">
              Baseline: {formatReadoutDate(comparisonResult.baselineDate)}
            </p>
            {comparisonResult.excludedSymbols.length > 0 && (
              <p className="comparison-page__excluded">
                Excluded:{' '}
                {comparisonResult.excludedSymbols
                  .map((excluded) => `${excluded.symbol} (${reasonText(excluded.reason)})`)
                  .join(', ')}
              </p>
            )}
            <ComparisonChart series={comparisonResult.series} baselineDate={comparisonResult.baselineDate} />
          </>
        )}
      </>
    )
  }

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
          <ComparisonSecuritySelector
            securities={securities}
            selectedSymbols={effectiveSelectedSymbols}
            onSelectionChange={setSelectedSymbols}
          />
        )}

        <DateRangeControls
          draftStart={draftStart}
          draftEnd={draftEnd}
          onDraftStartChange={setDraftStart}
          onDraftEndChange={setDraftEnd}
          onApply={applyRange}
          onPresetSelect={(_preset, start, end) => applyRange(start, end)}
          disabled={effectiveSelectedSymbols.length < MIN_COMPARISON_SELECTION}
        />
      </section>

      <section className="dashboard__content">
        {securitiesState.status === 'success' && securities.length > 0 && renderComparisonContent()}
      </section>
    </div>
  )
}

export default ComparisonPage
