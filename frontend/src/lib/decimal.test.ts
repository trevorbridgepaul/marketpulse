import { describe, expect, it } from 'vitest'
import {
  PRICE_SCALE,
  formatScaledBigIntToDecimal,
  parseDecimalToScaledBigInt,
  parsePriceToScaledBigInt,
  roundDivide,
} from './decimal'

describe('parseDecimalToScaledBigInt', () => {
  it('parses a value with fewer fractional digits than the scale, padding with zeros', () => {
    expect(parseDecimalToScaledBigInt('19.99', 4)).toBe(199900n)
  })

  it('parses a value with exactly the scale\'s fractional digits', () => {
    expect(parseDecimalToScaledBigInt('19.9900', 4)).toBe(199900n)
  })

  it('parses a negative decimal value', () => {
    expect(parseDecimalToScaledBigInt('-19.9900', 4)).toBe(-199900n)
  })

  it('parses zero', () => {
    expect(parseDecimalToScaledBigInt('0.0000', 4)).toBe(0n)
    expect(parseDecimalToScaledBigInt('0', 4)).toBe(0n)
  })

  it('parses a sub-cent value such as 0.0001', () => {
    expect(parseDecimalToScaledBigInt('0.0001', 4)).toBe(1n)
  })

  it('throws on an invalid decimal string', () => {
    expect(() => parseDecimalToScaledBigInt('abc', 4)).toThrow()
    expect(() => parseDecimalToScaledBigInt('1.2.3', 4)).toThrow()
    expect(() => parseDecimalToScaledBigInt('', 4)).toThrow()
    expect(() => parseDecimalToScaledBigInt('1,000', 4)).toThrow()
  })

  it('throws when the value has more fractional digits than the scale allows', () => {
    expect(() => parseDecimalToScaledBigInt('19.99001', 4)).toThrow()
  })

  it('round-trips through formatScaledBigIntToDecimal for a variety of values', () => {
    const values = ['0.0000', '19.9900', '-19.9900', '0.0001', '-0.0001', '1000000.0000']
    for (const value of values) {
      expect(formatScaledBigIntToDecimal(parseDecimalToScaledBigInt(value, 4), 4)).toBe(value)
    }
  })
})

describe('parsePriceToScaledBigInt', () => {
  it('parses using PRICE_SCALE (4)', () => {
    expect(PRICE_SCALE).toBe(4)
    expect(parsePriceToScaledBigInt('19.9900')).toBe(parseDecimalToScaledBigInt('19.9900', PRICE_SCALE))
  })
})

describe('formatScaledBigIntToDecimal', () => {
  it('formats a positive scaled value', () => {
    expect(formatScaledBigIntToDecimal(199900n, 4)).toBe('19.9900')
  })

  it('formats a negative scaled value with a leading minus sign', () => {
    expect(formatScaledBigIntToDecimal(-199900n, 4)).toBe('-19.9900')
  })

  it('formats zero', () => {
    expect(formatScaledBigIntToDecimal(0n, 4)).toBe('0.0000')
  })

  it('formats a sub-cent magnitude', () => {
    expect(formatScaledBigIntToDecimal(1n, 4)).toBe('0.0001')
    expect(formatScaledBigIntToDecimal(-1n, 4)).toBe('-0.0001')
  })
})

describe('roundDivide', () => {
  it('rounds down when the remainder is less than half the denominator', () => {
    expect(roundDivide(9n, 4n)).toBe(2n) // 2.25 -> 2
  })

  it('rounds up when the remainder is more than half the denominator', () => {
    expect(roundDivide(11n, 4n)).toBe(3n) // 2.75 -> 3
  })

  it('rounds an exact positive tie away from zero', () => {
    expect(roundDivide(5n, 2n)).toBe(3n) // 2.5 -> 3
  })

  it('rounds an exact negative tie away from zero', () => {
    expect(roundDivide(-5n, 2n)).toBe(-3n) // -2.5 -> -3
    expect(roundDivide(5n, -2n)).toBe(-3n)
  })

  it('is deterministic and symmetric for positive and negative equivalents', () => {
    expect(roundDivide(7n, 2n)).toBe(4n) // 3.5 -> 4
    expect(roundDivide(-7n, 2n)).toBe(-4n)
  })

  it('returns zero for a zero numerator', () => {
    expect(roundDivide(0n, 5n)).toBe(0n)
  })

  it('throws (via BigInt division by zero) when the denominator is zero', () => {
    // roundDivide itself has no zero-denominator guard -- that decision
    // belongs to the caller (see formatPercent in performanceMetrics.ts).
    expect(() => roundDivide(1n, 0n)).toThrow()
  })
})
