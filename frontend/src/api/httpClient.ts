/**
 * Shared HTTP/error infrastructure used by every typed API client module
 * (marketDataApi.ts, watchlistsApi.ts, ...). Nothing in here is specific
 * to any one resource's shape -- response-shape validation for a
 * particular endpoint stays in that endpoint's own client module; only
 * the request/error mechanics common to all of them live here.
 */

export const API_PREFIX = '/api/v1'

export type ApiErrorKind = 'network' | 'http' | 'validation'

/**
 * One error shape for every failure mode (transport, non-2xx, and
 * malformed-but-successful responses) so callers never need to branch on
 * which stage failed. `status` is the real HTTP status when one was
 * received, or 0 when no HTTP response status was received.
 */
export class ApiError extends Error {
  readonly status: number
  readonly kind: ApiErrorKind

  constructor(message: string, status: number, kind: ApiErrorKind) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.kind = kind
  }
}

export interface RequestOptions {
  signal?: AbortSignal
}

export function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE'

export interface HttpRequestInit {
  /** Defaults to GET. */
  method?: HttpMethod
  /** JSON-serializable request body. Omit entirely for a bodyless request. */
  body?: unknown
  signal?: AbortSignal
}

export interface HttpResponseEnvelope {
  status: number
  /** `undefined` for a 204 No Content response -- never parsed as JSON. */
  data: unknown
}

// --- Minimal shared runtime-validation primitives -------------------------
//
// Guards against a successful (2xx) response that nonetheless doesn't
// match the contract -- e.g. a backend regression -- surfacing clearly as
// an ApiError rather than silently feeding bad data into the UI. Resource
// shape validators (what makes a valid Security, Watchlist, ...) stay in
// each client module; only these generic primitives live here.

export function malformed(message: string): never {
  throw new Error(`Malformed response: ${message}`)
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isSafeInteger(value)
}

export function withValidationError<T>(fn: () => T, status: number): T {
  try {
    return fn()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Malformed response'
    throw new ApiError(message, status, 'validation')
  }
}

/**
 * One validation message out of FastAPI's two error-payload shapes: a
 * plain string `detail` (404/409 and other hand-raised HTTPExceptions),
 * or a list of Pydantic error objects, each with at least a `msg` (422).
 * Never returns a raw object or a stringified object literal -- a payload
 * that doesn't match either shape, or has no usable `msg` anywhere,
 * resolves to `undefined` so the caller falls back to its own generic,
 * status-based message instead of displaying something meaningless.
 */
async function extractErrorDetail(response: Response): Promise<string | undefined> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return undefined
  }
  if (!isPlainObject(body) || !('detail' in body)) {
    return undefined
  }
  const detail = body.detail
  if (typeof detail === 'string') {
    return detail
  }
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => (isPlainObject(item) && typeof item.msg === 'string' ? item.msg : undefined))
      .filter((msg): msg is string => msg !== undefined && msg.length > 0)
    return messages.length > 0 ? messages.join('; ') : undefined
  }
  return undefined
}

/**
 * Performs the fetch and returns the parsed JSON body (`undefined` for a
 * 204) alongside the HTTP status. Never retries, regardless of method --
 * a POST/PATCH/DELETE that fails or is aborted is never automatically
 * reattempted here, and an aborted request's actual server-side outcome
 * (committed, rolled back, or never received) is never assumed; that
 * judgment belongs to the caller. AbortError propagates unchanged -- it
 * is not an `ApiError`, so callers that want to ignore a cancelled
 * request can check `error.name === 'AbortError'` without unwrapping
 * anything.
 *
 * The fetch `init` passed to the real `fetch()` omits `method` for a
 * bodyless GET (fetch's own default), so a bare GET call is
 * indistinguishable, at the mock-assertion level, from how this project's
 * API clients have always called `fetch()` -- only a non-GET method or a
 * request body changes what's actually sent.
 */
export async function request(path: string, init: HttpRequestInit = {}): Promise<HttpResponseEnvelope> {
  const { method = 'GET', body, signal } = init
  const hasBody = body !== undefined

  const fetchInit: RequestInit = { signal }
  if (method !== 'GET') {
    fetchInit.method = method
  }
  if (hasBody) {
    fetchInit.headers = { 'Content-Type': 'application/json' }
    fetchInit.body = JSON.stringify(body)
  }

  let response: Response
  try {
    response = await fetch(path, fetchInit)
  } catch (error) {
    if (isAbortError(error)) {
      throw error
    }
    const message = error instanceof Error ? error.message : 'Network request failed'
    throw new ApiError(message, 0, 'network')
  }

  if (!response.ok) {
    const detail = await extractErrorDetail(response)
    throw new ApiError(
      detail ?? `Request to ${path} failed with status ${response.status}`,
      response.status,
      'http',
    )
  }

  if (response.status === 204) {
    return { status: response.status, data: undefined }
  }

  let data: unknown
  try {
    data = await response.json()
  } catch (error) {
    if (isAbortError(error)) {
      throw error
    }
    // A 2xx response whose body isn't valid JSON is an invalid successful
    // response, not a non-2xx HTTP failure -- hence 'validation', not 'http'.
    throw new ApiError(`Response from ${path} was not valid JSON`, response.status, 'validation')
  }

  return { status: response.status, data }
}
