import type {
  DailyBar,
  DailyBarHistoryResponse,
  Security,
  SecurityListResponse,
} from './types'

const API_PREFIX = '/api/v1'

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

async function extractErrorDetail(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json()
    if (
      typeof body === 'object' &&
      body !== null &&
      'detail' in body &&
      typeof (body as { detail?: unknown }).detail === 'string'
    ) {
      return (body as { detail: string }).detail
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Performs the fetch and returns the parsed JSON body alongside the HTTP
 * status. Never retries. AbortError propagates unchanged -- it is not an
 * `ApiError`, so callers that want to ignore a cancelled request can check
 * `error.name === 'AbortError'` without unwrapping anything.
 */
async function request(path: string, signal?: AbortSignal): Promise<{ status: number; data: unknown }> {
  let response: Response
  try {
    response = await fetch(path, { signal })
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

function withValidationError<T>(fn: () => T, status: number): T {
  try {
    return fn()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Malformed response'
    throw new ApiError(message, status, 'validation')
  }
}

// --- Minimal runtime shape validation -------------------------------------
//
// Guards against a successful (2xx) response that nonetheless doesn't match
// the contract -- e.g. a backend regression -- surfacing clearly as an
// ApiError rather than silently feeding bad data into the dashboard.

function malformed(message: string): never {
  throw new Error(`Malformed response: ${message}`)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isSafeInteger(value)
}

const DECIMAL_STRING_PATTERN = /^\d+(\.\d+)?$/
const SESSION_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function assertDecimalString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !DECIMAL_STRING_PATTERN.test(value)) {
    malformed(`${field} is not a decimal string`)
  }
  return value
}

function assertSessionDate(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    malformed(`${field} is not a string`)
  }
  const match = SESSION_DATE_PATTERN.exec(value)
  if (!match) {
    malformed(`${field} is not a YYYY-MM-DD date`)
  }
  const [, yearStr, monthStr, dayStr] = match
  const year = Number(yearStr)
  const month = Number(monthStr)
  const day = Number(dayStr)
  if (year < 1) {
    // Year 0000 has no Python date.min equivalent (year must be >= 1);
    // reject it rather than let it round-trip as "valid".
    malformed(`${field} has an out-of-range year`)
  }
  // setUTCFullYear -- unlike Date.UTC/the Date constructor -- does not
  // remap two-digit years into 1900-1999, so this also validates years
  // 1-99 correctly (e.g. "0099-01-01" stays year 99, not 1999). Starting
  // from a fixed UTC epoch and only ever reading back via UTC getters
  // avoids any local-timezone shift.
  const asUtc = new Date(0)
  asUtc.setUTCFullYear(year, month - 1, day)
  const isValidCalendarDate =
    asUtc.getUTCFullYear() === year && asUtc.getUTCMonth() === month - 1 && asUtc.getUTCDate() === day
  if (!isValidCalendarDate) {
    malformed(`${field} is not a valid calendar date`)
  }
  return value
}

function assertVolume(value: unknown, field: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    malformed(`${field} is not a valid non-negative integer`)
  }
  return value
}

function assertSecurity(value: unknown, context: string): Security {
  if (!isPlainObject(value)) malformed(`${context} is not an object`)
  const { id, symbol, name, exchange, is_active } = value
  if (!isSafeInteger(id)) malformed(`${context}.id is not a valid integer`)
  if (typeof symbol !== 'string' || symbol.length === 0) {
    malformed(`${context}.symbol is not a non-empty string`)
  }
  if (typeof name !== 'string') malformed(`${context}.name is not a string`)
  if (typeof exchange !== 'string') malformed(`${context}.exchange is not a string`)
  if (typeof is_active !== 'boolean') malformed(`${context}.is_active is not a boolean`)
  return { id, symbol, name, exchange, is_active } as Security
}

function assertSecurityListResponse(value: unknown): SecurityListResponse {
  if (!isPlainObject(value) || !Array.isArray(value.securities)) {
    malformed('expected { securities: [] }')
  }
  const securities = (value as { securities: unknown[] }).securities.map((item, index) =>
    assertSecurity(item, `securities[${index}]`),
  )
  return { securities }
}

function assertDailyBar(value: unknown, context: string): DailyBar {
  if (!isPlainObject(value)) malformed(`${context} is not an object`)
  const session_date = assertSessionDate(value.session_date, `${context}.session_date`)
  const open = assertDecimalString(value.open, `${context}.open`)
  const high = assertDecimalString(value.high, `${context}.high`)
  const low = assertDecimalString(value.low, `${context}.low`)
  const close = assertDecimalString(value.close, `${context}.close`)
  const volume = assertVolume(value.volume, `${context}.volume`)
  if (typeof value.data_provider !== 'string') malformed(`${context}.data_provider is not a string`)
  if (typeof value.feed !== 'string') malformed(`${context}.feed is not a string`)
  return {
    session_date,
    open,
    high,
    low,
    close,
    volume,
    data_provider: value.data_provider as string,
    feed: value.feed as string,
  }
}

function assertAscending(bars: DailyBar[]): void {
  for (let i = 1; i < bars.length; i += 1) {
    if (!(bars[i - 1].session_date < bars[i].session_date)) {
      malformed('bars are not in strictly ascending chronological order')
    }
  }
}

function assertDailyBarHistoryResponse(value: unknown): DailyBarHistoryResponse {
  if (!isPlainObject(value)) malformed('response is not an object')
  if (typeof value.symbol !== 'string') malformed('response.symbol is not a string')
  if (!isSafeInteger(value.security_id)) malformed('response.security_id is not a valid integer')
  const start = assertSessionDate(value.start, 'response.start')
  const end = assertSessionDate(value.end, 'response.end')
  if (!Array.isArray(value.bars)) malformed('response.bars is not an array')
  const bars = (value.bars as unknown[]).map((item, index) => assertDailyBar(item, `bars[${index}]`))
  assertAscending(bars)
  return {
    symbol: value.symbol,
    security_id: value.security_id as number,
    start,
    end,
    bars,
  }
}

// --- Public API --------------------------------------------------------

export async function getSecurities(options?: RequestOptions): Promise<Security[]> {
  const { status, data } = await request(`${API_PREFIX}/securities`, options?.signal)
  return withValidationError(() => assertSecurityListResponse(data).securities, status)
}

export async function getSecurity(symbol: string, options?: RequestOptions): Promise<Security> {
  const path = `${API_PREFIX}/securities/${encodeURIComponent(symbol)}`
  const { status, data } = await request(path, options?.signal)
  return withValidationError(() => assertSecurity(data, 'security'), status)
}

export async function getDailyBars(
  symbol: string,
  start: string,
  end: string,
  options?: RequestOptions,
): Promise<DailyBarHistoryResponse> {
  const query = new URLSearchParams({ start, end })
  const path = `${API_PREFIX}/securities/${encodeURIComponent(symbol)}/daily-bars?${query.toString()}`
  const { status, data } = await request(path, options?.signal)
  return withValidationError(() => assertDailyBarHistoryResponse(data), status)
}
