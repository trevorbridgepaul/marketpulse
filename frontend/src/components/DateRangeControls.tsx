import { useState } from 'react'
import { isValidCalendarDateString } from '../lib/calendarDate'

interface DateRangeControlsProps {
  draftStart: string
  draftEnd: string
  onDraftStartChange: (value: string) => void
  onDraftEndChange: (value: string) => void
  onApply: (start: string, end: string) => void
  disabled?: boolean
}

function DateRangeControls({
  draftStart,
  draftEnd,
  onDraftStartChange,
  onDraftEndChange,
  onApply,
  disabled = false,
}: DateRangeControlsProps) {
  const [validationMessage, setValidationMessage] = useState<string | null>(null)

  function handleApply() {
    if (!draftStart || !draftEnd) {
      setValidationMessage('Both a start and end date are required.')
      return
    }
    if (!isValidCalendarDateString(draftStart) || !isValidCalendarDateString(draftEnd)) {
      setValidationMessage('Enter valid calendar dates.')
      return
    }
    if (draftStart > draftEnd) {
      setValidationMessage('Start date must not be after end date.')
      return
    }
    setValidationMessage(null)
    onApply(draftStart, draftEnd)
  }

  return (
    <div className="date-range-controls">
      <div className="date-range-controls__fields">
        <div className="date-field">
          <label htmlFor="start-date">Start date</label>
          <input
            id="start-date"
            type="date"
            value={draftStart}
            disabled={disabled}
            onChange={(event) => onDraftStartChange(event.target.value)}
          />
        </div>
        <div className="date-field">
          <label htmlFor="end-date">End date</label>
          <input
            id="end-date"
            type="date"
            value={draftEnd}
            disabled={disabled}
            onChange={(event) => onDraftEndChange(event.target.value)}
          />
        </div>
      </div>
      <button type="button" onClick={handleApply} disabled={disabled}>
        Apply
      </button>
      {validationMessage && (
        <p className="date-range-controls__error" role="alert">
          {validationMessage}
        </p>
      )}
    </div>
  )
}

export default DateRangeControls
