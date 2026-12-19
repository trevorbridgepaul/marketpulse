import type { DailyBar } from '../api/types'
import { computePerformanceMetrics } from '../lib/performanceMetrics'
import { formatDecimalPrice } from '../lib/formatPrice'

interface PerformanceMetricsProps {
  bars: DailyBar[]
}

type Tone = 'positive' | 'negative' | 'neutral'

const ZERO_PATTERN = /^0(\.0+)?$/

// `computePerformanceMetrics` never produces "-0.0000"/"-0.00" (an exact
// zero is always unsigned) -- so a leading "-" always means genuinely
// negative, and anything else is positive unless it's exactly zero.
function splitSign(value: string): { tone: Tone; magnitude: string } {
  if (value.startsWith('-')) {
    return { tone: 'negative', magnitude: value.slice(1) }
  }
  return { tone: ZERO_PATTERN.test(value) ? 'neutral' : 'positive', magnitude: value }
}

function signPrefix(tone: Tone): string {
  return tone === 'positive' ? '+' : tone === 'negative' ? '-' : ''
}

// The calculation layer never includes a "$" or a "%" -- those are added
// here, in presentation, not in frontend/src/lib/performanceMetrics.ts.
function formatSignedPrice(value: string | undefined): { tone: Tone; text: string } {
  if (value === undefined) {
    return { tone: 'neutral', text: 'N/A' }
  }
  const { tone, magnitude } = splitSign(value)
  return { tone, text: `${signPrefix(tone)}${formatDecimalPrice(magnitude)}` }
}

function formatSignedPercent(value: string | undefined): { tone: Tone; text: string } {
  if (value === undefined) {
    return { tone: 'neutral', text: 'N/A' }
  }
  const { tone, magnitude } = splitSign(value)
  return { tone, text: `${signPrefix(tone)}${magnitude}%` }
}

function PerformanceMetrics({ bars }: PerformanceMetricsProps) {
  const metrics = computePerformanceMetrics(bars)
  if (!metrics) {
    return null
  }

  const dailyChangeAmount = formatSignedPrice(metrics.dailyChangeAbsolute)
  const dailyChangePercent = formatSignedPercent(metrics.dailyChangePercent)
  const periodReturn = formatSignedPercent(metrics.periodReturnPercent)

  const dailyChangeText =
    metrics.dailyChangeAbsolute === undefined
      ? 'N/A'
      : `${dailyChangeAmount.text} (${dailyChangePercent.text})`
  // Amount and percent of the same change always share a sign; the
  // amount's tone (or neutral, when there's nothing to show) drives the
  // one combined cell's color.
  const dailyChangeTone = metrics.dailyChangeAbsolute === undefined ? 'neutral' : dailyChangeAmount.tone

  return (
    <section className="performance-metrics" aria-label="Performance metrics for the selected range">
      <dl className="price-summary__grid">
        <div>
          <dt>Daily Change</dt>
          <dd className={`performance-metrics__value performance-metrics__value--${dailyChangeTone}`}>
            {dailyChangeText}
          </dd>
        </div>
        <div>
          <dt>Period Return</dt>
          <dd className={`performance-metrics__value performance-metrics__value--${periodReturn.tone}`}>
            {periodReturn.text}
          </dd>
        </div>
        <div>
          <dt>Period High</dt>
          <dd>{formatDecimalPrice(metrics.periodHigh)}</dd>
        </div>
        <div>
          <dt>Period Low</dt>
          <dd>{formatDecimalPrice(metrics.periodLow)}</dd>
        </div>
      </dl>
      <p className="performance-metrics__note">
        Period return reflects unadjusted close-to-close price change only, excluding dividends.
      </p>
    </section>
  )
}

export default PerformanceMetrics
