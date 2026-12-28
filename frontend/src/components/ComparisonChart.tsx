import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  createChart,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
} from 'lightweight-charts'
import type { ComparisonPoint, ComparisonSeries } from '../lib/comparisonReturns'
import { colorForSymbol } from '../lib/chartColors'
import { formatReadoutDate } from '../lib/calendarDate'
import { useKeyboardDateSelection } from '../lib/useKeyboardDateSelection'

interface ComparisonChartProps {
  series: ComparisonSeries[]
  baselineDate: string
}

// Tags a hovered point with the exact `series` array it was captured
// against. Compared by reference at render time (see `inspected` below)
// so a hover from a now-superseded selection is never mistaken for
// current -- without any effect resetting state.
interface InspectedPoint {
  sessionDate: string
  forSeries: ComparisonSeries[]
}

function toChartPoints(points: ComparisonPoint[]) {
  // `value` exists only to position a point on the canvas; the string in
  // `points` remains the one authoritative value, used everywhere this
  // component displays a return.
  return points.map((point) => ({ time: point.sessionDate, value: Number(point.returnPercent) }))
}

// comparisonReturns.ts never produces "-0.00" (an exact zero is always
// unsigned, same guarantee as performanceMetrics.ts) -- so a leading "-"
// always means genuinely negative, and anything else is positive unless
// it's exactly "0.00". Mirrors formatSignedPercent in PerformanceMetrics.tsx.
function formatSignedReturn(returnPercent: string): string {
  if (returnPercent.startsWith('-') || returnPercent === '0.00') {
    return `${returnPercent}%`
  }
  return `+${returnPercent}%`
}

