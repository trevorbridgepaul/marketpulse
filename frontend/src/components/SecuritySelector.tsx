import type { Security } from '../api/types'

interface SecuritySelectorProps {
  securities: Security[]
  selectedSymbol: string | null
  disabled?: boolean
  onSelect: (symbol: string) => void
}

function SecuritySelector({
  securities,
  selectedSymbol,
  disabled = false,
  onSelect,
}: SecuritySelectorProps) {
  return (
    <div className="security-selector">
      <label htmlFor="security-select">Security</label>
      <select
        id="security-select"
        value={selectedSymbol ?? ''}
        disabled={disabled || securities.length === 0}
        onChange={(event) => onSelect(event.target.value)}
      >
        {selectedSymbol === null && (
          <option value="" disabled>
            Select a security
          </option>
        )}
        {securities.map((security) => (
          <option key={security.symbol} value={security.symbol}>
            {security.symbol} — {security.name}
            {security.is_active ? '' : ' (inactive)'}
          </option>
        ))}
      </select>
    </div>
  )
}

export default SecuritySelector
