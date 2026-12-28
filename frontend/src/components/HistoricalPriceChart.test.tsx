import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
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
    setCrosshairPosition: ReturnType<typeof vi.fn>
    clearCrosshairPosition: ReturnType<typeof vi.fn>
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
      setCrosshairPosition: vi.fn(),
      clearCrosshairPosition: vi.fn(),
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

function chartContainer() {
  return screen.getByRole('group')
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

describe('HistoricalPriceChart - keyboard focus and accessible instructions', () => {
  it('is focusable and exposes an accessible name including the symbol and keyboard instructions', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar()]} />)

    const container = chartContainer()
    expect(container).toHaveAttribute('tabIndex', '0')
    expect(container.getAttribute('aria-label')).toContain('AAPL')
    expect(container.getAttribute('aria-label')).toMatch(/arrow keys/i)
    expect(container.getAttribute('aria-label')).toMatch(/home/i)
    expect(container.getAttribute('aria-label')).toMatch(/escape/i)
  })

  it('shows the existing latest-bar readout before any keyboard interaction', () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '101.0000' }),
    ]
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    expect(screen.getByText('Jan 6, 2026 · Close: $101.0000')).toBeInTheDocument()
  })
})

describe('HistoricalPriceChart - keyboard navigation', () => {
  const bars = [
    makeBar({ session_date: '2026-01-05', close: '100.0000' }),
    makeBar({ session_date: '2026-01-06', close: '101.0000' }),
    makeBar({ session_date: '2026-01-07', close: '102.0000' }),
  ]

  it('ArrowLeft from no selection lands on the second-to-last observation', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'ArrowLeft' })

    expect(screen.getByText('Jan 6, 2026 · Close: $101.0000')).toBeInTheDocument()
  })

  it('ArrowRight from no selection lands on the last observation', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'ArrowRight' })

    expect(screen.getByText('Jan 7, 2026 · Close: $102.0000')).toBeInTheDocument()
  })

  it('steps backward and forward through observations across repeated presses', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'ArrowLeft' }) // -> Jan 6
    fireEvent.keyDown(chartContainer(), { key: 'ArrowLeft' }) // -> Jan 5
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    fireEvent.keyDown(chartContainer(), { key: 'ArrowRight' }) // -> Jan 6
    expect(screen.getByText('Jan 6, 2026 · Close: $101.0000')).toBeInTheDocument()
  })

  it('Home jumps to the first observation, End jumps to the last', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    fireEvent.keyDown(chartContainer(), { key: 'End' })
    expect(screen.getByText('Jan 7, 2026 · Close: $102.0000')).toBeInTheDocument()
  })

  it('clamps at the first and last observation without wrapping', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    fireEvent.keyDown(chartContainer(), { key: 'ArrowLeft' })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    fireEvent.keyDown(chartContainer(), { key: 'End' })
    fireEvent.keyDown(chartContainer(), { key: 'ArrowRight' })
    expect(screen.getByText('Jan 7, 2026 · Close: $102.0000')).toBeInTheDocument()
  })

  it('prevents default only for the handled navigation keys, not for Tab', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    const arrowResult = fireEvent.keyDown(chartContainer(), { key: 'ArrowRight' })
    const tabResult = fireEvent.keyDown(chartContainer(), { key: 'Tab' })

    // fireEvent returns `false` when preventDefault() was called, `true`
    // otherwise -- matching native dispatchEvent semantics.
    expect(arrowResult).toBe(false)
    expect(tabResult).toBe(true)
  })

  it('a single-point dataset clamps on every key with no crash', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[makeBar({ session_date: '2026-01-05', close: '100.0000' })]} />)

    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
      fireEvent.keyDown(chartContainer(), { key })
      expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()
    }
  })

  it('handles an empty bars array defensively -- no crash, "No data" shown, every key a no-op', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={[]} />)

    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape']) {
      expect(() => fireEvent.keyDown(chartContainer(), { key })).not.toThrow()
    }
    expect(screen.getByText('No data')).toBeInTheDocument()
  })
})

