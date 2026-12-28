import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { ComparisonSeries } from '../lib/comparisonReturns'
import { colorForSymbol } from '../lib/chartColors'
import ComparisonChart from './ComparisonChart'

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

  interface SeriesInstance {
    setData: ReturnType<typeof vi.fn>
    applyOptions: ReturnType<typeof vi.fn>
    options: unknown
  }

  const instances: Array<{
    addSeries: ReturnType<typeof vi.fn>
    removeSeries: ReturnType<typeof vi.fn>
    subscribeCrosshairMove: ReturnType<typeof vi.fn>
    unsubscribeCrosshairMove: ReturnType<typeof vi.fn>
    setCrosshairPosition: ReturnType<typeof vi.fn>
    clearCrosshairPosition: ReturnType<typeof vi.fn>
    timeScale: ReturnType<typeof vi.fn>
    remove: ReturnType<typeof vi.fn>
    fitContent: ReturnType<typeof vi.fn>
    seriesInstances: SeriesInstance[]
    crosshairHandler: ((param: unknown) => void) | undefined
    options: unknown
  }> = []

  const factory = vi.fn((_container: HTMLElement, options: unknown) => {
    const fitContent = vi.fn()
    const seriesInstances: SeriesInstance[] = []

    const instance = {
      addSeries: vi.fn((_definition: unknown, seriesOptions: unknown) => {
        const seriesInstance: SeriesInstance = { setData: vi.fn(), applyOptions: vi.fn(), options: seriesOptions }
        seriesInstances.push(seriesInstance)
        return seriesInstance
      }),
      removeSeries: vi.fn((seriesApi: unknown) => {
        const index = seriesInstances.indexOf(seriesApi as SeriesInstance)
        if (index >= 0) {
          seriesInstances.splice(index, 1)
        }
      }),
      subscribeCrosshairMove: vi.fn((handler: (param: unknown) => void) => {
        instance.crosshairHandler = handler
      }),
      unsubscribeCrosshairMove: vi.fn(),
      setCrosshairPosition: vi.fn(),
      clearCrosshairPosition: vi.fn(),
      timeScale: vi.fn(() => ({ fitContent })),
      remove: vi.fn(),
      fitContent,
      seriesInstances,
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

function currentInstance() {
  return chartInstances[chartInstances.length - 1]
}

function makeSeries(symbol: string, points: Array<[string, string]>): ComparisonSeries {
  return { symbol, points: points.map(([sessionDate, returnPercent]) => ({ sessionDate, returnPercent })) }
}

beforeEach(() => {
  chartInstances.length = 0
  createChartMock.mockClear()
})

describe('ComparisonChart - creation', () => {
  it('creates exactly one chart on mount, with autoSize enabled', () => {
    render(<ComparisonChart series={[makeSeries('AAPL', [['2026-01-05', '0.00']])]} baselineDate="2026-01-05" />)

    expect(createChartMock).toHaveBeenCalledTimes(1)
    const [, options] = createChartMock.mock.calls[0] as [HTMLElement, { autoSize?: boolean }]
    expect(options.autoSize).toBe(true)
  })

  it('never sets attributionLogo to false', () => {
    render(<ComparisonChart series={[makeSeries('AAPL', [['2026-01-05', '0.00']])]} baselineDate="2026-01-05" />)

    const [, options] = createChartMock.mock.calls[0] as [HTMLElement, { attributionLogo?: boolean }]
    expect(options.attributionLogo).not.toBe(false)
  })

  it('adds exactly one LineSeries per security, with percent price formatting', () => {
    const series = [
      makeSeries('AAPL', [['2026-01-05', '0.00']]),
      makeSeries('MSFT', [['2026-01-05', '0.00']]),
      makeSeries('NVDA', [['2026-01-05', '0.00']]),
    ]
    render(<ComparisonChart series={series} baselineDate="2026-01-05" />)

    const instance = currentInstance()
    expect(instance.addSeries).toHaveBeenCalledTimes(3)
    for (const call of instance.addSeries.mock.calls) {
      expect(call[0]).toBe(LineSeriesToken)
      expect((call[1] as { priceFormat?: unknown }).priceFormat).toEqual({ type: 'percent' })
    }
  })

  it('assigns each series a color via the deterministic colorForSymbol mapping', () => {
    const series = [makeSeries('AAPL', [['2026-01-05', '0.00']]), makeSeries('MSFT', [['2026-01-05', '0.00']])]
    render(<ComparisonChart series={series} baselineDate="2026-01-05" />)

    const instance = currentInstance()
    expect((instance.addSeries.mock.calls[0][1] as { color?: unknown }).color).toBe(colorForSymbol('AAPL'))
    expect((instance.addSeries.mock.calls[1][1] as { color?: unknown }).color).toBe(colorForSymbol('MSFT'))
  })

  it('retains the same color for a symbol regardless of its position in the series array', () => {
    const inOneOrder = [makeSeries('AAPL', [['2026-01-05', '0.00']]), makeSeries('MSFT', [['2026-01-05', '0.00']])]
    render(<ComparisonChart series={inOneOrder} baselineDate="2026-01-05" />)
    const firstInstance = currentInstance()
    const aaplColorFirst = (firstInstance.addSeries.mock.calls[0][1] as { color?: unknown }).color

    const inReversedOrder = [
      makeSeries('MSFT', [['2026-01-05', '0.00']]),
      makeSeries('AAPL', [['2026-01-05', '0.00']]),
    ]
    render(<ComparisonChart series={inReversedOrder} baselineDate="2026-01-05" />)
    const secondInstance = currentInstance()
    const aaplColorSecond = (secondInstance.addSeries.mock.calls[1][1] as { color?: unknown }).color

    expect(aaplColorFirst).toBe(aaplColorSecond)
    expect(aaplColorFirst).toBe(colorForSymbol('AAPL'))
  })
})

describe('ComparisonChart - data conversion', () => {
  it('converts each point\'s decimal returnPercent string to a plain number only for plotting', () => {
    const series = [
      makeSeries('AAPL', [
        ['2026-01-05', '0.00'],
        ['2026-01-06', '12.34'],
        ['2026-01-07', '-3.21'],
      ]),
    ]
    render(<ComparisonChart series={series} baselineDate="2026-01-05" />)

    const instance = currentInstance()
    expect(instance.seriesInstances[0].setData).toHaveBeenCalledWith([
      { time: '2026-01-05', value: 0 },
      { time: '2026-01-06', value: 12.34 },
      { time: '2026-01-07', value: -3.21 },
    ])
  })

  it('calls fitContent after the initial data load', () => {
    render(<ComparisonChart series={[makeSeries('AAPL', [['2026-01-05', '0.00']])]} baselineDate="2026-01-05" />)

    expect(currentInstance().fitContent).toHaveBeenCalled()
  })
})

describe('ComparisonChart - series lifecycle', () => {
  it('adds a new LineSeries when a security is added, without touching the existing one', () => {
    const { rerender } = render(
      <ComparisonChart series={[makeSeries('AAPL', [['2026-01-05', '0.00']])]} baselineDate="2026-01-05" />,
    )
    const instance = currentInstance()
    expect(instance.addSeries).toHaveBeenCalledTimes(1)

    rerender(
      <ComparisonChart
        series={[makeSeries('AAPL', [['2026-01-05', '0.00']]), makeSeries('MSFT', [['2026-01-05', '0.00']])]}
        baselineDate="2026-01-05"
      />,
    )

    expect(createChartMock).toHaveBeenCalledTimes(1)
    expect(instance.addSeries).toHaveBeenCalledTimes(2)
    expect(instance.removeSeries).not.toHaveBeenCalled()
  })

  it('removes the LineSeries for a security that is no longer selected', () => {
    const { rerender } = render(
      <ComparisonChart
        series={[makeSeries('AAPL', [['2026-01-05', '0.00']]), makeSeries('MSFT', [['2026-01-05', '0.00']])]}
        baselineDate="2026-01-05"
      />,
    )
    const instance = currentInstance()
    const msftSeriesApi = instance.seriesInstances[1]

    rerender(<ComparisonChart series={[makeSeries('AAPL', [['2026-01-05', '0.00']])]} baselineDate="2026-01-05" />)

    expect(instance.removeSeries).toHaveBeenCalledWith(msftSeriesApi)
    expect(instance.seriesInstances).toHaveLength(1)
  })

  it('never creates a duplicate series for a security that remains selected across rerenders', () => {
    const { rerender } = render(
      <ComparisonChart series={[makeSeries('AAPL', [['2026-01-05', '0.00']])]} baselineDate="2026-01-05" />,
    )
    const instance = currentInstance()

    rerender(<ComparisonChart series={[makeSeries('AAPL', [['2026-01-06', '1.00']])]} baselineDate="2026-01-05" />)
    rerender(<ComparisonChart series={[makeSeries('AAPL', [['2026-01-07', '2.00']])]} baselineDate="2026-01-05" />)

    expect(instance.addSeries).toHaveBeenCalledTimes(1)
    expect(instance.removeSeries).not.toHaveBeenCalled()
    // The one series instance still gets fresh data on every rerender.
    expect(instance.seriesInstances[0].setData).toHaveBeenCalledTimes(3)
  })

  it('does not recreate the chart instance across rerenders', () => {
    const { rerender } = render(
      <ComparisonChart series={[makeSeries('AAPL', [['2026-01-05', '0.00']])]} baselineDate="2026-01-05" />,
    )

    rerender(
      <ComparisonChart
        series={[makeSeries('AAPL', [['2026-01-05', '0.00']]), makeSeries('MSFT', [['2026-01-05', '0.00']])]}
        baselineDate="2026-01-05"
      />,
    )
    rerender(<ComparisonChart series={[makeSeries('MSFT', [['2026-01-05', '0.00']])]} baselineDate="2026-01-05" />)

    expect(createChartMock).toHaveBeenCalledTimes(1)
  })

  it('handles an empty series array safely, with no series added and a "No data" caption', () => {
    render(<ComparisonChart series={[]} baselineDate="2026-01-05" />)

    expect(currentInstance().addSeries).not.toHaveBeenCalled()
    expect(screen.getByText('No data')).toBeInTheDocument()
  })
})

describe('ComparisonChart - legend and hover readout', () => {
  it('renders a legend entry with the symbol and its color for each security', () => {
    const series = [makeSeries('AAPL', [['2026-01-05', '0.00']]), makeSeries('MSFT', [['2026-01-05', '0.00']])]
    render(<ComparisonChart series={series} baselineDate="2026-01-05" />)

    expect(screen.getByText('AAPL')).toBeInTheDocument()
    expect(screen.getByText('MSFT')).toBeInTheDocument()
  })

  it('defaults the readout to each security\'s latest point, dated, before any hover', () => {
    const series = [
      makeSeries('AAPL', [
        ['2026-01-05', '0.00'],
        ['2026-01-06', '5.25'],
      ]),
      makeSeries('MSFT', [
        ['2026-01-05', '0.00'],
        ['2026-01-06', '-1.10'],
      ]),
    ]
    render(<ComparisonChart series={series} baselineDate="2026-01-05" />)

    expect(screen.getByText('Jan 6, 2026: +5.25%')).toBeInTheDocument()
    expect(screen.getByText('Jan 6, 2026: -1.10%')).toBeInTheDocument()
    expect(screen.getByText('Since Jan 5, 2026')).toBeInTheDocument()
  })

  it('shows each security\'s own latest date when they differ from one another', () => {
    const series = [
      // AAPL's latest observed session is 01-07...
      makeSeries('AAPL', [
        ['2026-01-05', '0.00'],
        ['2026-01-06', '4.00'],
        ['2026-01-07', '5.25'],
      ]),
      // ...but NVDA has no bar on 01-07 (a single-security data gap), so
      // its own latest observed session is still 01-06.
      makeSeries('NVDA', [
        ['2026-01-05', '0.00'],
        ['2026-01-06', '3.20'],
      ]),
    ]
    render(<ComparisonChart series={series} baselineDate="2026-01-05" />)

    expect(screen.getByText('Jan 7, 2026: +5.25%')).toBeInTheDocument()
    expect(screen.getByText('Jan 6, 2026: +3.20%')).toBeInTheDocument()
  })

  it('shows the hovered date once in the caption and each security\'s exact recorded return, signed, on crosshair move', () => {
    const series = [
      makeSeries('AAPL', [
        ['2026-01-05', '0.00'],
        ['2026-01-06', '5.25'],
      ]),
      makeSeries('MSFT', [
        ['2026-01-05', '0.00'],
        ['2026-01-06', '-1.10'],
      ]),
    ]
    render(<ComparisonChart series={series} baselineDate="2026-01-05" />)

    const instance = currentInstance()
    fireCrosshairMove(instance.crosshairHandler, { time: '2026-01-06', seriesData: new Map() })

    expect(screen.getByText('Jan 6, 2026')).toBeInTheDocument()
    // No per-row date while hovering -- the caption already states the
    // one shared date every row's value refers to.
    expect(screen.getByText('+5.25%')).toBeInTheDocument()
    expect(screen.getByText('-1.10%')).toBeInTheDocument()
    expect(screen.queryByText(/2026.*5\.25%/)).not.toBeInTheDocument()
  })

  it('shows N/A for a security with no observation on the hovered date, never a fabricated value', () => {
    const series = [
      makeSeries('AAPL', [
        ['2026-01-05', '0.00'],
        ['2026-01-06', '5.25'],
        ['2026-01-07', '6.00'],
      ]),
      // MSFT has no bar on 01-06 -- a genuine single-security data gap.
      // Its own `points` array simply has no entry for that date, which
      // is exactly what the chart was given via setData (no forward-fill).
      makeSeries('MSFT', [
        ['2026-01-05', '0.00'],
        ['2026-01-07', '-1.10'],
      ]),
    ]
    render(<ComparisonChart series={series} baselineDate="2026-01-05" />)

    const instance = currentInstance()
    fireCrosshairMove(instance.crosshairHandler, { time: '2026-01-06', seriesData: new Map() })

    expect(screen.getByText('+5.25%')).toBeInTheDocument()
    expect(screen.getByText('N/A')).toBeInTheDocument()
    // Must not show MSFT's 01-05 or 01-07 value as if it applied to 01-06.
    expect(screen.queryByText('0.00%')).not.toBeInTheDocument()
    expect(screen.queryByText('-1.10%')).not.toBeInTheDocument()
  })

  it('reverts to each security\'s dated latest point when the pointer leaves the chart', () => {
    const series = [makeSeries('AAPL', [['2026-01-05', '0.00'], ['2026-01-06', '5.25']])]
    render(<ComparisonChart series={series} baselineDate="2026-01-05" />)

    const instance = currentInstance()
    fireCrosshairMove(instance.crosshairHandler, { time: '2026-01-05', seriesData: new Map() })
    expect(screen.getByText('Jan 5, 2026')).toBeInTheDocument()
    expect(screen.getByText('0.00%')).toBeInTheDocument()

    fireCrosshairMove(instance.crosshairHandler, { time: undefined, seriesData: new Map() })

    expect(screen.getByText('Since Jan 5, 2026')).toBeInTheDocument()
    expect(screen.getByText('Jan 6, 2026: +5.25%')).toBeInTheDocument()
  })

  it('discards a stale hover after the series prop changes, without any reset effect', () => {
    const aaplSeries = [makeSeries('AAPL', [['2026-01-05', '0.00'], ['2026-01-06', '5.00']])]
    const { rerender } = render(<ComparisonChart series={aaplSeries} baselineDate="2026-01-05" />)

    const instance = currentInstance()
    fireCrosshairMove(instance.crosshairHandler, { time: '2026-01-06', seriesData: new Map() })
    expect(screen.getByText('Jan 6, 2026')).toBeInTheDocument()

    const newSeries = [makeSeries('MSFT', [['2026-01-05', '0.00'], ['2026-01-06', '9.00']])]
    rerender(<ComparisonChart series={newSeries} baselineDate="2026-01-05" />)

    // The stale AAPL hover must not persist now that MSFT is the only
    // series; it falls back to MSFT's dated latest point.
    expect(screen.getByText('Since Jan 5, 2026')).toBeInTheDocument()
    expect(screen.getByText('Jan 6, 2026: +9.00%')).toBeInTheDocument()
  })
})

describe('ComparisonChart - cleanup', () => {
  it('unsubscribes the crosshair handler and removes the chart on unmount', () => {
    const { unmount } = render(
      <ComparisonChart series={[makeSeries('AAPL', [['2026-01-05', '0.00']])]} baselineDate="2026-01-05" />,
    )
    const instance = currentInstance()

    unmount()

    expect(instance.unsubscribeCrosshairMove).toHaveBeenCalledTimes(1)
    expect(instance.remove).toHaveBeenCalledTimes(1)
  })
})
