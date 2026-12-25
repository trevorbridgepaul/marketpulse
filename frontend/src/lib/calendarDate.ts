/**
 * Local-calendar-date helpers for UI concerns: "today" and date-range math
 * as the user's wall clock sees them. Deliberately separate from the
 * UTC-based `assertSessionDate` in api/marketDataApi.ts, which validates a
 * timezone-agnostic wire string rather than "today" for anyone.
 *
 * Never uses `toISOString()` (UTC, can shift the calendar day) and never
 * uses the multi-arg `Date(year, month, day)` constructor or `Date.UTC`
 * (both remap a 0-99 year into 1900-1999). `setFullYear` is the one Date
 * API that sets an exact year with no such remapping, so every function
 * here is built on it.
 */

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function pad2(value: number): string {
  return value.toString().padStart(2, '0')
}

function parseCalendarDate(value: string): { year: number; month: number; day: number } {
  const match = CALENDAR_DATE_PATTERN.exec(value)
  if (!match) {
    throw new Error(`"${value}" is not a YYYY-MM-DD date`)
  }
  const [, yearStr, monthStr, dayStr] = match
  return { year: Number(yearStr), month: Number(monthStr), day: Number(dayStr) }
}

export function formatCalendarDate(date: Date): string {
  const year = date.getFullYear().toString().padStart(4, '0')
  const month = pad2(date.getMonth() + 1)
  const day = pad2(date.getDate())
  return `${year}-${month}-${day}`
}

export function todayAsCalendarDate(): string {
  return formatCalendarDate(new Date())
}

export function isValidCalendarDateString(value: string): boolean {
  let parsed: { year: number; month: number; day: number }
  try {
    parsed = parseCalendarDate(value)
  } catch {
    return false
  }
  const { year, month, day } = parsed
  if (year < 1) {
    return false
  }
  const probe = new Date(0)
  probe.setFullYear(year, month - 1, day)
  return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day
}

export function subtractCalendarDays(value: string, days: number): string {
  const { year, month, day } = parseCalendarDate(value)
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setDate(date.getDate() - days)
  return formatCalendarDate(date)
}

/** The day-of-month count for `year`/`monthIndex` (0-based, like `Date#getMonth`). */
function daysInMonth(year: number, monthIndex: number): number {
  // Day 0 of `monthIndex + 1` is the last day of `monthIndex` -- same
  // "exact year via setFullYear" convention as the rest of this module, so
  // this is never subject to the two-digit-year remapping bug either.
  const probe = new Date(0)
  probe.setFullYear(year, monthIndex + 1, 0)
  return probe.getDate()
}

/**
 * Subtracts whole calendar months from `value`, clamping the day-of-month
 * to the target month's actual length rather than overflowing into the
 * following month -- unlike `Date#setMonth`, which would roll e.g. "Mar 31
 * minus 1 month" forward into March. Matches calendar-month intuition
 * ("the same day last month", or the last day of that month when today's
 * day doesn't exist there), not fixed-30-day arithmetic.
 *
 * Never reads the current clock -- `value` is the only source of "now"
 * this function knows about, so it's as pure and deterministic as
 * `subtractCalendarDays`.
 */
export function subtractCalendarMonths(value: string, months: number): string {
  const { year, month, day } = parseCalendarDate(value)

  const totalMonthIndex = year * 12 + (month - 1) - months
  const targetYear = Math.floor(totalMonthIndex / 12)
  const targetMonthIndex = ((totalMonthIndex % 12) + 12) % 12
  const clampedDay = Math.min(day, daysInMonth(targetYear, targetMonthIndex))

  const date = new Date(0)
  date.setFullYear(targetYear, targetMonthIndex, clampedDay)
  return formatCalendarDate(date)
}

/** A rolling historical-range preset, in calendar (not fixed-day) units. 'ALL' is deliberately not a member here -- it has no well-defined calendar-month length and is out of scope until there's an earliest-available-data boundary to anchor it to. */
export type HistoricalRangePreset = '1M' | '3M' | '6M' | '1Y'

const PRESET_MONTHS: Record<HistoricalRangePreset, number> = {
  '1M': 1,
  '3M': 3,
  '6M': 6,
  '1Y': 12,
}

/**
 * The inclusive `{ start, end }` window for a rolling preset ending on
 * `end` -- `end` is returned verbatim (never re-derived from the clock
 * here; callers needing "through today" pass `todayAsCalendarDate()`
 * themselves, same division of responsibility as `defaultDateRange`'s own
 * `subtractCalendarDays` call). `start` is `end` minus the preset's whole
 * calendar months, via `subtractCalendarMonths` -- e.g. '1M' ending
 * 2026-03-31 starts 2026-02-28, both ends inclusive, consistent with the
 * backend's own inclusive start/end daily-bars filtering.
 */
export function calculatePresetDateRange(
  preset: HistoricalRangePreset,
  end: string,
): { start: string; end: string } {
  return { start: subtractCalendarMonths(end, PRESET_MONTHS[preset]), end }
}

export function defaultDateRange(): { start: string; end: string } {
  const end = todayAsCalendarDate()
  const start = subtractCalendarDays(end, 29) // inclusive 30-day window
  return { start, end }
}

const MONTH_ABBREVIATIONS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]

/** "2026-12-04" -> "Dec 4, 2026", for human-readable display only. */
export function formatReadoutDate(value: string): string {
  const { year, month, day } = parseCalendarDate(value)
  return `${MONTH_ABBREVIATIONS[month - 1]} ${day}, ${year}`
}
