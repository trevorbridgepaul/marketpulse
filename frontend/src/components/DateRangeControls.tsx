import { useState } from 'react'
import {
  calculatePresetDateRange,
  isValidCalendarDateString,
  todayAsCalendarDate,
  type HistoricalRangePreset,
} from '../lib/calendarDate'

interface DateRangeControlsProps {
  draftStart: string
  draftEnd: string
  onDraftStartChange: (value: string) => void
  onDraftEndChange: (value: string) => void
  onApply: (start: string, end: string) => void
  disabled?: boolean
  /** Omitted (the default): the preset row is not rendered at all, leaving
   * every existing caller's behavior exactly as it was before presets
   * existed. When provided, a preset button computes its range relative to
   * today and reports it here -- this component never calls `onApply`
   * itself (see `handlePresetClick` below); whether/when to actually apply
   * a preset's range is entirely the caller's decision. */
  onPresetSelect?: (preset: HistoricalRangePreset, start: string, end: string) => void
}

const PRESET_ORDER: readonly HistoricalRangePreset[] = ['1M', '3M', '6M', '1Y']

/**
 * Whether `draftStart`/`draftEnd` exactly match what `preset` would compute
 * relative to `today` right now. There is no separate "which preset is
 * active" state anywhere -- active-ness is derived fresh on every render
 * from the two props this component already receives, which is what makes
 * a manual edit "clear" the active preset for free: the instant a typed
 * date no longer matches any preset's current computed range, every one of
 * these comparisons simply stops being true, with nothing to reset by hand.
 * It also means this can never go stale relative to a draft range that
 * changed for some other reason (e.g. a future caller resetting it outside
 * this component) -- there is no stored value that could disagree with the
 * props it would otherwise claim to summarize.
 */
function isPresetActive(preset: HistoricalRangePreset, draftStart: string, draftEnd: string, today: string): boolean {
  const range = calculatePresetDateRange(preset, today)
  return range.start === draftStart && range.end === draftEnd
}

function DateRangeControls({
  draftStart,
  draftEnd,
  onDraftStartChange,
  onDraftEndChange,
  onApply,
  disabled = false,
  onPresetSelect,
}: DateRangeControlsProps) {
  const [validationMessage, setValidationMessage] = useState<string | null>(null)
  // Read once per render, not inside the preset map below -- every preset's
  // active check and the click handler itself must agree on the same
  // "today" within a single render, and re-reading the clock per preset
  // would risk disagreeing with itself across a UTC/local midnight tick.
  const today = todayAsCalendarDate()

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

  // Never calls onApply -- a preset only ever reports its computed range via
  // onPresetSelect (and mirrors it into the draft inputs via the existing
  // onDraftStartChange/onDraftEndChange props, exactly as if the user had
  // typed those dates themselves). Whether that range is applied
  // immediately is entirely the caller's decision, kept out of this
  // component on purpose -- see the `onPresetSelect` prop doc above.
  function handlePresetClick(preset: HistoricalRangePreset) {
    // A preset's computed range is always valid by construction, so any
    // validation message left over from a prior invalid manual Apply would
    // otherwise keep showing next to a range that just applied successfully.
    setValidationMessage(null)
    const { start, end } = calculatePresetDateRange(preset, today)
    onDraftStartChange(start)
    onDraftEndChange(end)
    onPresetSelect?.(preset, start, end)
  }

  return (
    <div className="date-range-controls">
      {onPresetSelect && (
        <div className="date-range-controls__presets" role="group" aria-label="Quick date range presets">
          {PRESET_ORDER.map((preset) => (
            <button
              key={preset}
              type="button"
              className="date-range-controls__preset"
              aria-pressed={isPresetActive(preset, draftStart, draftEnd, today)}
              disabled={disabled}
              onClick={() => handlePresetClick(preset)}
            >
              {preset}
            </button>
          ))}
        </div>
      )}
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
      <button type="button" className="date-range-controls__apply" onClick={handleApply} disabled={disabled}>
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
