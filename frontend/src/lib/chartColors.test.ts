import { describe, expect, it } from 'vitest'
import { COMPARISON_CHART_COLORS, colorForSymbol } from './chartColors'

const KNOWN_SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'SPY', 'QQQ']

describe('colorForSymbol', () => {
  it('is deterministic for the same symbol', () => {
    expect(colorForSymbol('AAPL')).toBe(colorForSymbol('AAPL'))
  })

  it('always returns a color from the fixed palette', () => {
    for (const symbol of [...KNOWN_SYMBOLS, 'ZZZZ', '']) {
      expect(COMPARISON_CHART_COLORS).toContain(colorForSymbol(symbol))
    }
  })

  it('depends only on the symbol string, not on any ordering context', () => {
    // Calling it in isolation, with no other symbols in scope, must give
    // the same result as calling it alongside others -- there is no
    // selection-order or sibling-composition input to this function.
    const aloneAAPL = colorForSymbol('AAPL')
    void colorForSymbol('MSFT')
    void colorForSymbol('NVDA')
    expect(colorForSymbol('AAPL')).toBe(aloneAAPL)
  })

  it('gives every one of the five currently-registered securities a distinct color', () => {
    const colors = KNOWN_SYMBOLS.map(colorForSymbol)
    expect(new Set(colors).size).toBe(KNOWN_SYMBOLS.length)
  })

  it('assigns the documented explicit color to each known symbol', () => {
    expect(colorForSymbol('AAPL')).toBe('#2dd4bf')
    expect(colorForSymbol('MSFT')).toBe('#60a5fa')
    expect(colorForSymbol('NVDA')).toBe('#f59e0b')
    expect(colorForSymbol('SPY')).toBe('#c084fc')
    expect(colorForSymbol('QQQ')).toBe('#f472b6')
  })

  it('keeps each known symbol\'s color stable regardless of what other symbols are queried first', () => {
    const colorsInOneOrder = KNOWN_SYMBOLS.map(colorForSymbol)
    const colorsInReverseOrder = [...KNOWN_SYMBOLS].reverse().map(colorForSymbol).reverse()

    expect(colorsInOneOrder).toEqual(colorsInReverseOrder)
  })

  it('falls back to a deterministic hash for a symbol outside the known set', () => {
    expect(colorForSymbol('ZZZZ')).toBe(colorForSymbol('ZZZZ'))
    expect(COMPARISON_CHART_COLORS).toContain(colorForSymbol('ZZZZ'))
  })

  it('does not promise the fallback is collision-free for an unbounded set of future symbols', () => {
    // Deliberately not asserted: that every possible symbol gets a
    // distinct color. With a 5-color palette, two symbols outside
    // KNOWN_SYMBOLS (or one outside and one inside) can still hash to
    // the same color -- only the five currently-registered securities
    // are guaranteed distinct (see the test above).
    const palette = new Set(COMPARISON_CHART_COLORS)
    expect(palette.size).toBe(5)
  })
})
