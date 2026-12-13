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
