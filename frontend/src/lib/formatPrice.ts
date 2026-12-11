/**
 * Formats a Decimal-string price (e.g. "19.9900") for display using only
 * string manipulation -- never `parseFloat`/`Number()` on a value that
 * could feed back into a financial calculation. Unrecognized input is
 * returned unchanged rather than guessed at.
 */

const DECIMAL_STRING_PATTERN = /^\d+(\.\d+)?$/
const THOUSANDS_SEPARATOR_PATTERN = /\B(?=(\d{3})+(?!\d))/g

export function formatDecimalPrice(value: string): string {
  if (!DECIMAL_STRING_PATTERN.test(value)) {
    return value
  }
  const [integerPart, fractionPart] = value.split('.')
  const groupedInteger = integerPart.replace(THOUSANDS_SEPARATOR_PATTERN, ',')
  return fractionPart ? `$${groupedInteger}.${fractionPart}` : `$${groupedInteger}`
}
