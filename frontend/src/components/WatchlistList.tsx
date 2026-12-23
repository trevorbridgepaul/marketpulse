import type { Watchlist } from '../api/types'
import DataStatus from './DataStatus'

interface WatchlistListProps {
  /** In server-provided order (see repositories/watchlist_repository.py's
   * ordering by name) -- never re-sorted here. */
  watchlists: Watchlist[]
  selectedWatchlistId: number | null
  onSelect: (watchlistId: number) => void
}

function WatchlistList({ watchlists, selectedWatchlistId, onSelect }: WatchlistListProps) {
  if (watchlists.length === 0) {
    return <DataStatus state="empty" message="No watchlists yet." />
  }

  return (
    <ul className="watchlist-list">
      {watchlists.map((watchlist) => {
        const isSelected = watchlist.id === selectedWatchlistId
        const count = watchlist.securities.length
        return (
          <li key={watchlist.id}>
            <button
              type="button"
              className="watchlist-list__item"
              aria-current={isSelected ? 'true' : undefined}
              onClick={() => onSelect(watchlist.id)}
            >
              <span className="watchlist-list__name">{watchlist.name}</span>
              <span className="watchlist-list__count">
                {count} {count === 1 ? 'security' : 'securities'}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export default WatchlistList
