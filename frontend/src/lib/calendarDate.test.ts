import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultDateRange,
  formatCalendarDate,
  formatReadoutDate,
  isValidCalendarDateString,
  subtractCalendarDays,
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
