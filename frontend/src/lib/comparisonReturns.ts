/**
 * Pure normalization of several securities' `DailyBar[]` histories into a
 * single, fair cumulative-percentage-return comparison -- no fetching, no
 * JSX, nothing beyond the decimal-safe math itself. Mirrors the shape of
 * performanceMetrics.ts, but for N securities sharing one baseline instead
 * of one security's own first bar.
 *
 * All arithmetic reuses the bigint fixed-point primitives in ./decimal --
 * see that module for parsing, formatting, and rounded division. Nothing
 * here parses a decimal string or rounds a division itself.
 *
 * A "baseline" is the single earliest session date present in *every*
 * security that has at least one bar. Every included series' return is
 * computed against its own close on that one shared date -- never a
 * different date per security -- so the comparison is fair. Dates are
 * never fabricated or forward-filled: a security's series only ever
 * contains the dates it actually has a bar for, on or after the baseline.
 */

import type { DailyBar } from '../api/types'
import { formatScaledBigIntToDecimal, parsePriceToScaledBigInt, roundDivide } from './decimal'

const PERCENT_SCALE = 2

export interface ComparisonPoint {
  /** "YYYY-MM-DD", taken verbatim from the bar that produced it. */
  sessionDate: string
  /** Cumulative return since the baseline, as a signed 2-decimal percent string (e.g. "0.00", "12.34", "-3.21"). */
  returnPercent: string
}

export interface ComparisonSeries {
  symbol: string
  /** Ascending by sessionDate. The first point is always the baseline date itself, at exactly "0.00". */
  points: ComparisonPoint[]
}

export type ExcludedReason = 'no-data' | 'zero-baseline-price'

export interface ExcludedSymbol {
  symbol: string
  reason: ExcludedReason
}

export type ComparisonResult =
  | {
      status: 'ok'
      baselineDate: string
      series: ComparisonSeries[]
      excludedSymbols: ExcludedSymbol[]
    }
  | {
      status: 'insufficient-data'
      excludedSymbols: ExcludedSymbol[]
    }
  | {
      status: 'insufficient-overlap'
      excludedSymbols: ExcludedSymbol[]
    }

/**
 * `barsBySymbol` is never mutated, nor are any of its arrays or bars.
 *
 * - `'insufficient-data'`: fewer than two symbols end up with a usable,
 *   normalized series. This covers both having fewer than two symbols
 *   with any bars at all, and the (practically unreachable) case where a
 *   shared baseline exists but a zero close on that date -- see
 *   `'zero-baseline-price'` below -- knocks the usable count below two.
 *   Every excluded symbol, in either case, is still reported in
 *   `excludedSymbols` rather than silently dropped.
 * - `'insufficient-overlap'`: two or more symbols have bars, but no single
 *   session date is common to all of them, so no fair shared baseline
 *   exists. No baseline is invented and no non-empty symbol is dropped
 *   just to manufacture an overlap.
 * - `'ok'`: a shared baseline was found and at least two symbols have a
 *   normalized series against it. A symbol is excluded (with reason
 *   `'zero-baseline-price'`) in the defensive, practically unreachable
 *   case that its close on the baseline date is exactly zero (the
 *   database's `CHECK (close > 0)` should make this impossible for real
 *   data, but a zero denominator is still guarded here rather than
 *   assumed away) -- this can still leave two or more usable symbols.
 */
export function computeComparisonReturns(
  barsBySymbol: Readonly<Record<string, readonly DailyBar[]>>,
): ComparisonResult {
  const noDataSymbols: ExcludedSymbol[] = []
  const nonEmpty: Array<[string, readonly DailyBar[]]> = []

  for (const [symbol, bars] of Object.entries(barsBySymbol)) {
    if (bars.length === 0) {
      noDataSymbols.push({ symbol, reason: 'no-data' })
    } else {
      nonEmpty.push([symbol, bars])
    }
  }

  if (nonEmpty.length < 2) {
    return { status: 'insufficient-data', excludedSymbols: noDataSymbols }
  }

  const baselineDate = findEarliestCommonSessionDate(nonEmpty)
  if (baselineDate === undefined) {
    return { status: 'insufficient-overlap', excludedSymbols: noDataSymbols }
  }

  const series: ComparisonSeries[] = []
  const excludedSymbols = [...noDataSymbols]

  for (const [symbol, bars] of nonEmpty) {
    const baselineBar = bars.find((bar) => bar.session_date === baselineDate)
    // Guaranteed present: baselineDate was chosen as common to every
    // symbol in `nonEmpty`.
    const baselineCloseScaled = parsePriceToScaledBigInt(baselineBar!.close)

    if (baselineCloseScaled === 0n) {
      excludedSymbols.push({ symbol, reason: 'zero-baseline-price' })
      continue
    }

    const points: ComparisonPoint[] = bars
      .filter((bar) => bar.session_date >= baselineDate)
      .map((bar) => ({
        sessionDate: bar.session_date,
        returnPercent: computeReturnPercent(parsePriceToScaledBigInt(bar.close), baselineCloseScaled),
      }))

    series.push({ symbol, points })
  }

  // The zero-baseline-price guard above can drop a symbol *after* the
  // nonEmpty.length >= 2 check already passed, so that earlier check alone
  // doesn't guarantee a usable comparison -- re-check here against what
  // actually survived.
  if (series.length < 2) {
    return { status: 'insufficient-data', excludedSymbols }
  }

  return { status: 'ok', baselineDate, series, excludedSymbols }
}

function findEarliestCommonSessionDate(nonEmpty: ReadonlyArray<[string, readonly DailyBar[]]>): string | undefined {
  let common: Set<string> | undefined

  for (const [, bars] of nonEmpty) {
    const dates = new Set(bars.map((bar) => bar.session_date))
    common = common === undefined ? dates : intersectSets(common, dates)
    if (common.size === 0) {
      return undefined
    }
  }

  if (common === undefined || common.size === 0) {
    return undefined
  }

  // "YYYY-MM-DD" strings sort lexicographically in calendar order, so the
  // minimum string is the earliest date -- same convention as
  // assertAscending in api/marketDataApi.ts.
  let earliest: string | undefined
  for (const date of common) {
    if (earliest === undefined || date < earliest) {
      earliest = date
    }
  }
  return earliest
}

function intersectSets(a: Set<string>, b: Set<string>): Set<string> {
  const result = new Set<string>()
  for (const value of a) {
    if (b.has(value)) {
      result.add(value)
    }
  }
  return result
}

/**
 * `currentScaled`/`baselineScaled` are both price-scaled, which cancels in
 * their ratio. `baselineScaled` must be non-zero -- callers guard that
 * (see the `baselineCloseScaled === 0n` check above) rather than this
 * function guessing at a fallback value.
 */
function computeReturnPercent(currentScaled: bigint, baselineScaled: bigint): string {
  const percentHundredths = roundDivide((currentScaled - baselineScaled) * 10000n, baselineScaled)
  return formatScaledBigIntToDecimal(percentHundredths, PERCENT_SCALE)
}
