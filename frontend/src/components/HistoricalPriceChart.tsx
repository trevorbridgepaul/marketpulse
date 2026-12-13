import { useEffect, useRef, useState } from 'react'
import {
  createChart,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
} from 'lightweight-charts'
import type { DailyBar } from '../api/types'
import { formatDecimalPrice } from '../lib/formatPrice'
import { formatReadoutDate } from '../lib/calendarDate'

interface HistoricalPriceChartProps {
  symbol: string
  bars: DailyBar[]
}

// Tags a hovered point with the exact `bars` array it was captured
// against. Compared by reference at render time (see `inspectedBar`
// below) so a hover from a now-superseded security or date range is
// never mistaken for current -- without any effect resetting state.
interface InspectedPoint {
  sessionDate: string
  forBars: DailyBar[]
}

function toChartPoints(bars: DailyBar[]) {
  // `value` exists only to position a point on the canvas; the string in
  // `bars` remains the one authoritative value, used everywhere this
  // component displays a price. `time` is the raw calendar-date string --
  // lightweight-charts accepts a "YYYY-MM-DD" business-day string natively,
  // so there is no Date object and no timezone conversion in this path.
  return bars.map((bar) => ({ time: bar.session_date, value: Number(bar.close) }))
}

function HistoricalPriceChart({ symbol, bars }: HistoricalPriceChartProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<ISeriesApi<'Line'> | null>(null)

  // Mirrors the latest `bars` prop for the long-lived crosshair handler
  // below, which is registered once and must never read a stale closure
  // over whatever `bars` happened to be at creation time. Updated in the
  // data effect below (after commit), not during render.
  const barsRef = useRef(bars)

  const [inspectedPoint, setInspectedPoint] = useState<InspectedPoint | null>(null)

  // Create the chart and series once per mount. In dev, StrictMode
  // double-invokes this (mount -> cleanup -> mount); cleanup always
  // removes exactly what that run created, so it ends with exactly one
  // live chart either way.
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
      // attributionLogo is left at its default (true) -- lightweight-charts'
      // Apache-2.0 license requires either this logo or an equivalent
      // attribution notice and tradingview.com link placed elsewhere on the
      // page. Do not disable without adding that elsewhere.
    })

    const series = chart.addSeries(LineSeries, {
      color: '#2dd4bf',
      priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
    })

    function handleCrosshairMove(param: MouseEventParams) {
      if (param.time === undefined) {
        setInspectedPoint(null)
        return
      }
      setInspectedPoint({ sessionDate: param.time as string, forBars: barsRef.current })
    }

    chart.subscribeCrosshairMove(handleCrosshairMove)
    chartRef.current = chart
    seriesRef.current = series

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove)
      chart.remove()
      chartRef.current = null
      seriesRef.current = null
    }
  }, [])

  // Update the existing series' data whenever bars change -- this never
  // recreates the chart. Hover state is not reset here (see `inspectedBar`
  // below for why that isn't needed): this effect's only job is keeping
  // the chart's own data and viewport in sync with the current bars.
  useEffect(() => {
    barsRef.current = bars

    const series = seriesRef.current
    const chart = chartRef.current
    if (!series || !chart) {
      return
    }

    series.setData(toChartPoints(bars))
    // A single point has no line segment to render -- make it visible as
    // a marker instead. Left off for the normal multi-bar case to keep the
    // line uncluttered.
    series.applyOptions({ pointMarkersVisible: bars.length === 1 })
    chart.timeScale().fitContent()
  }, [bars])

  const latestBar = bars.length > 0 ? bars[bars.length - 1] : undefined

  // Derived, not reset by an effect: a hover is only ever shown if it was
  // captured against this *exact* `bars` reference. The instant `bars`
  // changes -- a new security, a new date range, or even a background
  // revalidation of the same one -- any previously stored hover stops
  // matching and this falls straight back to `latestBar`.
  const inspectedBar =
    inspectedPoint && inspectedPoint.forBars === bars
      ? bars.find((bar) => bar.session_date === inspectedPoint.sessionDate)
      : undefined
  const displayedBar = inspectedBar ?? latestBar

  return (
    <figure className="price-chart" aria-label={`Historical closing price chart for ${symbol}`}>
      <div ref={containerRef} className="price-chart__canvas" />
      <figcaption className="price-chart__readout" aria-live="polite">
        {displayedBar
          ? `${formatReadoutDate(displayedBar.session_date)} · Close: ${formatDecimalPrice(displayedBar.close)}`
          : 'No data'}
      </figcaption>
    </figure>
  )
}

export default HistoricalPriceChart
