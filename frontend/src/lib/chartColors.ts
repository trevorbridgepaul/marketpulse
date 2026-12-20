/**
 * A small, fixed palette for the multi-security comparison chart, plus a
 * pure function from a symbol string to one of its colors.
 *
 * `colorForSymbol` depends only on the symbol itself -- never on
 * selection order, position in a list, or which other symbols happen to
 * be selected alongside it -- so a given security keeps the same color
 * across any add/remove/reorder of the comparison.
 *
 * The five securities currently registered in MarketPulse (see the local
 * dev dataset: AAPL, MSFT, NVDA, SPY, QQQ) each get an explicit, distinct
 * entry in `KNOWN_SYMBOL_COLORS` rather than a hashed one, so they are
 * always visually distinguishable from one another. Any other symbol
 * falls back to a deterministic hash into the same palette -- this
 * fallback is a best effort, not a guarantee: two unknown symbols (or an
 * unknown symbol and a known one) can still hash to the same color. The
 * legend and hover readout always pair a color swatch with the symbol's
 * own text, so two same-colored lines remain distinguishable by label
 * even in that case.
 */

export const COMPARISON_CHART_COLORS: readonly string[] = [
  '#2dd4bf', // teal -- reused app accent
  '#60a5fa', // blue
  '#f59e0b', // amber
  '#c084fc', // purple
  '#f472b6', // pink
]

const KNOWN_SYMBOL_COLORS: Readonly<Record<string, string>> = {
  AAPL: COMPARISON_CHART_COLORS[0],
  MSFT: COMPARISON_CHART_COLORS[1],
  NVDA: COMPARISON_CHART_COLORS[2],
  SPY: COMPARISON_CHART_COLORS[3],
  QQQ: COMPARISON_CHART_COLORS[4],
}

export function colorForSymbol(symbol: string): string {
  const known = KNOWN_SYMBOL_COLORS[symbol]
  if (known !== undefined) {
    return known
  }

  let hash = 0
  for (let i = 0; i < symbol.length; i += 1) {
    hash = (Math.imul(31, hash) + symbol.charCodeAt(i)) | 0
  }
  const index = Math.abs(hash) % COMPARISON_CHART_COLORS.length
  return COMPARISON_CHART_COLORS[index]
}
