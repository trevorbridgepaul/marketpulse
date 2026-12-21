import type { Security } from '../api/types'

export const MIN_COMPARISON_SELECTION = 2
export const MAX_COMPARISON_SELECTION = 5

interface ComparisonSecuritySelectorProps {
  securities: Security[]
  /** Controlled: order reflects selection order (append-on-select), not display/alphabetical order. */
  selectedSymbols: string[]
  onSelectionChange: (symbols: string[]) => void
  disabled?: boolean
}

function ComparisonSecuritySelector({
  securities,
  selectedSymbols,
  onSelectionChange,
  disabled = false,
}: ComparisonSecuritySelectorProps) {
  const atMax = selectedSymbols.length >= MAX_COMPARISON_SELECTION

  function handleToggle(symbol: string, checked: boolean) {
    if (checked) {
      // Guards duplicate selection even if a change event somehow fires
      // `checked: true` for an already-selected symbol -- the resulting
      // array passed to the parent never contains a symbol twice.
      if (selectedSymbols.includes(symbol) || atMax) {
        return
      }
      onSelectionChange([...selectedSymbols, symbol])
    } else {
      onSelectionChange(selectedSymbols.filter((selected) => selected !== symbol))
    }
  }

  return (
    <fieldset className="comparison-security-selector" disabled={disabled}>
      <legend>Compare securities</legend>
      <p className="comparison-security-selector__count" aria-live="polite">
        {selectedSymbols.length} of {MAX_COMPARISON_SELECTION} selected
      </p>

      <ul className="comparison-security-selector__list">
        {securities.map((security) => {
          const isSelected = selectedSymbols.includes(security.symbol)
          const inputId = `compare-security-${security.symbol}`
          return (
            <li key={security.symbol} className="comparison-security-selector__option">
              <input
                id={inputId}
                type="checkbox"
                checked={isSelected}
                disabled={disabled || (!isSelected && atMax)}
                onChange={(event) => handleToggle(security.symbol, event.target.checked)}
              />
              <label htmlFor={inputId}>
                {security.symbol} — {security.name}
                {security.is_active ? '' : ' (inactive)'}
              </label>
            </li>
          )
        })}
      </ul>

      {selectedSymbols.length > 0 && (
        <p className="comparison-security-selector__selected">Comparing: {selectedSymbols.join(', ')}</p>
      )}

      {selectedSymbols.length < MIN_COMPARISON_SELECTION && (
        <p className="comparison-security-selector__hint" aria-live="polite">
          Select at least {MIN_COMPARISON_SELECTION} securities to compare.
        </p>
      )}
    </fieldset>
  )
}

export default ComparisonSecuritySelector
