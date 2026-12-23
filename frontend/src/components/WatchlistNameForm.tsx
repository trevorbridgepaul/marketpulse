import { useId, useState, type FormEvent } from 'react'

export type WatchlistNameFormMode = 'create' | 'rename'

interface WatchlistNameFormProps {
  mode: WatchlistNameFormMode
  /** Rename mode only: the watchlist's currently-saved name. Seeds the
   * draft and is compared against the trimmed draft to silently skip a
   * no-op resubmission. Ignored in create mode.
   *
   * Reused across different rename targets (e.g. a different selected
   * watchlist) should remount this component with `key={watchlistId}` --
   * mirrors how App.tsx remounts a page on navigation rather than
   * reconciling stale internal state -- so there is no resync effect
   * here for a changing `initialName`. */
  initialName?: string
  /** Parent-owned: true while this specific submission's mutation is in
   * flight. This component never sets it itself. */
  pending?: boolean
  /** Parent-owned: a server-side error message (e.g. a 409 conflict) for
   * the most recent submission attempt, or null/undefined for none.
   * Cleared by the parent when it starts a new attempt, not by this
   * component. */
  error?: string | null
  /** Called with the already-trimmed, already-validated name. The parent
   * owns the actual API call and all resulting pending/error state. */
  onSubmit: (name: string) => void
  /** Discards the draft (reverting to `initialName`, or to blank in
   * create mode) without submitting. Omit to hide the Cancel control. */
  onCancel?: () => void
}

const COPY: Record<WatchlistNameFormMode, { label: string; submitLabel: string }> = {
  create: { label: 'Watchlist name', submitLabel: 'Create watchlist' },
  rename: { label: 'Rename watchlist', submitLabel: 'Save' },
}

function WatchlistNameForm({
  mode,
  initialName = '',
  pending = false,
  error = null,
  onSubmit,
  onCancel,
}: WatchlistNameFormProps) {
  const inputId = useId()
  const [draft, setDraft] = useState(mode === 'rename' ? initialName : '')
  // Local-only, derived fresh on every submit attempt -- never persisted
  // across a prop change, and never conflated with the parent-owned
  // `error` prop (a real server response). Mirrors DateRangeControls'
  // own validationMessage convention.
  const [validationMessage, setValidationMessage] = useState<string | null>(null)

  const copy = COPY[mode]
  const trimmed = draft.trim()
  // A UI judgment call about the user's intent, not the backend's
  // persisted-whitespace concern (see schemas/watchlist.py's deliberate
  // choice not to normalize a stored name) -- comparing trimmed-to-
  // trimmed is what decides whether "Save" would actually change
  // anything, regardless of what whitespace the saved name itself has.
  const isUnchangedRename = mode === 'rename' && trimmed === initialName.trim()

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    if (trimmed.length === 0) {
      setValidationMessage('Name must not be blank.')
      return
    }
    if (isUnchangedRename) {
      return
    }
    setValidationMessage(null)
    onSubmit(trimmed)
  }

  function handleCancel() {
    setDraft(initialName)
    setValidationMessage(null)
    onCancel?.()
  }

  const displayedMessage = validationMessage ?? error ?? null

  return (
    <form className="watchlist-name-form" onSubmit={handleSubmit}>
      <label htmlFor={inputId}>{copy.label}</label>
      <input
        id={inputId}
        type="text"
        value={draft}
        disabled={pending}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="watchlist-name-form__actions">
        <button type="submit" disabled={pending}>
          {copy.submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={handleCancel} disabled={pending}>
            Cancel
          </button>
        )}
      </div>
      {displayedMessage && (
        <p className="watchlist-name-form__error" role="alert">
          {displayedMessage}
        </p>
      )}
    </form>
  )
}

export default WatchlistNameForm
