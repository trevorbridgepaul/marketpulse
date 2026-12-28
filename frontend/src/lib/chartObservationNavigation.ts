/**
 * Pure keyboard navigation over an already-prepared chart observation axis.
 *
 * `axis` must be the chronological, deduplicated list of a chart's actual
 * observation dates ("YYYY-MM-DD") -- never synthesized, never assumed to
 * be daily or evenly spaced. Preparing that axis (a dashboard's own bars,
 * or a shared union of dates across Compare's several series) is entirely
 * the caller's responsibility; this module only ever indexes into what
 * it's given and never calls any calendar-arithmetic function itself (see
 * calendarDate.ts for that, a deliberately separate concern).
 */

export type ChartNavigationKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End'

/**
 * Computes the next selected date for one keyboard navigation step.
 *
 * `current` is `null` whenever nothing has been explicitly selected yet --
 * a chart's own existing default readout (the latest observation) already
 * models an *implicit* selection at the end of the axis without this
 * function ever needing to know that. Starting from that implicit
 * position: `ArrowRight`/`Home`/`End` land on an explicit selection
 * matching where the chart was already resting, so none of the three
 * moves the visible readout on their own; `ArrowLeft` steps one
 * observation further back, landing on the second-to-last date -- exactly
 * where it would land from an explicit selection already on the last
 * date.
 *
 * A `current` date absent from `axis` (e.g. left over from a now-replaced
 * dataset) is treated identically to `current === null` -- this function
 * has no notion of "whose" dataset `current` came from; that identity
 * check is the caller's responsibility (see useKeyboardDateSelection.ts).
 *
 * Never mutates `axis`. Every non-null result is always a member of
 * `axis` itself -- nothing here ever synthesizes a date that wasn't
 * already present. Returns `null` only when `axis` is empty.
 */
export function nextSelectedDate(
  axis: readonly string[],
  current: string | null,
  key: ChartNavigationKey,
): string | null {
  if (axis.length === 0) {
    return null
  }

  const lastIndex = axis.length - 1
  const currentIndex = current === null ? -1 : axis.indexOf(current)

  if (currentIndex === -1) {
    if (key === 'ArrowLeft') {
      return axis[Math.max(0, lastIndex - 1)]
    }
    // ArrowRight, Home, and End all land on an explicit selection that
    // matches the implicit resting position described above -- Home is
    // the one exception that goes all the way to the first observation
    // instead.
    return key === 'Home' ? axis[0] : axis[lastIndex]
  }

  if (key === 'Home') {
    return axis[0]
  }
  if (key === 'End') {
    return axis[lastIndex]
  }
  if (key === 'ArrowLeft') {
    return axis[Math.max(0, currentIndex - 1)]
  }
  return axis[Math.min(lastIndex, currentIndex + 1)]
}
