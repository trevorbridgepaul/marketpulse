import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  calculatePresetDateRange,
  defaultDateRange,
  formatCalendarDate,
  formatReadoutDate,
  isValidCalendarDateString,
  subtractCalendarDays,
  subtractCalendarMonths,
  todayAsCalendarDate,
} from './calendarDate'

describe('formatReadoutDate', () => {
  it('formats a date with a short month name, no leading zero on the day', () => {
    expect(formatReadoutDate('2026-12-04')).toBe('Dec 4, 2026')
  })

  it('formats a single-digit month and day correctly', () => {
    expect(formatReadoutDate('2026-01-05')).toBe('Jan 5, 2026')
  })
})

describe('isValidCalendarDateString', () => {
  it('accepts a valid leap day', () => {
    expect(isValidCalendarDateString('2024-02-29')).toBe(true)
  })

  it('rejects an invalid leap day on a non-leap year', () => {
    expect(isValidCalendarDateString('2026-02-29')).toBe(false)
  })

  it('rejects an impossible day-of-month', () => {
    expect(isValidCalendarDateString('2026-02-30')).toBe(false)
  })

  it('accepts a month/year boundary (end of year)', () => {
    expect(isValidCalendarDateString('2025-12-31')).toBe(true)
  })

  it('accepts a month/year boundary (start of year)', () => {
    expect(isValidCalendarDateString('2026-01-01')).toBe(true)
  })

  it('accepts an early-year date without the two-digit-year-to-1900s remapping bug', () => {
    expect(isValidCalendarDateString('0099-01-01')).toBe(true)
  })

  it('rejects year 0000', () => {
    expect(isValidCalendarDateString('0000-01-01')).toBe(false)
  })

  it('rejects a malformed string', () => {
    expect(isValidCalendarDateString('not-a-date')).toBe(false)
    expect(isValidCalendarDateString('2026-1-1')).toBe(false)
    expect(isValidCalendarDateString('')).toBe(false)
  })
})

describe('subtractCalendarDays', () => {
  it('crosses a month boundary', () => {
    expect(subtractCalendarDays('2026-03-01', 1)).toBe('2026-02-28')
  })

  it('crosses a year boundary', () => {
    expect(subtractCalendarDays('2026-01-01', 1)).toBe('2025-12-31')
  })

  it('crosses a leap-year February boundary correctly', () => {
    expect(subtractCalendarDays('2024-03-01', 1)).toBe('2024-02-29')
  })

  it('does not remap an early year to the 1900s', () => {
    expect(subtractCalendarDays('0099-01-05', 10)).toBe('0098-12-26')
  })

  it('throws on a malformed input', () => {
    expect(() => subtractCalendarDays('not-a-date', 1)).toThrow()
  })
})

describe('subtractCalendarMonths', () => {
  it('subtracts an ordinary one month with no clamping needed', () => {
    expect(subtractCalendarMonths('2026-06-15', 1)).toBe('2026-05-15')
  })

  it('subtracts three months', () => {
    expect(subtractCalendarMonths('2026-06-15', 3)).toBe('2026-03-15')
  })

  it('subtracts six months', () => {
    expect(subtractCalendarMonths('2026-06-15', 6)).toBe('2025-12-15')
  })

  it('subtracts twelve months (one year)', () => {
    expect(subtractCalendarMonths('2026-06-15', 12)).toBe('2025-06-15')
  })

  it('clamps a 31-day-month end date to the shorter target month', () => {
    // March 31, 2026 minus 1 month -> February 2026 has only 28 days.
    expect(subtractCalendarMonths('2026-03-31', 1)).toBe('2026-02-28')
  })

  it('clamps to February 29 in a leap-year target month', () => {
    // March 31, 2024 minus 1 month -> February 2024 is a leap year (29 days).
    expect(subtractCalendarMonths('2024-03-31', 1)).toBe('2024-02-29')
  })

  it('clamps to February 28 in a non-leap-year target month', () => {
    // March 31, 2026 minus 1 month -> 2026 is not a leap year.
    expect(subtractCalendarMonths('2026-03-31', 1)).toBe('2026-02-28')
  })

  it('clamps February 29 minus one year to February 28 in a non-leap target year', () => {
    expect(subtractCalendarMonths('2024-02-29', 12)).toBe('2023-02-28')
  })

  it('crosses a calendar year boundary', () => {
    expect(subtractCalendarMonths('2026-01-10', 1)).toBe('2025-12-10')
  })

  it('handles an input date at the beginning of a month without clamping', () => {
    expect(subtractCalendarMonths('2026-03-01', 1)).toBe('2026-02-01')
  })

  it('returns a YYYY-MM-DD string', () => {
    const result = subtractCalendarMonths('2026-06-15', 1)
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('does not shift the date due to UTC/local conversion near midnight', () => {
    // A naive toISOString()-based implementation would shift this near a
    // UTC day boundary depending on the host timezone; this function never
    // goes through toISOString(), so the calendar date is preserved exactly.
    expect(subtractCalendarMonths('2026-01-01', 1)).toBe('2025-12-01')
  })

  it('does not remap an early year to the 1900s', () => {
    expect(subtractCalendarMonths('0099-03-15', 1)).toBe('0099-02-15')
  })

  it('throws on a malformed input', () => {
    expect(() => subtractCalendarMonths('not-a-date', 1)).toThrow()
  })
})

describe('calculatePresetDateRange', () => {
  it('computes the 1M preset as start/end one calendar month apart', () => {
    expect(calculatePresetDateRange('1M', '2026-06-15')).toEqual({
      start: '2026-05-15',
      end: '2026-06-15',
    })
  })

  it('computes the 3M preset', () => {
    expect(calculatePresetDateRange('3M', '2026-06-15')).toEqual({
      start: '2026-03-15',
      end: '2026-06-15',
    })
  })

  it('computes the 6M preset', () => {
    expect(calculatePresetDateRange('6M', '2026-06-15')).toEqual({
      start: '2025-12-15',
      end: '2026-06-15',
    })
  })

  it('computes the 1Y preset', () => {
    expect(calculatePresetDateRange('1Y', '2026-06-15')).toEqual({
      start: '2025-06-15',
      end: '2026-06-15',
    })
  })

  it('applies month-end clamping through the preset helper, not just the raw subtraction function', () => {
    expect(calculatePresetDateRange('1M', '2026-03-31')).toEqual({
      start: '2026-02-28',
      end: '2026-03-31',
    })
  })

  it('never reads the current clock -- the supplied end date is returned verbatim', () => {
    const { end } = calculatePresetDateRange('1M', '2020-01-01')
    expect(end).toBe('2020-01-01')
  })
})

describe('todayAsCalendarDate / formatCalendarDate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('formats the current local date without any UTC shift', () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 30))

    expect(todayAsCalendarDate()).toBe('2026-12-31')
  })

  it('formats a Date object directly', () => {
    expect(formatCalendarDate(new Date(2026, 0, 5))).toBe('2026-01-05')
  })
})

describe('defaultDateRange', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('spans exactly 30 inclusive calendar days ending today', () => {
    vi.setSystemTime(new Date(2026, 11, 31))

    const { start, end } = defaultDateRange()

    expect(end).toBe('2026-12-31')
    expect(start).toBe('2026-12-02')
  })

  it('crosses a year boundary correctly', () => {
    vi.setSystemTime(new Date(2026, 0, 10))

    const { start, end } = defaultDateRange()

    expect(end).toBe('2026-01-10')
    expect(start).toBe('2025-12-12')
  })
})
