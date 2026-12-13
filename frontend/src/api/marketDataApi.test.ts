import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, getDailyBars, getSecurities, getSecurity } from './marketDataApi'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function malformedJsonResponse(status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.reject(new SyntaxError('Unexpected token')),
  } as unknown as Response
}

const VALID_SECURITY = {
  id: 1,
  symbol: 'AAPL',
  name: 'Apple Inc.',
  exchange: 'NASDAQ',
  is_active: true,
}

const VALID_BAR = {
  session_date: '2026-01-05',
  open: '19.9900',
  high: '178.0800',
  low: '0.0001',
  close: '100.5000',
  volume: 1_000_000,
  data_provider: 'alpaca',
  feed: 'iex',
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('getSecurities', () => {
  it('fetches and returns the securities list', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ securities: [VALID_SECURITY] }))

    const result = await getSecurities()

    expect(result).toEqual([VALID_SECURITY])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/securities', { signal: undefined })
  })

  it('does not issue more than one fetch per call', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ securities: [] }))

    await getSecurities()

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects a malformed wrapper shape', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ notSecurities: [] }))

    await expect(getSecurities()).rejects.toMatchObject({ kind: 'validation' })
  })

  it('rejects a security with a missing required field', async () => {
    const { name: _unused, ...withoutName } = VALID_SECURITY
    fetchMock.mockResolvedValueOnce(jsonResponse({ securities: [withoutName] }))

    await expect(getSecurities()).rejects.toThrow(ApiError)
  })
})

describe('getSecurity', () => {
  it('fetches a single security and encodes the symbol in the path', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(VALID_SECURITY))

    const result = await getSecurity('AAPL')

    expect(result).toEqual(VALID_SECURITY)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/securities/AAPL', { signal: undefined })
  })

  it('percent-encodes symbols with special characters', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(VALID_SECURITY))

    await getSecurity('BRK/B')

    expect(fetchMock).toHaveBeenCalledWith('/api/v1/securities/BRK%2FB', { signal: undefined })
  })

  it('surfaces 404 as an ApiError carrying the real status, not a null/empty fallback', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: "No security registered for symbol 'ZZZZ'" }, 404))

    await expect(getSecurity('ZZZZ')).rejects.toMatchObject({
      status: 404,
      kind: 'http',
      message: "No security registered for symbol 'ZZZZ'",
    })
  })

  it('rejects malformed field types instead of returning plausible-looking data', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...VALID_SECURITY, is_active: 'yes' }))

    await expect(getSecurity('AAPL')).rejects.toMatchObject({ kind: 'validation' })
  })
})

