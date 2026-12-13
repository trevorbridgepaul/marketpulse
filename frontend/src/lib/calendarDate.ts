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
