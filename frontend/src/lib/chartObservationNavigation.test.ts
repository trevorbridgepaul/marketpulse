import { describe, expect, it } from 'vitest'
import { nextSelectedDate, type ChartNavigationKey } from './chartObservationNavigation'

const ALL_KEYS: ChartNavigationKey[] = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
const AXIS = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08']

describe('nextSelectedDate - empty axis', () => {
  for (const key of ALL_KEYS) {
    it(`returns null for ${key} regardless of current`, () => {
      expect(nextSelectedDate([], null, key)).toBeNull()
      expect(nextSelectedDate([], '2026-01-05', key)).toBeNull()
    })
  }
})

describe('nextSelectedDate - single-date axis', () => {
  const axis = ['2026-01-05']

  it('ArrowLeft with no selection lands on the only observation', () => {
    expect(nextSelectedDate(axis, null, 'ArrowLeft')).toBe('2026-01-05')
  })

  it('ArrowRight with no selection lands on the only observation', () => {
    expect(nextSelectedDate(axis, null, 'ArrowRight')).toBe('2026-01-05')
  })

  it('Home and End both land on the only observation', () => {
    expect(nextSelectedDate(axis, null, 'Home')).toBe('2026-01-05')
    expect(nextSelectedDate(axis, null, 'End')).toBe('2026-01-05')
  })

  it('ArrowLeft/ArrowRight from an explicit selection on the only observation stay there', () => {
    expect(nextSelectedDate(axis, '2026-01-05', 'ArrowLeft')).toBe('2026-01-05')
    expect(nextSelectedDate(axis, '2026-01-05', 'ArrowRight')).toBe('2026-01-05')
  })
})

describe('nextSelectedDate - initial navigation with no selection', () => {
  it('ArrowLeft lands on the second-to-last observation', () => {
    expect(nextSelectedDate(AXIS, null, 'ArrowLeft')).toBe('2026-01-07')
  })

  it('ArrowRight lands on the last observation', () => {
    expect(nextSelectedDate(AXIS, null, 'ArrowRight')).toBe('2026-01-08')
  })

  it('Home lands on the first observation', () => {
    expect(nextSelectedDate(AXIS, null, 'Home')).toBe('2026-01-05')
  })

  it('End lands on the last observation', () => {
    expect(nextSelectedDate(AXIS, null, 'End')).toBe('2026-01-08')
  })
})

describe('nextSelectedDate - normal stepping', () => {
  it('ArrowRight moves forward exactly one observation', () => {
    expect(nextSelectedDate(AXIS, '2026-01-06', 'ArrowRight')).toBe('2026-01-07')
  })

  it('ArrowLeft moves backward exactly one observation', () => {
    expect(nextSelectedDate(AXIS, '2026-01-07', 'ArrowLeft')).toBe('2026-01-06')
  })

  it('Home jumps directly to the first observation from the middle', () => {
    expect(nextSelectedDate(AXIS, '2026-01-07', 'Home')).toBe('2026-01-05')
  })

  it('End jumps directly to the last observation from the middle', () => {
    expect(nextSelectedDate(AXIS, '2026-01-06', 'End')).toBe('2026-01-08')
  })
})

describe('nextSelectedDate - boundary clamping', () => {
  it('ArrowLeft at the first observation stays there -- never wraps to the last', () => {
    expect(nextSelectedDate(AXIS, '2026-01-05', 'ArrowLeft')).toBe('2026-01-05')
  })

  it('ArrowRight at the last observation stays there -- never wraps to the first', () => {
    expect(nextSelectedDate(AXIS, '2026-01-08', 'ArrowRight')).toBe('2026-01-08')
  })
})

describe('nextSelectedDate - nonconsecutive (sparse) trading dates', () => {
  // A real trading calendar: Friday 2026-01-02, then the following Monday
  // 2026-01-05 -- a 3-calendar-day gap must still be exactly one
  // observation step, never two, and never a synthesized Saturday/Sunday.
  const sparseAxis = ['2026-01-02', '2026-01-05', '2026-01-09']

  it('steps across a multi-day gap as a single observation step', () => {
    expect(nextSelectedDate(sparseAxis, '2026-01-02', 'ArrowRight')).toBe('2026-01-05')
    expect(nextSelectedDate(sparseAxis, '2026-01-09', 'ArrowLeft')).toBe('2026-01-05')
  })
})

describe('nextSelectedDate - month and year boundaries', () => {
  const axis = ['2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02']

  it('steps forward across a year boundary using the axis alone', () => {
    expect(nextSelectedDate(axis, '2025-12-31', 'ArrowRight')).toBe('2026-01-01')
  })

  it('steps backward across a year boundary using the axis alone', () => {
    expect(nextSelectedDate(axis, '2026-01-01', 'ArrowLeft')).toBe('2025-12-31')
  })
})

describe('nextSelectedDate - invalid or outdated current date', () => {
  it('treats a current date absent from the axis exactly like null', () => {
    for (const key of ALL_KEYS) {
      expect(nextSelectedDate(AXIS, '2099-01-01', key)).toBe(nextSelectedDate(AXIS, null, key))
    }
  })
})

describe('nextSelectedDate - never synthesizes a date', () => {
  it('every possible result is a member of the given axis', () => {
    for (const key of ALL_KEYS) {
      for (const current of [null, ...AXIS, '2099-01-01']) {
        expect(AXIS).toContain(nextSelectedDate(AXIS, current, key))
      }
    }
  })
})

describe('nextSelectedDate - immutability', () => {
  it('never mutates the input axis', () => {
    const axis = ['2026-01-05', '2026-01-06', '2026-01-07']
    const snapshot = [...axis]

    nextSelectedDate(axis, '2026-01-06', 'ArrowRight')
    nextSelectedDate(axis, null, 'Home')
    nextSelectedDate(axis, '2026-01-05', 'ArrowLeft')

    expect(axis).toEqual(snapshot)
  })

  it('accepts a readonly, frozen axis', () => {
    const axis: readonly string[] = Object.freeze(['2026-01-05', '2026-01-06'])

    expect(() => nextSelectedDate(axis, null, 'ArrowRight')).not.toThrow()
    expect(nextSelectedDate(axis, null, 'ArrowRight')).toBe('2026-01-06')
  })
})
