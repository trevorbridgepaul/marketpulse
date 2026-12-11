import { describe, expect, it } from 'vitest'
import { formatDecimalPrice } from './formatPrice'

describe('formatDecimalPrice', () => {
  it('preserves the exact decimal scale given by the backend', () => {
    expect(formatDecimalPrice('19.9900')).toBe('$19.9900')
  })

  it('preserves a sub-cent value exactly, never rounding it away', () => {
    expect(formatDecimalPrice('0.0001')).toBe('$0.0001')
  })

  it('groups thousands in the integer part without touching the fraction', () => {
    expect(formatDecimalPrice('178080.0800')).toBe('$178,080.0800')
  })

  it('handles a value with no fractional part', () => {
    expect(formatDecimalPrice('100')).toBe('$100')
  })

  it('returns unrecognized input unchanged rather than guessing', () => {
    expect(formatDecimalPrice('not-a-number')).toBe('not-a-number')
  })
})