function ComparisonChart({ series, baselineDate }: ComparisonChartProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesMapRef = useRef<Map<string, ISeriesApi<'Line'>>>(new Map())

  // Mirrors the latest `series` prop for the long-lived crosshair handler
  // below, which is registered once and must never read a stale closure.
  // Updated in the data effect below (after commit), not during render.
  const seriesRef = useRef(series)

  const [inspectedPoint, setInspectedPoint] = useState<InspectedPoint | null>(null)

  // The chronological, deduplicated union of every selected security's own
  // observed dates -- the one and only axis keyboard navigation is allowed
  // to move along (see chartObservationNavigation.ts). Not every security
  // has a point on every date in this union; a security missing the
  // currently selected date simply has nothing to find (see `readoutFor`
  // below), exactly like the existing mouse-hover behavior. Memoized on
  // `series` alone -- recomputing this union over up to five securities'
  // full point arrays on every render would be wasted work on any render
  // the selection/data didn't actually change.
  const axis = useMemo(() => {
    const dates = new Set<string>()
    for (const s of series) {
      for (const point of s.points) {
        dates.add(point.sessionDate)
      }
    }
    // "YYYY-MM-DD" strings sort lexicographically in calendar order, same
    // convention as findEarliestCommonSessionDate in comparisonReturns.ts.
    return Array.from(dates).sort()
  }, [series])

  // `series` itself -- not the freshly-built `axis` above -- is the hook's
  // owner identity, so a keyboard selection is invalidated by the exact
  // same reference change that already invalidates `inspectedPoint` below.
  const {
    selectedDate: keyboardSelectedDate,
    navigate,
    clear: clearKeyboardSelection,
  } = useKeyboardDateSelection(axis, series)

  // Create the chart once per mount. In dev, StrictMode double-invokes
  // this (mount -> cleanup -> mount); cleanup always removes exactly what
  // that run created, so it ends with exactly one live chart either way.
  useEffect(() => {
    if (!containerRef.current) {
      return
    }

    const chart = createChart(containerRef.current, {
      autoSize: true,
      layout: {
        background: { color: 'transparent' },
        textColor: '#9aa5b8',
      },
      grid: {
        vertLines: { color: '#1f2b45' },
        horzLines: { color: '#1f2b45' },
      },
      // attributionLogo is left at its default (true) -- see the same
      // note in HistoricalPriceChart.tsx.
    })

    function handleCrosshairMove(param: MouseEventParams) {
      if (param.time === undefined) {
        setInspectedPoint(null)
        return
      }
      setInspectedPoint({
        sessionDate: param.time as string,
        forSeries: seriesRef.current,
      })
    }

    chart.subscribeCrosshairMove(handleCrosshairMove)
    chartRef.current = chart
    // Captured locally so the cleanup below never dereferences `.current`
    // directly -- the Map instance itself is never reassigned elsewhere,
    // but this keeps the cleanup independent of that fact.
    const seriesMap = seriesMapRef.current

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove)
      chart.remove()
      chartRef.current = null
      seriesMap.clear()
    }
  }, [])

  // Reconcile the chart's line series with the current `series` prop --
  // this never recreates the chart. A symbol no longer present is removed
  // from the chart; a newly-present symbol gets exactly one new series;
  // a symbol that was already there keeps its existing series instance
  // and just gets fresh data, so selecting/deselecting other securities
  // never duplicates or orphans a series.
  useEffect(() => {
    seriesRef.current = series

    const chart = chartRef.current
    if (!chart) {
      return
    }

    const currentSymbols = new Set(series.map((s) => s.symbol))
    for (const [symbol, seriesApi] of seriesMapRef.current) {
      if (!currentSymbols.has(symbol)) {
        chart.removeSeries(seriesApi)
        seriesMapRef.current.delete(symbol)
      }
    }

    for (const s of series) {
      let seriesApi = seriesMapRef.current.get(s.symbol)
      if (!seriesApi) {
        seriesApi = chart.addSeries(LineSeries, {
          color: colorForSymbol(s.symbol),
          priceFormat: { type: 'percent' },
        })
        seriesMapRef.current.set(s.symbol, seriesApi)
      }
      seriesApi.setData(toChartPoints(s.points))
    }

    chart.timeScale().fitContent()
  }, [series])

  // Derived, not reset by an effect: a hover is only ever shown if it was
  // captured against this *exact* `series` reference. The instant
  // `series` changes -- a new selection or a background revalidation --
  // any previously stored hover stops matching and this falls back to
  // `undefined` here, letting precedence fall through to the keyboard
  // selection below.
  const inspected = inspectedPoint && inspectedPoint.forSeries === series ? inspectedPoint : undefined

  // Precedence: a genuine active mouse hover, then a valid keyboard
  // selection, then (when `activeDate` is `undefined`) each security's own
  // latest point. No reference check is needed for the keyboard date --
  // `keyboardSelectedDate` is already `null` whenever it was selected
  // against a now-superseded `series` reference (useKeyboardDateSelection's
  // own `forOwner` guarantee), so a stale keyboard selection can never
  // reach this line. The moment a mouse hover ends (`inspected` ->
  // `undefined`, whether from a real mouse-leave or a stale-dataset
  // invalidation), this falls through to the keyboard selection on its
  // own -- no extra logic needed to "restore" it, since it was never
  // actually overridden, only outranked while the hover was active.
  const activeDate = inspected?.sessionDate ?? keyboardSelectedDate ?? undefined

  // A security with no point on the active date (the same `points` array
  // the chart itself was given -- see the data effect above) simply has
  // nothing to find here, never a fabricated or forward-filled value.
  function readoutFor(s: ComparisonSeries): ComparisonPoint | undefined {
    if (activeDate === undefined) {
      return s.points[s.points.length - 1]
    }
    return s.points.find((point) => point.sessionDate === activeDate)
  }

  // The one, single aria-live region's full announcement for a keyboard
  // selection -- every selected security's value (or "N/A"), not just the
  // date, so a screen-reader user gets the same information a sighted
  // mouse user already reads across the caption and legend together, in
  // one coherent sentence, without the legend's individual rows ever
  // needing to be live themselves. Mouse hover keeps the existing,
  // simpler bare-date caption (see `captionText` below) -- a sighted
  // mouse user is already looking at the legend updating live beside it,
  // so the caption's own job there stays exactly what it already was.
  function composeAnnouncement(date: string): string {
    const parts = series.map((s) => {
      const point = readoutFor(s)
      return `${s.symbol} ${point ? formatSignedReturn(point.returnPercent) : 'N/A'}`
    })
    return `${formatReadoutDate(date)} — ${parts.join(', ')}`
  }

  const captionText =
    series.length === 0
      ? 'No data'
      : inspected
        ? formatReadoutDate(inspected.sessionDate)
        : keyboardSelectedDate !== null
          ? composeAnnouncement(keyboardSelectedDate)
          : `Since ${formatReadoutDate(baselineDate)}`

  // One-way, best-effort visual sync of the chart's own crosshair to the
  // keyboard selection -- never a source of truth. Skipped entirely while
  // a genuine mouse hover is active: the library already drives its own
  // crosshair from the real pointer in that case, and calling
  // setCrosshairPosition here would fight it. Runs again whenever the
  // keyboard selection becomes `null` (Escape, blur, or a dataset change
  // all funnel through the same path), which is what clears a stale
  // crosshair in every one of those cases without any case-specific
  // cleanup code.
  //
  // Calls the installed v5.4.0 API directly, with no suppression guard and
  // no try/catch -- both setCrosshairPosition and clearCrosshairPosition
  // pass `skipEvent: true` internally (confirmed in Phase 2 by reading
  // this exact installed version's source, not assumed), so neither one
  // can ever trigger subscribeCrosshairMove.
  //
  // A representative series is chosen for positioning -- not necessarily
  // the first selected security, since it may have no observation on the
  // selected date (a genuine data gap). The first security in selection
  // order that *does* have one is used, with that security's own actual
  // normalized returnPercent as the position -- never an interpolated or
  // averaged value. Falling through the loop without finding one is
  // defensive, not reachable today: `keyboardSelectedDate` only ever comes
  // from `axis`, and `axis` is itself the union of every series' own
  // points, so at least one series is guaranteed to have an observation on
  // any date this effect is ever asked to position against.
  useEffect(() => {
    const chart = chartRef.current
    if (!chart || inspectedPoint) {
      return
    }

    if (keyboardSelectedDate !== null) {
      for (const s of series) {
        const point = s.points.find((p) => p.sessionDate === keyboardSelectedDate)
        if (point === undefined) {
          continue
        }
        const seriesApi = seriesMapRef.current.get(s.symbol)
        if (seriesApi === undefined) {
          continue
        }
        chart.setCrosshairPosition(Number(point.returnPercent), keyboardSelectedDate, seriesApi)
        return
      }
    }

    chart.clearCrosshairPosition()
  }, [keyboardSelectedDate, inspectedPoint, series])

  // Only ArrowLeft/ArrowRight/Home/End/Escape are ever handled -- every
  // other key (including Tab/Shift+Tab) falls through untouched, so focus
  // can always leave normally and no other key's default behavior is
  // affected. Attached directly to this chart's own container element via
  // a plain React prop, never a global/document listener, so a keydown on
  // any other control (the security selector, date inputs, Apply, a
  // preset button) never reaches this handler in the first place.
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const { key } = event
    if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End') {
      event.preventDefault()
      navigate(key)
      return
    }
    if (key === 'Escape') {
      event.preventDefault()
      clearKeyboardSelection()
    }
  }

  return (
    <figure className="comparison-chart" aria-label="Cumulative percentage return comparison chart">
      <div
        ref={containerRef}
        className="comparison-chart__canvas"
        tabIndex={0}
        role="group"
        aria-label="Comparison chart. Use arrow keys to move between observed dates, Home or End for the first or last, Escape to clear selection."
        onKeyDown={handleKeyDown}
        onBlur={clearKeyboardSelection}
      />
      <figcaption className="comparison-chart__caption" aria-live="polite">
        {captionText}
      </figcaption>
      <ul className="comparison-chart__legend">
        {series.map((s) => {
          const point = readoutFor(s)
          // While hovering, every row's return already refers to the one
          // shared hovered date shown in the caption above, so the date
          // would be redundant here. Without a hover, each security's
          // *own* latest observed date can differ from the others' (a
          // data gap, a different last trading session), so it must be
          // shown per security rather than implied by a single caption.
          const valueText = !point
            ? 'N/A'
            : activeDate !== undefined
              ? formatSignedReturn(point.returnPercent)
              : `${formatReadoutDate(point.sessionDate)}: ${formatSignedReturn(point.returnPercent)}`
          return (
            <li key={s.symbol} className="comparison-chart__legend-item">
              <span
                className="comparison-chart__swatch"
                style={{ backgroundColor: colorForSymbol(s.symbol) }}
                aria-hidden="true"
              />
              <span className="comparison-chart__symbol">{s.symbol}</span>
              <span className="comparison-chart__value">{valueText}</span>
            </li>
          )
        })}
      </ul>
    </figure>
  )
}

export default ComparisonChart
