/**
 * Shared bigint fixed-point helpers for the decimal-string prices the API
 * returns (e.g. "19.9900") -- never `Number`/`parseFloat` on a value that
 * feeds a financial calculation. Kept intentionally small: this is not a
 * general-purpose decimal-math library, just the primitives every exact
 * price/percent calculation in this app needs.
 *
 * `PRICE_SCALE` (4) mirrors the serialized `Decimal` precision documented
 * in api/types.ts for every DailyBar price field (open/high/low/close).
 */

export const PRICE_SCALE = 4

const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/

export function parseDecimalToScaledBigInt(value: string, scale: number): bigint {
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

export function parsePriceToScaledBigInt(value: string): bigint {
  return parseDecimalToScaledBigInt(value, PRICE_SCALE)
}

export function formatScaledBigIntToDecimal(scaled: bigint, scale: number): string {
  const factor = 10n ** BigInt(scale)
  const negative = scaled < 0n
  const absolute = negative ? -scaled : scaled
  const integerPart = absolute / factor
  const fractionPart = (absolute % factor).toString().padStart(scale, '0')
  return `${negative ? '-' : ''}${integerPart}.${fractionPart}`
}

/**
 * Integer division rounded to the nearest integer, ties rounding away
 * from zero (2.5 -> 3, -2.5 -> -3) -- one fixed, deterministic rule,
 * not whatever `Math.round` on a float division would happen to do.
 * `denominator` must be non-zero; callers decide what a zero denominator
 * means for their own calculation (see `formatPercent` in
 * performanceMetrics.ts) rather than this generic helper guessing.
 */
export function roundDivide(numerator: bigint, denominator: bigint): bigint {
  const negative = (numerator < 0n) !== (denominator < 0n)
  const absNumerator = numerator < 0n ? -numerator : numerator
  const absDenominator = denominator < 0n ? -denominator : denominator
  const quotient = absNumerator / absDenominator
  const remainder = absNumerator % absDenominator
  const roundedAbs = remainder * 2n >= absDenominator ? quotient + 1n : quotient
  return negative ? -roundedAbs : roundedAbs
}
