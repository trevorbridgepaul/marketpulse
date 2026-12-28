import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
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
import { useKeyboardDateSelection } from '../lib/useKeyboardDateSelection'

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

  // The dates this chart actually has an observation for, in the order
  // the backend already returns them -- the one and only axis keyboard
  // navigation is allowed to move along (see chartObservationNavigation.ts).
  // `bars` itself -- not a copy -- is also passed as the hook's owner
  // identity, so a keyboard selection is invalidated by the exact same
  // reference change that already invalidates `inspectedPoint` below.
  const axis = bars.map((bar) => bar.session_date)
  const {
    selectedDate: keyboardSelectedDate,
    navigate,
    clear: clearKeyboardSelection,
  } = useKeyboardDateSelection(axis, bars)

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
  // matching and this falls straight back to `undefined` here, letting
  // precedence fall through to `keyboardBar` below.
  const inspectedBar =
    inspectedPoint && inspectedPoint.forBars === bars
      ? bars.find((bar) => bar.session_date === inspectedPoint.sessionDate)
      : undefined

  // Second in precedence, behind a genuine active mouse hover. No
  // reference check needed here -- `keyboardSelectedDate` is already
  // `null` whenever it was selected against a now-superseded `bars`
  // reference (useKeyboardDateSelection's own `forOwner` guarantee), so a
  // stale keyboard selection can never reach this line.
  const keyboardBar = keyboardSelectedDate
    ? bars.find((bar) => bar.session_date === keyboardSelectedDate)
    : undefined

  // displayedBar's precedence: a genuine active mouse hover, then a valid
  // keyboard selection, then the existing latest-bar fallback. The moment
  // the pointer leaves the chart (inspectedPoint -> null, whether from a
  // real mouse-leave or a stale-dataset invalidation), this falls through
  // to `keyboardBar` on its own -- no extra logic needed to "restore" the
  // keyboard selection, since it was never actually overridden, only
  // outranked while the hover was active.
  const displayedBar = inspectedBar ?? keyboardBar ?? latestBar

  // One-way, best-effort visual sync of the chart's own crosshair to the
  // keyboard selection -- never a source of truth. Skipped entirely while
  // a genuine mouse hover is active: the library already drives its own
  // crosshair from the real pointer in that case, and calling
  // setCrosshairPosition here would fight it. Runs again whenever
  // `keyboardBar` becomes `undefined` (Escape, blur, or a dataset change
  // all funnel through the same `keyboardSelectedDate -> null` path),
  // which is what clears a stale crosshair in every one of those cases
  // without any case-specific cleanup code.
  //
  // Calls the installed v5.4.0 API directly, with no suppression guard and
  // no try/catch: both setCrosshairPosition and clearCrosshairPosition
  // pass `skipEvent: true` internally (confirmed by reading this exact
  // installed version's source, not assumed), so neither one can ever
  // trigger subscribeCrosshairMove -- there is no feedback loop to guard
  // against, and nothing here can corrupt `inspectedPoint`.
  useEffect(() => {
    const chart = chartRef.current
    const series = seriesRef.current
    if (!chart || !series || inspectedPoint) {
      return
    }

    if (keyboardBar) {
      chart.setCrosshairPosition(Number(keyboardBar.close), keyboardBar.session_date, series)
    } else {
      chart.clearCrosshairPosition()
    }
  }, [keyboardBar, inspectedPoint])

  // Only ArrowLeft/ArrowRight/Home/End/Escape are ever handled -- every
  // other key (including Tab/Shift+Tab) falls through untouched, so focus
  // can always leave normally and no other key's default behavior is
  // affected. Attached directly to this chart's own container element via
  // a plain React prop, never a global/document listener, so a keydown on
  // any other control (the date inputs, Apply, a preset button) never
  // reaches this handler in the first place.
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
    <figure className="price-chart" aria-label={`Historical closing price chart for ${symbol}`}>
      <div
        ref={containerRef}
        className="price-chart__canvas"
        tabIndex={0}
        role="group"
        aria-label={`${symbol} price chart. Use arrow keys to move between observations, Home or End for the first or last, Escape to clear selection.`}
        onKeyDown={handleKeyDown}
        onBlur={clearKeyboardSelection}
      />
      <figcaption className="price-chart__readout" aria-live="polite">
        {displayedBar
          ? `${formatReadoutDate(displayedBar.session_date)} · Close: ${formatDecimalPrice(displayedBar.close)}`
          : 'No data'}
      </figcaption>
    </figure>
  )
}

export default HistoricalPriceChart