describe('HistoricalPriceChart - clearing keyboard selection', () => {
  const bars = [
    makeBar({ session_date: '2026-01-05', close: '100.0000' }),
    makeBar({ session_date: '2026-01-06', close: '101.0000' }),
  ]

  it('Escape clears the keyboard selection, reverting to the latest-bar readout', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    fireEvent.keyDown(chartContainer(), { key: 'Escape' })
    expect(screen.getByText('Jan 6, 2026 · Close: $101.0000')).toBeInTheDocument()
  })

  it('blurring the chart clears the keyboard selection', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    fireEvent.blur(chartContainer())
    expect(screen.getByText('Jan 6, 2026 · Close: $101.0000')).toBeInTheDocument()
  })

  it('navigating again after Escape behaves like a fresh initial navigation', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    fireEvent.keyDown(chartContainer(), { key: 'Escape' })
    fireEvent.keyDown(chartContainer(), { key: 'ArrowLeft' })

    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()
  })
})

describe('HistoricalPriceChart - crosshair synchronization', () => {
  const bars = [
    makeBar({ session_date: '2026-01-05', close: '100.0000' }),
    makeBar({ session_date: '2026-01-06', close: '101.0000' }),
  ]

  it('positions the crosshair on the series at the keyboard-selected bar', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })

    const instance = currentInstance()
    expect(instance.setCrosshairPosition).toHaveBeenCalledWith(100, '2026-01-05', instance.series)
  })

  it('clears the crosshair when the keyboard selection is cleared via Escape', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    fireEvent.keyDown(chartContainer(), { key: 'Escape' })

    expect(currentInstance().clearCrosshairPosition).toHaveBeenCalled()
  })

  it('clears the crosshair when the chart is blurred', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    fireEvent.blur(chartContainer())

    expect(currentInstance().clearCrosshairPosition).toHaveBeenCalled()
  })

  it('clears a stale crosshair when the bars dataset is replaced', () => {
    const { rerender } = render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    const instance = currentInstance()
    instance.clearCrosshairPosition.mockClear()

    rerender(<HistoricalPriceChart symbol="MSFT" bars={[makeBar({ session_date: '2026-02-01', close: '400.0000' })]} />)

    expect(instance.clearCrosshairPosition).toHaveBeenCalled()
  })

  it('does not call setCrosshairPosition/clearCrosshairPosition while a genuine mouse hover is active', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    const instance = currentInstance()
    fireCrosshairMove(instance.crosshairHandler, { time: '2026-01-05', seriesData: new Map() })
    instance.setCrosshairPosition.mockClear()
    instance.clearCrosshairPosition.mockClear()

    fireEvent.keyDown(chartContainer(), { key: 'ArrowRight' })

    expect(instance.setCrosshairPosition).not.toHaveBeenCalled()
    expect(instance.clearCrosshairPosition).not.toHaveBeenCalled()
  })
})

describe('HistoricalPriceChart - mouse hover and keyboard selection precedence', () => {
  const bars = [
    makeBar({ session_date: '2026-01-05', close: '100.0000' }),
    makeBar({ session_date: '2026-01-06', close: '101.0000' }),
    makeBar({ session_date: '2026-01-07', close: '102.0000' }),
  ]

  it('a genuine mouse hover overrides an existing keyboard selection', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    fireCrosshairMove(currentInstance().crosshairHandler, { time: '2026-01-07', seriesData: new Map() })
    expect(screen.getByText('Jan 7, 2026 · Close: $102.0000')).toBeInTheDocument()
  })

  it('the keyboard selection becomes visible again once the mouse leaves the chart', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    fireCrosshairMove(currentInstance().crosshairHandler, { time: '2026-01-07', seriesData: new Map() })
    expect(screen.getByText('Jan 7, 2026 · Close: $102.0000')).toBeInTheDocument()

    fireCrosshairMove(currentInstance().crosshairHandler, { time: undefined, seriesData: new Map() })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()
  })

  it('restores the visual crosshair to the keyboard selection once a genuine mouse hover ends', () => {
    render(<HistoricalPriceChart symbol="AAPL" bars={bars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' }) // selects 2026-01-05
    const instance = currentInstance()
    instance.setCrosshairPosition.mockClear()

    fireCrosshairMove(instance.crosshairHandler, { time: '2026-01-07', seriesData: new Map() })
    // A genuine hover is active -- our own effect must stay out of the way
    // entirely, never fighting the library's own pointer-driven crosshair.
    expect(instance.setCrosshairPosition).not.toHaveBeenCalled()

    fireCrosshairMove(instance.crosshairHandler, { time: undefined, seriesData: new Map() })
    // Once the genuine hover ends, the crosshair -- not just the text
    // readout -- must be repositioned back onto the keyboard selection.
    expect(instance.setCrosshairPosition).toHaveBeenCalledWith(100, '2026-01-05', instance.series)
  })

  it('a stale hover from a previous dataset never overrides a valid keyboard selection in the current dataset', () => {
    const firstBars = [makeBar({ session_date: '2026-01-05', close: '100.0000' })]
    const secondBars = [
      makeBar({ session_date: '2026-02-01', close: '200.0000' }),
      makeBar({ session_date: '2026-02-02', close: '201.0000' }),
    ]
    const { rerender } = render(<HistoricalPriceChart symbol="AAPL" bars={firstBars} />)

    fireCrosshairMove(currentInstance().crosshairHandler, { time: '2026-01-05', seriesData: new Map() })

    rerender(<HistoricalPriceChart symbol="AAPL" bars={secondBars} />)
    fireEvent.keyDown(chartContainer(), { key: 'Home' })

    expect(screen.getByText('Feb 1, 2026 · Close: $200.0000')).toBeInTheDocument()
  })
})

