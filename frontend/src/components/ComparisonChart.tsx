import { useEffect, useRef, useState } from 'react'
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
  // each security's latest point, the same "revert to latest" behavior
  // as HistoricalPriceChart.
  const inspected = inspectedPoint && inspectedPoint.forSeries === series ? inspectedPoint : undefined

  // A security with no point at the hovered date (the same `points` array
  // the chart itself was given -- see the data effect above) simply has
  // nothing to find here, never a fabricated or forward-filled value.
  function readoutFor(s: ComparisonSeries): ComparisonPoint | undefined {
    if (!inspected) {
      return s.points[s.points.length - 1]
    }
    return s.points.find((point) => point.sessionDate === inspected.sessionDate)
  }

  const captionText =
    series.length === 0
      ? 'No data'
      : inspected
        ? formatReadoutDate(inspected.sessionDate)
        : `Since ${formatReadoutDate(baselineDate)}`

  return (
    <figure className="comparison-chart" aria-label="Cumulative percentage return comparison chart">
      <div ref={containerRef} className="comparison-chart__canvas" />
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
            : inspected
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
