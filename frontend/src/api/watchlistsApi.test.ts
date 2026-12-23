import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, isAbortError } from './marketDataApi'
import {
  addWatchlistSecurity,
  createWatchlist,
  deleteWatchlist,
  getWatchlist,
  getWatchlists,
  removeWatchlistSecurity,
  renameWatchlist,
} from './watchlistsApi'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function emptyResponse(status = 204): Response {
  return new Response(null, { status })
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

const VALID_MEMBERSHIP = {
  security: VALID_SECURITY,
  added_at: '2026-01-05T12:00:00.123456+00:00',
}

const VALID_WATCHLIST = {
  id: 7,
  name: 'Tech',
  created_at: '2026-01-01T09:00:00+00:00',
  updated_at: '2026-01-01T09:00:00+00:00',
  securities: [VALID_MEMBERSHIP],
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('getWatchlists', () => {
  it('fetches the watchlist list with a bare GET', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ watchlists: [VALID_WATCHLIST] }))

    const result = await getWatchlists()

    expect(result).toEqual([VALID_WATCHLIST])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/watchlists', { signal: undefined })
  })

  it('validates each nested Security on every membership', async () => {
    const { name: _unused, ...securityWithoutName } = VALID_SECURITY
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        watchlists: [
          { ...VALID_WATCHLIST, securities: [{ ...VALID_MEMBERSHIP, security: securityWithoutName }] },
        ],
      }),
    )

    await expect(getWatchlists()).rejects.toMatchObject({ kind: 'validation' })
  })

  it('rejects a malformed wrapper shape', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ notWatchlists: [] }))

    await expect(getWatchlists()).rejects.toMatchObject({ kind: 'validation' })
  })

  it('rejects a response body that is not valid JSON', async () => {
    fetchMock.mockResolvedValueOnce(malformedJsonResponse(200))

    await expect(getWatchlists()).rejects.toMatchObject({ status: 200, kind: 'validation' })
  })

  it('forwards an AbortSignal and lets AbortError propagate unchanged', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'))
    const controller = new AbortController()

    let caught: unknown
    try {
      await getWatchlists({ signal: controller.signal })
    } catch (error) {
      caught = error
    }

    expect(fetchMock).toHaveBeenCalledWith('/api/v1/watchlists', { signal: controller.signal })
    expect(caught).not.toBeInstanceOf(ApiError)
    expect(isAbortError(caught)).toBe(true)
  })

  it('surfaces a network failure as an ApiError with status 0', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await expect(getWatchlists()).rejects.toMatchObject({ status: 0, kind: 'network' })
  })
})

describe('getWatchlist', () => {
  it('fetches a single watchlist by id', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(VALID_WATCHLIST))

    const result = await getWatchlist(7)

    expect(result).toEqual(VALID_WATCHLIST)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/watchlists/7', { signal: undefined })
  })

  it('surfaces 404 as an ApiError carrying the real status and message', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: "No watchlist registered for id 999" }, 404))

    await expect(getWatchlist(999)).rejects.toMatchObject({
      status: 404,
      kind: 'http',
      message: 'No watchlist registered for id 999',
    })
  })

  it('rejects a watchlist missing a required field', async () => {
    const { name: _unused, ...withoutName } = VALID_WATCHLIST
    fetchMock.mockResolvedValueOnce(jsonResponse(withoutName))

    await expect(getWatchlist(7)).rejects.toMatchObject({ kind: 'validation' })
  })

  it('rejects an id that is not a valid integer', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...VALID_WATCHLIST, id: '7' }))

    await expect(getWatchlist(7)).rejects.toMatchObject({ kind: 'validation' })
  })

  it('rejects a malformed created_at timestamp', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...VALID_WATCHLIST, created_at: 'not-a-date' }))

    await expect(getWatchlist(7)).rejects.toMatchObject({ kind: 'validation' })
  })

  it('rejects a securities field that is not an array', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...VALID_WATCHLIST, securities: 'not-an-array' }))

    await expect(getWatchlist(7)).rejects.toMatchObject({ kind: 'validation' })
  })

  it('rejects a membership missing added_at', async () => {
    const { added_at: _unused, ...membershipWithoutAddedAt } = VALID_MEMBERSHIP
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ ...VALID_WATCHLIST, securities: [membershipWithoutAddedAt] }),
    )

    await expect(getWatchlist(7)).rejects.toMatchObject({ kind: 'validation' })
  })

  it('accepts an empty securities array', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...VALID_WATCHLIST, securities: [] }))

    const result = await getWatchlist(7)

    expect(result.securities).toEqual([])
  })
})