describe('HistoricalPriceChart - keyboard selection invalidation on dataset replacement', () => {
  it('invalidates a keyboard selection when the bars array is replaced by a new fetch (e.g. a preset or security change)', () => {
    const firstBars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '101.0000' }),
    ]
    const secondBars = [makeBar({ session_date: '2026-03-01', close: '300.0000' })]
    const { rerender } = render(<HistoricalPriceChart symbol="AAPL" bars={firstBars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    rerender(<HistoricalPriceChart symbol="AAPL" bars={secondBars} />)

    expect(screen.getByText('Mar 1, 2026 · Close: $300.0000')).toBeInTheDocument()
  })

  it('does not preserve a stale keyboard selection when the exact same date exists in a replaced dataset', () => {
    const firstBars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '101.0000' }),
    ]
    const secondBars = [
      makeBar({ session_date: '2026-01-05', close: '400.0000' }), // same date, new security's price
      makeBar({ session_date: '2026-01-06', close: '401.0000' }),
    ]
    const { rerender } = render(<HistoricalPriceChart symbol="AAPL" bars={firstBars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' }) // selects 2026-01-05 under AAPL's bars
    rerender(<HistoricalPriceChart symbol="MSFT" bars={secondBars} />)

    // The stale selection must not resurrect just because the same date
    // string exists in the new dataset -- the readout must fall back to
    // the new dataset's own latest bar, not a reused "2026-01-05" lookup.
    expect(screen.getByText('Jan 6, 2026 · Close: $401.0000')).toBeInTheDocument()
  })

  it('a fresh navigation after dataset replacement uses the initial-selection rule, not the stale raw date', () => {
    const firstBars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-06', close: '101.0000' }),
      makeBar({ session_date: '2026-01-07', close: '102.0000' }),
    ]
    const secondBars = [
      makeBar({ session_date: '2026-03-01', close: '300.0000' }),
      makeBar({ session_date: '2026-03-02', close: '301.0000' }),
      makeBar({ session_date: '2026-03-03', close: '302.0000' }),
    ]
    const { rerender } = render(<HistoricalPriceChart symbol="AAPL" bars={firstBars} />)

    fireEvent.keyDown(chartContainer(), { key: 'Home' }) // selects 2026-01-05
    rerender(<HistoricalPriceChart symbol="AAPL" bars={secondBars} />)
    fireEvent.keyDown(chartContainer(), { key: 'ArrowRight' })

    // If the stale raw date were used as "current" despite the dataset
    // swap, this would incorrectly land on the second observation instead
    // of the correct initial-navigation result (the last observation).
    expect(screen.getByText('Mar 3, 2026 · Close: $302.0000')).toBeInTheDocument()
  })
})

describe('HistoricalPriceChart - keyboard behavior under StrictMode', () => {
  it('keyboard navigation works correctly and the chart count invariant still holds under StrictMode', () => {
    render(
      <StrictMode>
        <HistoricalPriceChart
          symbol="AAPL"
          bars={[
            makeBar({ session_date: '2026-01-05', close: '100.0000' }),
            makeBar({ session_date: '2026-01-06', close: '101.0000' }),
          ]}
        />
      </StrictMode>,
    )

    fireEvent.keyDown(chartContainer(), { key: 'Home' })
    expect(screen.getByText('Jan 5, 2026 · Close: $100.0000')).toBeInTheDocument()

    const created = createChartMock.mock.calls.length
    const removed = chartInstances.reduce((total, instance) => total + instance.remove.mock.calls.length, 0)
    expect(created - removed).toBe(1)
  })
})
