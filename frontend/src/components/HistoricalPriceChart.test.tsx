import { StrictMode } from 'react'
import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { DailyBar } from '../api/types'
import HistoricalPriceChart from './HistoricalPriceChart'

// The mocked chart never invokes the crosshair handler itself (there's no
// real pointer event to drive it), so tests call it directly. That's a
// plain function call, not a simulated DOM event, so the resulting
// setState must be wrapped in `act` for React to flush it before the
// following assertion -- otherwise the update can be left pending.
function fireCrosshairMove(handler: ((param: unknown) => void) | undefined, param: unknown) {
  act(() => {
    handler?.(param)
  })
}

const { createChartMock, chartInstances, LineSeriesToken } = vi.hoisted(() => {
  const token = { seriesType: 'Line' as const }
  const instances: Array<{
    addSeries: ReturnType<typeof vi.fn>
    subscribeCrosshairMove: ReturnType<typeof vi.fn>
    unsubscribeCrosshairMove: ReturnType<typeof vi.fn>
    timeScale: ReturnType<typeof vi.fn>
    remove: ReturnType<typeof vi.fn>
    fitContent: ReturnType<typeof vi.fn>
    series: { setData: ReturnType<typeof vi.fn>; applyOptions: ReturnType<typeof vi.fn> }
    crosshairHandler: ((param: unknown) => void) | undefined
    options: unknown
  }> = []

  const factory = vi.fn((_container: HTMLElement, options: unknown) => {
    const fitContent = vi.fn()
    const series = { setData: vi.fn(), applyOptions: vi.fn() }
    const instance = {
      addSeries: vi.fn(() => series),
      subscribeCrosshairMove: vi.fn((handler: (param: unknown) => void) => {
        instance.crosshairHandler = handler
      }),
      unsubscribeCrosshairMove: vi.fn(),
      timeScale: vi.fn(() => ({ fitContent })),
      remove: vi.fn(),
      fitContent,
      series,
      crosshairHandler: undefined as ((param: unknown) => void) | undefined,
      options,
    }
    instances.push(instance)
    return instance
  })

  return { createChartMock: factory, chartInstances: instances, LineSeriesToken: token }
})

vi.mock('lightweight-charts', () => ({
  createChart: createChartMock,
  LineSeries: LineSeriesToken,
}))

function makeBar(overrides: Partial<DailyBar> = {}): DailyBar {
  return {
    session_date: '2026-01-05',
    open: '100.0000',
    high: '105.0000',
    low: '99.0000',
    close: '102.0000',
    volume: 1_000_000,
    data_provider: 'alpaca',
    feed: 'iex',
    ...overrides,
  }
}

function currentInstance() {
  return chartInstances[chartInstances.length - 1]
}

beforeEach(() => {
  chartInstances.length = 0
  createChartMock.mockClear()
})

describe('HistoricalPriceChart - creation', () => {
  it('creates exactly one chart on mount, with autoSize enabled', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar()]} />)

    expect(createChartMock).toHaveBeenCalledTimes(1)
    const [, options] = createChartMock.mock.calls[0] as [HTMLElement, { autoSize?: boolean }]
    expect(options.autoSize).toBe(true)
  })

  it('adds a Line series using the LineSeries token, with 4-decimal price formatting', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar()]} />)

    const instance = currentInstance()
    expect(instance.addSeries).toHaveBeenCalledWith(
      LineSeriesToken,
      expect.objectContaining({ priceFormat: { type: 'price', precision: 4, minMove: 0.0001 } }),
    )
  })

  it('never sets attributionLogo to false', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar()]} />)

    const [, options] = createChartMock.mock.calls[0] as [HTMLElement, { attributionLogo?: boolean }]
    expect(options.attributionLogo).not.toBe(false)
  })
})

describe('HistoricalPriceChart - data conversion and ordering', () => {
  it('converts the Decimal close string to a plain number only for plotting', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar({ close: '0.0001' })]} />)

    const instance = currentInstance()
    expect(instance.series.setData).toHaveBeenCalledWith([{ time: '2026-01-05', value: 0.0001 }])
  })

  it('passes session_date through verbatim as the chart time, never a Date object', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar({ session_date: '2026-12-04' })]} />)

    const instance = currentInstance()
    const [point] = instance.series.setData.mock.calls[0][0]
    expect(point.time).toBe('2026-12-04')
    expect(typeof point.time).toBe('string')
  })

  it('preserves ascending input order without re-sorting', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '101.0000' }),
      makeBar({ session_date: '2026-01-07', close: '102.0000' }),
    ]
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    const instance = currentInstance()
    expect(instance.series.setData).toHaveBeenCalledWith([
      { time: '2026-01-05', value: 100 },
      { time: '2026-01-06', value: 101 },
      { time: '2026-01-07', value: 102 },
    ])
  })
})

