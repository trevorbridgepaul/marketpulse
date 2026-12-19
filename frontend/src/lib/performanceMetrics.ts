/**
 * Pure, presentation-free financial performance calculations over the
 * ascending `DailyBar[]` the historical-bars API already returns for
 * whatever security/date range is currently selected -- no fetching, no
 * JSX, nothing beyond the decimal-safe math itself.
 *
 * All arithmetic uses scaled `bigint` fixed-point values, never `Number`
 * or `parseFloat` -- see `parseDecimalToScaledBigInt` below. `bigint`
 * never appears in `PerformanceMetrics`: `JSON.stringify` cannot
 * serialize a bigint (it throws `TypeError`), so every result is
 * converted back to a plain decimal string before leaving this module.
 *
 * Every metric refers exclusively to the given `bars` array -- "latest"
 * means the latest bar *in that array*, not necessarily the newest date
 * in the whole database, and daily change compares the last two bars in
 * the array regardless of any calendar gap (a weekend, a holiday)
 * between their session dates.
 */

import type { DailyBar } from '../api/types'

const PRICE_SCALE = 4
const PERCENT_SCALE = 2

export interface PerformanceMetrics {
  /** The last bar's close, as a 4-decimal string. Always present. */
  latestClose: string
  /** Last close minus the previous bar's close. `undefined` with fewer than 2 bars. */
  dailyChangeAbsolute: string | undefined
  /** Daily change as a percentage of the previous close, to 2 decimals. `undefined` with fewer than 2 bars. */
  dailyChangePercent: string | undefined
  /** (Last close - first close) / first close, to 2 decimals. `undefined` with fewer than 2 bars -- a single bar has no period to return over, and this is deliberately not reported as "0.00". */
  periodReturnPercent: string | undefined
  /** The highest `high` across every bar in the array. Always present. */
  periodHigh: string
  /** The lowest `low` across every bar in the array. Always present. */
  periodLow: string
}

/**
 * `undefined` only when `bars` is empty. Never mutates `bars`.
 *
 * Assumes the existing API contract: every price field is already a
 * validated decimal string (enforced upstream by `assertDecimalString`
 * in `api/marketDataApi.ts`), so a malformed value here indicates that
 * contract was violated -- this throws rather than guessing at a value.
 */
export function computePerformanceMetrics(bars: readonly DailyBar[]): PerformanceMetrics | undefined {
  if (bars.length === 0) {
    return undefined
  }

  const latestCloseScaled = parsePriceToScaledBigInt(bars[bars.length - 1].close)
  const firstCloseScaled = parsePriceToScaledBigInt(bars[0].close)

  let periodHighScaled = parsePriceToScaledBigInt(bars[0].high)
  let periodLowScaled = parsePriceToScaledBigInt(bars[0].low)
  for (let i = 1; i < bars.length; i += 1) {
    const highScaled = parsePriceToScaledBigInt(bars[i].high)
    const lowScaled = parsePriceToScaledBigInt(bars[i].low)
    if (highScaled > periodHighScaled) periodHighScaled = highScaled
    if (lowScaled < periodLowScaled) periodLowScaled = lowScaled
  }

  let dailyChangeAbsolute: string | undefined
  let dailyChangePercent: string | undefined
  let periodReturnPercent: string | undefined

  if (bars.length >= 2) {
    const previousCloseScaled = parsePriceToScaledBigInt(bars[bars.length - 2].close)
    const dailyChangeScaled = latestCloseScaled - previousCloseScaled
    dailyChangeAbsolute = formatScaledBigIntToDecimal(dailyChangeScaled, PRICE_SCALE)
    dailyChangePercent = formatPercent(dailyChangeScaled, previousCloseScaled)
    periodReturnPercent = formatPercent(latestCloseScaled - firstCloseScaled, firstCloseScaled)
  }

  return {
    latestClose: formatScaledBigIntToDecimal(latestCloseScaled, PRICE_SCALE),
    dailyChangeAbsolute,
    dailyChangePercent,
    periodReturnPercent,
    periodHigh: formatScaledBigIntToDecimal(periodHighScaled, PRICE_SCALE),
    periodLow: formatScaledBigIntToDecimal(periodLowScaled, PRICE_SCALE),
  }
}

// --- internal, decimal-safe fixed-point helpers --------------------------
// Kept private: this module's public surface is one function and one
// result type, not a general-purpose decimal-math library.

function parsePriceToScaledBigInt(value: string): bigint {
  return parseDecimalToScaledBigInt(value, PRICE_SCALE)
}

const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/

function parseDecimalToScaledBigInt(value: string, scale: number): bigint {
  const match = DECIMAL_PATTERN.exec(value)
  if (!match) {
    throw new Error(`"${value}" is not a decimal number`)
  }
  const [, sign, integerPart, fractionPart = ''] = match
  if (fractionPart.length > scale) {
    throw new Error(`"${value}" has more than ${scale} fractional digits`)
  }
  const magnitude = BigInt(integerPart + fractionPart.padEnd(scale, '0'))
  return sign ? -magnitude : magnitude
}

function formatScaledBigIntToDecimal(scaled: bigint, scale: number): string {
  const factor = 10n ** BigInt(scale)
  const negative = scaled < 0n
  const absolute = negative ? -scaled : scaled
  const integerPart = absolute / factor
  const fractionPart = (absolute % factor).toString().padStart(scale, '0')
  return `${negative ? '-' : ''}${integerPart}.${fractionPart}`
}

/**
 * `numerator`/`denominator` are both PRICE_SCALE-scaled, which cancels
 * in their ratio -- so this works for any price-scaled pair, not one
 * specific metric. Returns `undefined` (never `Infinity`/`NaN`, and
 * never silently `"0.00"`) when `denominator` is zero -- a case the
 * database's own `CHECK (close > 0)` constraint should make
 * unreachable for real data, but this never assumes that.
 */
function formatPercent(numerator: bigint, denominator: bigint): string | undefined {
  if (denominator === 0n) {
    return undefined
  }
  const percentHundredths = roundDivide(numerator * 10000n, denominator)
  return formatScaledBigIntToDecimal(percentHundredths, PERCENT_SCALE)
}

/**
 * Integer division rounded to the nearest integer, ties rounding away
 * from zero (2.5 -> 3, -2.5 -> -3) -- one fixed, deterministic rule,
 * not whatever `Math.round` on a float division would happen to do.
 */
function roundDivide(numerator: bigint, denominator: bigint): bigint {
  const negative = (numerator < 0n) !== (denominator < 0n)
  const absNumerator = numerator < 0n ? -numerator : numerator
  const absDenominator = denominator < 0n ? -denominator : denominator
  const quotient = absNumerator / absDenominator
  const remainder = absNumerator % absDenominator
  const roundedAbs = remainder * 2n >= absDenominator ? quotient + 1n : quotient
  return negative ? -roundedAbs : roundedAbs
}
