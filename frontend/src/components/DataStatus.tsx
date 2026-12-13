export type DataStatusState = 'loading' | 'error' | 'empty'

interface DataStatusProps {
  state: DataStatusState
  message: string
}

function DataStatus({ state, message }: DataStatusProps) {
  const isError = state === 'error'
  return (
    <p
      className={`data-status data-status--${state}`}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
    >
      {message}
    </p>
  )
}

export default DataStatus
