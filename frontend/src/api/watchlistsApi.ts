import { API_PREFIX, isPlainObject, isSafeInteger, malformed, request, withValidationError } from './httpClient'
import type { RequestOptions } from './httpClient'
import { assertSecurity } from './marketDataApi'
import type { Watchlist, WatchlistListResponse, WatchlistSecurityMembership } from './types'

// --- Minimal runtime shape validation -------------------------------------
//
// Same rationale as marketDataApi.ts: a successful (2xx) response is still
// validated field-by-field before being trusted. Nested Security objects
// reuse `assertSecurity` from marketDataApi.ts rather than a second,
// separately maintained validator for the same shape.

const ISO_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/

function assertIsoDateTimeString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !ISO_DATETIME_PATTERN.test(value)) {
    malformed(`${field} is not an ISO 8601 datetime string`)
  }
  return value
}

function assertWatchlistSecurityMembership(value: unknown, context: string): WatchlistSecurityMembership {
  if (!isPlainObject(value)) malformed(`${context} is not an object`)
  const security = assertSecurity(value.security, `${context}.security`)
  const added_at = assertIsoDateTimeString(value.added_at, `${context}.added_at`)
  return { security, added_at }
}

function assertWatchlist(value: unknown, context: string): Watchlist {
  if (!isPlainObject(value)) malformed(`${context} is not an object`)
  const { id, name, created_at, updated_at, securities } = value
  if (!isSafeInteger(id)) malformed(`${context}.id is not a valid integer`)
  if (typeof name !== 'string') malformed(`${context}.name is not a string`)
  const createdAt = assertIsoDateTimeString(created_at, `${context}.created_at`)
  const updatedAt = assertIsoDateTimeString(updated_at, `${context}.updated_at`)
  if (!Array.isArray(securities)) malformed(`${context}.securities is not an array`)
  const members = (securities as unknown[]).map((item, index) =>
    assertWatchlistSecurityMembership(item, `${context}.securities[${index}]`),
  )
  return { id, name, created_at: createdAt, updated_at: updatedAt, securities: members }
}

function assertWatchlistListResponse(value: unknown): WatchlistListResponse {
  if (!isPlainObject(value) || !Array.isArray(value.watchlists)) {
    malformed('expected { watchlists: [] }')
  }
  const watchlists = (value as { watchlists: unknown[] }).watchlists.map((item, index) =>
    assertWatchlist(item, `watchlists[${index}]`),
  )
  return { watchlists }
}

// --- Public API --------------------------------------------------------
//
// Infrastructure only: no application-level state, no retries, no
// automatic refetching. A write that fails, 409s, or is aborted mid-flight
// is simply reported to the caller -- what to show the user, and whether
// to re-fetch anything afterward, is the page's job, not this module's.

export async function getWatchlists(options?: RequestOptions): Promise<Watchlist[]> {
  const { status, data } = await request(`${API_PREFIX}/watchlists`, { signal: options?.signal })
  return withValidationError(() => assertWatchlistListResponse(data).watchlists, status)
}

export async function getWatchlist(watchlistId: number, options?: RequestOptions): Promise<Watchlist> {
  const path = `${API_PREFIX}/watchlists/${watchlistId}`
  const { status, data } = await request(path, { signal: options?.signal })
  return withValidationError(() => assertWatchlist(data, 'watchlist'), status)
}

export async function createWatchlist(name: string, options?: RequestOptions): Promise<Watchlist> {
  const { status, data } = await request(`${API_PREFIX}/watchlists`, {
    method: 'POST',
    body: { name },
    signal: options?.signal,
  })
  return withValidationError(() => assertWatchlist(data, 'watchlist'), status)
}

export async function renameWatchlist(
  watchlistId: number,
  name: string,
  options?: RequestOptions,
): Promise<Watchlist> {
  const path = `${API_PREFIX}/watchlists/${watchlistId}`
  const { status, data } = await request(path, {
    method: 'PATCH',
    body: { name },
    signal: options?.signal,
  })
  return withValidationError(() => assertWatchlist(data, 'watchlist'), status)
}

export async function deleteWatchlist(watchlistId: number, options?: RequestOptions): Promise<void> {
  const path = `${API_PREFIX}/watchlists/${watchlistId}`
  await request(path, { method: 'DELETE', signal: options?.signal })
}

export async function addWatchlistSecurity(
  watchlistId: number,
  securityId: number,
  options?: RequestOptions,
): Promise<Watchlist> {
  const path = `${API_PREFIX}/watchlists/${watchlistId}/securities`
  const { status, data } = await request(path, {
    method: 'POST',
    body: { security_id: securityId },
    signal: options?.signal,
  })
  return withValidationError(() => assertWatchlist(data, 'watchlist'), status)
}

export async function removeWatchlistSecurity(
  watchlistId: number,
  securityId: number,
  options?: RequestOptions,
): Promise<void> {
  const path = `${API_PREFIX}/watchlists/${watchlistId}/securities/${securityId}`
  await request(path, { method: 'DELETE', signal: options?.signal })
}