describe('createWatchlist', () => {
  it('issues a POST with a JSON body and the matching Content-Type', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(VALID_WATCHLIST, 201))

    const result = await createWatchlist('Tech')

    expect(result).toEqual(VALID_WATCHLIST)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/watchlists', {
      signal: undefined,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Tech' }),
    })
  })

  it('surfaces a duplicate-name 409 as an ApiError, not a silent success', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ detail: "A watchlist named 'Tech' already exists" }, 409),
    )

    await expect(createWatchlist('Tech')).rejects.toMatchObject({
      status: 409,
      kind: 'http',
      message: "A watchlist named 'Tech' already exists",
    })
  })

  it('extracts a usable message from a 422 array-shaped detail', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { detail: [{ loc: ['body', 'name'], msg: 'name must not be blank', type: 'value_error' }] },
        422,
      ),
    )

    await expect(createWatchlist('   ')).rejects.toMatchObject({
      status: 422,
      kind: 'http',
      message: 'name must not be blank',
    })
  })

  it('joins multiple 422 validation messages into one readable message', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          detail: [
            { loc: ['body', 'name'], msg: 'name must not be blank', type: 'value_error' },
            { loc: ['body', 'name'], msg: 'name is too long', type: 'value_error' },
          ],
        },
        422,
      ),
    )

    await expect(createWatchlist('')).rejects.toMatchObject({
      status: 422,
      kind: 'http',
      message: 'name must not be blank; name is too long',
    })
  })

  it('falls back to a generic message for a malformed 422 payload, never a raw object', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: [{ unexpected: 'shape' }] }, 422))

    await expect(createWatchlist('Tech')).rejects.toMatchObject({
      status: 422,
      kind: 'http',
      message: 'Request to /api/v1/watchlists failed with status 422',
    })
  })

  it('falls back to a generic message when detail itself is missing entirely', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 500))

    await expect(createWatchlist('Tech')).rejects.toMatchObject({
      status: 500,
      kind: 'http',
      message: 'Request to /api/v1/watchlists failed with status 500',
    })
  })

  it('never retries a failed write', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: 'internal error' }, 500))

    await expect(createWatchlist('Tech')).rejects.toMatchObject({ status: 500 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not treat an aborted write as a known outcome', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'))
    const controller = new AbortController()

    let caught: unknown
    try {
      await createWatchlist('Tech', { signal: controller.signal })
    } catch (error) {
      caught = error
    }

    expect(caught).not.toBeInstanceOf(ApiError)
    expect(isAbortError(caught)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('renameWatchlist', () => {
  it('issues a PATCH with a JSON body to the watchlist path', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...VALID_WATCHLIST, name: 'Tech Renamed' }))

    const result = await renameWatchlist(7, 'Tech Renamed')

    expect(result.name).toBe('Tech Renamed')
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/watchlists/7', {
      signal: undefined,
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Tech Renamed' }),
    })
  })

  it('surfaces 404 for a watchlist that no longer exists', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: 'No watchlist registered for id 999' }, 404))

    await expect(renameWatchlist(999, 'New Name')).rejects.toMatchObject({ status: 404, kind: 'http' })
  })

  it('surfaces 409 for a rename that collides with an existing name', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ detail: "A watchlist named 'Tech' already exists" }, 409),
    )

    await expect(renameWatchlist(7, 'Tech')).rejects.toMatchObject({ status: 409, kind: 'http' })
  })
})

describe('deleteWatchlist', () => {
  it('issues a DELETE with no body and resolves without parsing a 204', async () => {
    fetchMock.mockResolvedValueOnce(emptyResponse(204))

    await expect(deleteWatchlist(7)).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/watchlists/7', {
      signal: undefined,
      method: 'DELETE',
    })
  })

  it('surfaces 404 for a watchlist that does not exist', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: 'No watchlist registered for id 999' }, 404))

    await expect(deleteWatchlist(999)).rejects.toMatchObject({ status: 404, kind: 'http' })
  })

  it('never attempts to parse JSON from a 204 body, even if json() would reject', async () => {
    const strictEmptyResponse: Response = {
      ok: true,
      status: 204,
      json: () => Promise.reject(new SyntaxError('Unexpected end of JSON input')),
    } as unknown as Response
    fetchMock.mockResolvedValueOnce(strictEmptyResponse)

    await expect(deleteWatchlist(7)).resolves.toBeUndefined()
  })
})

describe('addWatchlistSecurity', () => {
  it('issues a POST to the securities sub-path with security_id in the body', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(VALID_WATCHLIST, 201))

    const result = await addWatchlistSecurity(7, 1)

    expect(result).toEqual(VALID_WATCHLIST)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/watchlists/7/securities', {
      signal: undefined,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ security_id: 1 }),
    })
  })

  it('surfaces 404 when the watchlist or security does not exist', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ detail: 'No security registered for id 999' }, 404),
    )

    await expect(addWatchlistSecurity(7, 999)).rejects.toMatchObject({ status: 404, kind: 'http' })
  })

  it('surfaces 409 for an already-present membership, not a silent success', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ detail: 'Security 1 is already in watchlist 7' }, 409),
    )

    await expect(addWatchlistSecurity(7, 1)).rejects.toMatchObject({
      status: 409,
      kind: 'http',
      message: 'Security 1 is already in watchlist 7',
    })
  })

  it('surfaces a 422 for an invalid security_id', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { detail: [{ loc: ['body', 'security_id'], msg: 'Input should be greater than 0', type: 'greater_than' }] },
        422,
      ),
    )

    await expect(addWatchlistSecurity(7, 0)).rejects.toMatchObject({
      status: 422,
      kind: 'http',
      message: 'Input should be greater than 0',
    })
  })
})

describe('removeWatchlistSecurity', () => {
  it('issues a DELETE to the membership path with no body', async () => {
    fetchMock.mockResolvedValueOnce(emptyResponse(204))

    await expect(removeWatchlistSecurity(7, 1)).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/watchlists/7/securities/1', {
      signal: undefined,
      method: 'DELETE',
    })
  })

  it('surfaces 404 when the watchlist is gone', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: 'No watchlist registered for id 999' }, 404))

    await expect(removeWatchlistSecurity(999, 1)).rejects.toMatchObject({ status: 404, kind: 'http' })
  })

  it('surfaces 404 when the membership itself is gone', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ detail: 'Security 1 is not a member of watchlist 7' }, 404),
    )

    await expect(removeWatchlistSecurity(7, 1)).rejects.toMatchObject({ status: 404, kind: 'http' })
  })

  it('never retries and never automatically reissues after an abort', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'))
    const controller = new AbortController()

    let caught: unknown
    try {
      await removeWatchlistSecurity(7, 1, { signal: controller.signal })
    } catch (error) {
      caught = error
    }

    expect(isAbortError(caught)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