describe('HistoricalPriceChart - viewport and updates', () => {
  it('calls fitContent after the initial data load', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar()]} />)

    expect(currentInstance().fitContent).toHaveBeenCalled()
  })

  it('updates the existing series when bars change, without recreating the chart', () => {
    const { rerender } = render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar({ close: '100.0000' })]} />)

    rerender(<HistoricalPriceChart symbol="AAPL" bars={[makeBar({ close: '200.0000' })]} />)

    expect(createChartMock).toHaveBeenCalledTimes(1)
    const instance = currentInstance()
    expect(instance.series.setData).toHaveBeenCalledTimes(2)
    expect(instance.fitContent).toHaveBeenCalledTimes(2)
  })

  it('shows a visible marker for a single-bar dataset', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar()]} />)

    expect(currentInstance().series.applyOptions).toHaveBeenCalledWith({ pointMarkersVisible: true })
  })

  it('does not enable point markers for a normal multi-bar dataset', () => {
    render(
      <HistoricalPriceChart
        symbol="AAPL"
        bars={[makeBar({ session_date: '2026-01-05' }), makeBar({ session_date: '2026-01-06' })]}
      />,
    )

    expect(currentInstance().series.applyOptions).toHaveBeenCalledWith({ pointMarkersVisible: false })
  })

  it('handles an empty bars array safely', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[]} />)

    expect(currentInstance().series.setData).toHaveBeenCalledWith([])
    expect(screen.getByText('No data')).toBeInTheDocument()
  })
})

describe('HistoricalPriceChart - crosshair inspection', () => {
  it('defaults the readout to the latest bar before any hover', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-12-04', close: '345.7300' }),
    ]
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    expect(screen.getByText('Dec 4, 2026 · Close: $345.7300')).toBeInTheDocument()
  })

  it('shows the exact Decimal-string close of the hovered bar, looked up from the original data', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '0.0001' }),
    ]
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireCrosshairMove(currentInstance().crosshairHandler, { time: '2026-01-06', seriesData: new Map() })

    expect(screen.getByText('Jan 6, 2026 · Close: $0.0001')).toBeInTheDocument()
  })

  it('reverts to the default (latest bar) when the pointer leaves the chart', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '101.0000' }),
    ]
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireCrosshairMove(currentInstance().crosshairHandler, { time: '2026-01-05', seriesData: new Map() })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    fireCrosshairMove(currentInstance().crosshairHandler, { time: undefined, seriesData: new Map() })
    expect(screen.getByText('Jan 6, 2026 · Close: $101.0000')).toBeInTheDocument()
  })

  it('discards a stale hover after the bars change to a different security, without any reset effect', () => {
    const aaplBars = [makeBar({ session_date: '2026-01-05', close: '100.0000' })]
    const msftBars = [makeBar({ session_date: '2026-01-05', close: '400.0000' })]
    const { rerender } = render(<HistoricalPriceChart symbol="AAPL" bars={aaplBars} />)

    fireCrosshairMove(currentInstance().crosshairHandler, { time: '2026-01-05', seriesData: new Map() })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    rerender(<HistoricalPriceChart symbol="MSFT" bars={msftBars} />)

    // Same session_date exists in both datasets -- a naive existence check
    // would wrongly keep showing it. Reference identity against the
    // dataset it was captured from is what correctly falls back here.
    expect(screen.getByText('Jan 5, 2026 · Close: $400.0000')).toBeInTheDocument()
    expect(screen.queryByText('Jan 5, 2026 · Close: $100.0000')).not.toBeInTheDocument()
  })

  it("does not let the long-lived crosshair handler capture outdated bars", () => {
    const firstBars = [makeBar({ session_date: '2026-01-05', close: '100.0000' })]
    const secondBars = [makeBar({ session_date: '2026-01-06', close: '200.0000' })]
    const { rerender } = render(<HistoricalPriceChart symbol="AAPL" bars={firstBars} />)

    rerender(<HistoricalPriceChart symbol="AAPL" bars={secondBars} />)

    // The handler registered at creation time must still resolve against
    // the *current* bars, not the ones present when it was subscribed.
    fireCrosshairMove(currentInstance().crosshairHandler, { time: '2026-01-06', seriesData: new Map() })
    expect(screen.getByText('Jan 6, 2026 · Close: $200.0000')).toBeInTheDocument()
  })
})

describe('HistoricalPriceChart - cleanup', () => {
  it('unsubscribes the crosshair handler and removes the chart on unmount', () => {
    const { unmount } = render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar()]} />)
    const instance = currentInstance()

    unmount()

    expect(instance.unsubscribeCrosshairMove).toHaveBeenCalledTimes(1)
    expect(instance.remove).toHaveBeenCalledTimes(1)
  })

  it('reaches exactly one live chart under StrictMode double-invoked effects', () => {
    render(
      <StrictMode>
        <HistoricalPriceChart symbol="AAPL" bars={[makeBar({ close: '345.7300', session_date: '2026-12-04' })]} />
      </StrictMode>,
    )

    // Not a fixed count of 1 (StrictMode may create and remove an extra
    // throwaway instance) -- the real invariant is "created minus removed
    // nets to exactly one live chart."
    const created = createChartMock.mock.calls.length
    const removed = chartInstances.reduce((total, instance) => total + instance.remove.mock.calls.length, 0)
    expect(created - removed).toBe(1)
    expect(screen.getByText('Dec 4, 2026 · Close: $345.7300')).toBeInTheDocument()
  })
})
