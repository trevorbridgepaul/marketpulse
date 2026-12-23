/**
 * Mirrors backend/app/schemas/security.py and backend/app/schemas/daily_bar.py
 * exactly. Price fields are strings (serialized Decimal, e.g. "19.9900") --
 * never parse them to number except at a rendering boundary.
 */

export interface Security {
  id: number
  symbol: string
  name: string
  exchange: string
  is_active: boolean
}

export interface SecurityListResponse {
  securities: Security[]
}

export interface DailyBar {
  session_date: string
  open: string
  high: string
  low: string
  close: string
  volume: number
  data_provider: string
  feed: string
}

export interface DailyBarHistoryResponse {
  symbol: string
  security_id: number
  start: string
  end: string
  bars: DailyBar[]
}

/**
 * Mirrors backend/app/schemas/watchlist.py exactly. `created_at`,
 * `updated_at`, and `added_at` are serialized `datetime` values -- ISO
 * 8601 strings, never parsed to a `Date` except at a rendering boundary.
 */

export interface WatchlistSecurityMembership {
  security: Security
  added_at: string
}

export interface Watchlist {
  id: number
  name: string
  created_at: string
  updated_at: string
  securities: WatchlistSecurityMembership[]
}

export interface WatchlistListResponse {
  watchlists: Watchlist[]
}