describe('getDailyBars', () => {
  it('fetches daily bars with start/end as query parameters', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: [VALID_BAR],
      }),
    )

    const result = await getDailyBars('AAPL', '2026-01-01', '2026-01-31')

    expect(result.bars).toEqual([VALID_BAR])
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/securities/AAPL/daily-bars?start=2026-01-01&end=2026-01-31',
      { signal: undefined },
    )
  })

  it('preserves OHLC values as exact decimal strings, never parsed to float', async () => {
    const preciseBar = { ...VALID_BAR, open: '0.0001', high: '178.0800' }
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: [preciseBar],
      }),
    )

    const result = await getDailyBars('AAPL', '2026-01-01', '2026-01-31')

    expect(result.bars[0].open).toBe('0.0001')
    expect(typeof result.bars[0].open).toBe('string')
    expect(result.bars[0].high).toBe('178.0800')
  })

  it('accepts a valid YYYY-MM-DD session_date', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: [VALID_BAR],
      }),
    )

    const result = await getDailyBars('AAPL', '2026-01-01', '2026-01-31')

    expect(result.bars[0].session_date).toBe('2026-01-05')
  })

  it('rejects a session_date that is not a real calendar date', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: [{ ...VALID_BAR, session_date: '2026-02-30' }],
      }),
    )

    await expect(getDailyBars('AAPL', '2026-01-01', '2026-01-31')).rejects.toMatchObject({
      kind: 'validation',
    })
  })

  async function dailyBarsWithSessionDate(sessionDate: string) {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: [{ ...VALID_BAR, session_date: sessionDate }],
      }),
    )
    return getDailyBars('AAPL', '2026-01-01', '2026-01-31')
  }

  it('accepts a valid leap day (2024-02-29)', async () => {
    const result = await dailyBarsWithSessionDate('2024-02-29')

    expect(result.bars[0].session_date).toBe('2024-02-29')
  })

  it('rejects an invalid leap day on a non-leap year (2026-02-29)', async () => {
    await expect(dailyBarsWithSessionDate('2026-02-29')).rejects.toMatchObject({ kind: 'validation' })
  })

  it('accepts an early-year date without the two-digit-year-to-1900s remapping bug (0099-01-01)', async () => {
    const result = await dailyBarsWithSessionDate('0099-01-01')

    expect(result.bars[0].session_date).toBe('0099-01-01')
  })

  it('rejects year 0000, consistent with there being no date.min below year 1', async () => {
    await expect(dailyBarsWithSessionDate('0000-01-01')).rejects.toMatchObject({ kind: 'validation' })
  })

  it('surfaces a 422 (e.g. reversed date range) as an ApiError', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ detail: 'start (2026-01-31) must not be after end (2026-01-01)' }, 422),
    )

    await expect(getDailyBars('AAPL', '2026-01-31', '2026-01-01')).rejects.toMatchObject({
      status: 422,
      kind: 'http',
    })
  })

  it('surfaces a 500 as an ApiError without retrying', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: 'internal error' }, 500))

    await expect(getDailyBars('AAPL', '2026-01-01', '2026-01-31')).rejects.toMatchObject({
      status: 500,
      kind: 'http',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('surfaces a network failure as an ApiError with status 0, distinct from an HTTP error', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await expect(getDailyBars('AAPL', '2026-01-01', '2026-01-31')).rejects.toMatchObject({
      status: 0,
      kind: 'network',
    })
  })

  it('lets AbortError propagate unchanged so callers can ignore a cancelled request', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'))

    const controller = new AbortController()
    let caught: unknown
    try {
      await getDailyBars('AAPL', '2026-01-01', '2026-01-31', { signal: controller.signal })
    } catch (error) {
      caught = error
    }

    expect(caught).not.toBeInstanceOf(ApiError)
    expect((caught as { name?: string }).name).toBe('AbortError')
  })

  it('rejects a response body that is not valid JSON, as a validation failure not an HTTP failure', async () => {
    fetchMock.mockResolvedValueOnce(malformedJsonResponse(200))

    await expect(getDailyBars('AAPL', '2026-01-01', '2026-01-31')).rejects.toMatchObject({
      status: 200,
      kind: 'validation',
    })
  })

  it('lets AbortError propagate unchanged when cancellation occurs while reading a successful response body', async () => {
    const abortDuringParse: Response = {
      ok: true,
      status: 200,
      json: () => Promise.reject(new DOMException('The operation was aborted.', 'AbortError')),
    } as unknown as Response
    fetchMock.mockResolvedValueOnce(abortDuringParse)

    const controller = new AbortController()
    let caught: unknown
    try {
      await getDailyBars('AAPL', '2026-01-01', '2026-01-31', { signal: controller.signal })
    } catch (error) {
      caught = error
    }

    expect(caught).not.toBeInstanceOf(ApiError)
    expect((caught as { name?: string }).name).toBe('AbortError')
  })

  it('rejects a bars array containing a non-array value for bars', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: 'not-an-array',
      }),
    )

    await expect(getDailyBars('AAPL', '2026-01-01', '2026-01-31')).rejects.toMatchObject({
      kind: 'validation',
    })
  })

  it('rejects OHLC fields that come back as numbers instead of strings', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: [{ ...VALID_BAR, close: 100.5 }],
      }),
    )

    await expect(getDailyBars('AAPL', '2026-01-01', '2026-01-31')).rejects.toMatchObject({
      kind: 'validation',
    })
  })

  it('rejects volume values that are not safe integers', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: [{ ...VALID_BAR, volume: 1.5 }],
      }),
    )

    await expect(getDailyBars('AAPL', '2026-01-01', '2026-01-31')).rejects.toMatchObject({
      kind: 'validation',
    })
  })

  it('rejects a response missing a required field entirely', async () => {
    const { security_id: _unused, ...withoutSecurityId } = {
      symbol: 'AAPL',
      security_id: 1,
      start: '2026-01-01',
      end: '2026-01-31',
      bars: [VALID_BAR],
    }
    fetchMock.mockResolvedValueOnce(jsonResponse(withoutSecurityId))

    await expect(getDailyBars('AAPL', '2026-01-01', '2026-01-31')).rejects.toMatchObject({
      kind: 'validation',
    })
  })

  it('rejects bars that are not in strictly ascending chronological order', async () => {
    const outOfOrder = [
      { ...VALID_BAR, session_date: '2026-01-07' },
      { ...VALID_BAR, session_date: '2026-01-05' },
      { ...VALID_BAR, session_date: '2026-01-06' },
    ]
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: outOfOrder,
      }),
    )

    await expect(getDailyBars('AAPL', '2026-01-01', '2026-01-31')).rejects.toMatchObject({
      kind: 'validation',
    })
  })

  it('accepts an empty bars array', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        symbol: 'AAPL',
        security_id: 1,
        start: '2026-01-01',
        end: '2026-01-31',
        bars: [],
      }),
    )

    const result = await getDailyBars('AAPL', '2026-01-01', '2026-01-31')

    expect(result.bars).toEqual([])
  })
})
