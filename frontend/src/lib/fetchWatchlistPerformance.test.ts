import { describe, expect, it } from 'vitest'
import type { DailyBar, DailyBarHistoryResponse } from '../api/types'
import { isAbortError } from '../api/marketDataApi'
import {
  fetchWatchlistPerformance,
  toWatchlistMemberReturn,
  MAX_CONCURRENT_WATCHLIST_REQUESTS,
  type WatchlistMemberFetchResult,
} from './fetchWatchlistPerformance'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Polls `predicate` across microtask ticks until it's true, instead of
 * assuming a fixed number of ticks separates a deferred's resolution
 * from the pool's next dispatch -- that hop count is an internal
 * implementation detail (how many `.then`/`await` links sit between
 * "the fake fetchBars' promise resolves" and "the next queued symbol's
 * fetchBars call is registered"), not something these tests should
 * hardcode. No real timer is used -- this is still fully deterministic,
 * bounded by `maxTicks`, never a real sleep. */
async function waitUntil(predicate: () => boolean, maxTicks = 100): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) return
    await Promise.resolve()
  }
  throw new Error('waitUntil: condition was never met within the allotted microtask ticks')
}

/** Lets many microtask ticks pass with no particular condition to wait
 * for -- used before a *negative* assertion ("nothing new happened"), so
 * the implementation has every realistic chance to do the wrong thing
 * before the test concludes it didn't. */
async function flushMicrotasks(ticks = 20): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve()
  }
}

function makeBar(overrides: Partial<DailyBar> = {}): DailyBar {
  return {
    session_date: '2026-01-05',
    open: '100.0000',
    high: '105.0000',
    low: '99.0000',
    close: '100.0000',
    volume: 1_000_000,
    data_provider: 'alpaca',
    feed: 'iex',
    ...overrides,
  }
}

function makeResponse(symbol: string, bars: DailyBar[]): DailyBarHistoryResponse {
  return { symbol, security_id: 1, start: '2026-01-01', end: '2026-01-31', bars }
}

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError')
}

/** A fake `fetchBars` that never resolves on its own -- each call gets
 * its own controllable deferred promise, and the harness tracks how many
 * calls are simultaneously in flight so concurrency itself can be
 * asserted on directly, without timers. */
function createTrackedFetchBars() {
  const calls: Array<{ symbol: string; start: string; end: string }> = []
  const deferredsBySymbol = new Map<string, ReturnType<typeof createDeferred<DailyBarHistoryResponse>>>()
  let activeCount = 0
  let peakActiveCount = 0

  const fetchBars = (symbol: string, start: string, end: string): Promise<DailyBarHistoryResponse> => {
    calls.push({ symbol, start, end })
    activeCount += 1
    peakActiveCount = Math.max(peakActiveCount, activeCount)
    const deferred = createDeferred<DailyBarHistoryResponse>()
    deferredsBySymbol.set(symbol, deferred)
    return deferred.promise.finally(() => {
      activeCount -= 1
    })
  }

  return {
    fetchBars,
    calls,
    deferredsBySymbol,
    getPeakActiveCount: () => peakActiveCount,
    getActiveCount: () => activeCount,
  }
}

const START = '2026-01-01'
const END = '2026-01-31'

describe('fetchWatchlistPerformance - empty and small inputs', () => {
  it('resolves to an empty array and makes no requests for an empty symbol list', async () => {
    const { fetchBars, calls } = createTrackedFetchBars()

    const result = await fetchWatchlistPerformance([], START, END, { fetchBars })

    expect(result).toEqual([])
    expect(calls).toHaveLength(0)
  })

  it('fetches exactly one security', async () => {
    const { fetchBars, calls, deferredsBySymbol } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(['AAPL'], START, END, { fetchBars })
    deferredsBySymbol.get('AAPL')!.resolve(makeResponse('AAPL', []))
    const result = await promise

    expect(calls).toHaveLength(1)
    expect(result).toEqual([{ symbol: 'AAPL', status: 'unavailable', reason: 'no-data' }])
  })

  it('fetches multiple securities concurrently', async () => {
    const { fetchBars, calls, deferredsBySymbol } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(['AAPL', 'MSFT', 'NVDA'], START, END, { fetchBars })
    for (const symbol of ['AAPL', 'MSFT', 'NVDA']) {
      deferredsBySymbol.get(symbol)!.resolve(makeResponse(symbol, []))
    }
    await promise

    expect(calls.map((c) => c.symbol).sort()).toEqual(['AAPL', 'MSFT', 'NVDA'])
  })
})

describe('fetchWatchlistPerformance - bounded concurrency', () => {
  it('never starts more than MAX_CONCURRENT_WATCHLIST_REQUESTS requests at once, even with many more symbols', async () => {
    const symbols = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
    const { fetchBars, calls, deferredsBySymbol, getPeakActiveCount } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(symbols, START, END, { fetchBars })
    await waitUntil(() => calls.length >= MAX_CONCURRENT_WATCHLIST_REQUESTS)
    // Give the implementation every chance to (incorrectly) start a 5th
    // before asserting it never does.
    await flushMicrotasks()

    expect(calls).toHaveLength(MAX_CONCURRENT_WATCHLIST_REQUESTS)
    expect(getPeakActiveCount()).toBeLessThanOrEqual(MAX_CONCURRENT_WATCHLIST_REQUESTS)

    // Resolve everything, waiting for each subsequent dispatch as it
    // comes, so the test doesn't leave a dangling promise.
    for (const symbol of symbols) {
      await waitUntil(() => deferredsBySymbol.has(symbol))
      deferredsBySymbol.get(symbol)!.resolve(makeResponse(symbol, []))
    }
    await promise
  })

  it('includes every symbol in the final result, even far beyond the concurrency limit', async () => {
    const symbols = Array.from({ length: 10 }, (_, i) => `SYM${i}`)
    const { fetchBars, deferredsBySymbol } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(symbols, START, END, { fetchBars })

    for (const symbol of symbols) {
      await waitUntil(() => deferredsBySymbol.has(symbol))
      deferredsBySymbol.get(symbol)!.resolve(makeResponse(symbol, []))
    }

    const result = await promise
    expect(result).toHaveLength(10)
    expect(result.map((r) => r.symbol)).toEqual(symbols)
  })

  it('replenishes the pool as soon as one request settles, without waiting for the others', async () => {
    const symbols = ['A', 'B', 'C', 'D', 'E', 'F']
    const { fetchBars, calls, deferredsBySymbol } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(symbols, START, END, { fetchBars })
    await waitUntil(() => calls.length >= 4)
    expect(calls).toHaveLength(4)

    deferredsBySymbol.get('A')!.resolve(makeResponse('A', []))

    // A 5th request should start, even though B/C/D are still pending --
    // the freed slot is reused immediately, not held open until the
    // whole current "round" finishes.
    await waitUntil(() => calls.length >= 5)
    expect(calls.map((c) => c.symbol)).toContain('E')

    for (const symbol of ['B', 'C', 'D', 'E', 'F']) {
      await waitUntil(() => deferredsBySymbol.has(symbol))
      deferredsBySymbol.get(symbol)!.resolve(makeResponse(symbol, []))
    }
    await promise
  })
})

describe('fetchWatchlistPerformance - result ordering', () => {
  it('returns results in the original symbol order regardless of completion order', async () => {
    const symbols = ['AAPL', 'MSFT', 'NVDA', 'SPY']
    const { fetchBars, deferredsBySymbol } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(symbols, START, END, { fetchBars })
    await Promise.resolve()

    // Resolve in reverse completion order.
    for (const symbol of [...symbols].reverse()) {
      deferredsBySymbol.get(symbol)!.resolve(makeResponse(symbol, []))
      await Promise.resolve()
    }

    const result = await promise
    expect(result.map((r) => r.symbol)).toEqual(symbols)
  })
})

describe('fetchWatchlistPerformance - duplicate symbols', () => {
  it('fetches a repeated symbol only once, and shares that result across every position it appears at', async () => {
    const { fetchBars, calls, deferredsBySymbol } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(['AAPL', 'AAPL', 'MSFT'], START, END, { fetchBars })
    await Promise.resolve()

    expect(calls).toHaveLength(2)
    expect(calls.map((c) => c.symbol)).toEqual(['AAPL', 'MSFT'])

    deferredsBySymbol.get('AAPL')!.resolve(makeResponse('AAPL', []))
    deferredsBySymbol.get('MSFT')!.resolve(makeResponse('MSFT', []))
    const result = await promise

    expect(result).toHaveLength(3)
    expect(result[0]).toBe(result[1])
    expect(result[2]).not.toBe(result[0])
  })
})

describe('fetchWatchlistPerformance - classification wiring', () => {
  it('produces an unavailable/no-data result for a symbol with zero bars', async () => {
    const { fetchBars, deferredsBySymbol } = createTrackedFetchBars()
    const promise = fetchWatchlistPerformance(['AAPL'], START, END, { fetchBars })
    deferredsBySymbol.get('AAPL')!.resolve(makeResponse('AAPL', []))

    expect(await promise).toEqual([{ symbol: 'AAPL', status: 'unavailable', reason: 'no-data' }])
  })

  it('produces an unavailable/insufficient-observations result for a symbol with exactly one bar', async () => {
    const { fetchBars, deferredsBySymbol } = createTrackedFetchBars()
    const promise = fetchWatchlistPerformance(['AAPL'], START, END, { fetchBars })
    deferredsBySymbol.get('AAPL')!.resolve(makeResponse('AAPL', [makeBar()]))

    expect(await promise).toEqual([{ symbol: 'AAPL', status: 'unavailable', reason: 'insufficient-observations' }])
  })

  it('produces a valid observed result for a symbol with two or more bars, matching deriveObservedWindowResult exactly', async () => {
    const bars = [
      makeBar({ session_date: '2026-01-05', close: '100.0000' }),
      makeBar({ session_date: '2026-01-09', close: '110.0000' }),
    ]
    const { fetchBars, deferredsBySymbol } = createTrackedFetchBars()
    const promise = fetchWatchlistPerformance(['AAPL'], '2026-01-05', '2026-01-09', { fetchBars })
    deferredsBySymbol.get('AAPL')!.resolve(makeResponse('AAPL', bars))

    const [result] = await promise
    expect(result).toEqual({
      symbol: 'AAPL',
      status: 'observed',
      returnPercent: '10.00',
      observedStart: '2026-01-05',
      observedEnd: '2026-01-09',
      latestClose: '110.0000',
      startMatchesRequested: true,
      endMatchesRequested: true,
    })
  })

  it('produces an unavailable/invalid-price result when the baseline close is zero, never a manufactured return', async () => {
    const bars = [makeBar({ session_date: '2026-01-05', close: '0.0000' }), makeBar({ session_date: '2026-01-06' })]
    const { fetchBars, deferredsBySymbol } = createTrackedFetchBars()
    const promise = fetchWatchlistPerformance(['AAPL'], START, END, { fetchBars })
    deferredsBySymbol.get('AAPL')!.resolve(makeResponse('AAPL', bars))

    expect(await promise).toEqual([{ symbol: 'AAPL', status: 'unavailable', reason: 'invalid-price' }])
  })
})

describe('fetchWatchlistPerformance - independent request failures', () => {
  it('reports one failed symbol as "failed" while an unrelated successful symbol remains unaffected', async () => {
    const { fetchBars, deferredsBySymbol } = createTrackedFetchBars()
    const promise = fetchWatchlistPerformance(['AAPL', 'MSFT'], START, END, { fetchBars })

    deferredsBySymbol.get('AAPL')!.reject(new Error('503 Service Unavailable'))
    deferredsBySymbol.get('MSFT')!.resolve(makeResponse('MSFT', []))

    const result = await promise
    expect(result).toEqual([
      { symbol: 'AAPL', status: 'failed' },
      { symbol: 'MSFT', status: 'unavailable', reason: 'no-data' },
    ])
  })

  it('reports multiple independent failures without discarding any successful result', async () => {
    const { fetchBars, deferredsBySymbol } = createTrackedFetchBars()
    const promise = fetchWatchlistPerformance(['AAPL', 'MSFT', 'NVDA'], START, END, { fetchBars })

    deferredsBySymbol.get('AAPL')!.reject(new Error('network error'))
    deferredsBySymbol.get('MSFT')!.reject(new Error('network error'))
    deferredsBySymbol.get('NVDA')!.resolve(makeResponse('NVDA', []))

    const result = await promise
    expect(result.filter((r) => r.status === 'failed')).toHaveLength(2)
    expect(result.find((r) => r.symbol === 'NVDA')).toEqual({
      symbol: 'NVDA',
      status: 'unavailable',
      reason: 'no-data',
    })
  })
})

describe('fetchWatchlistPerformance - cancellation', () => {
  it('rejects immediately, with no requests made, when the signal is already aborted before the call', async () => {
    const controller = new AbortController()
    controller.abort()
    const { fetchBars, calls } = createTrackedFetchBars()

    await expect(
      fetchWatchlistPerformance(['AAPL', 'MSFT'], START, END, { signal: controller.signal, fetchBars }),
    ).rejects.toSatisfy((error: unknown) => isAbortError(error))
    expect(calls).toHaveLength(0)
  })

  it('rejects the whole batch (never a per-symbol failed result) when aborted while requests are in flight', async () => {
    const controller = new AbortController()
    const { fetchBars, deferredsBySymbol } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(['AAPL', 'MSFT'], START, END, {
      signal: controller.signal,
      fetchBars,
    })
    await Promise.resolve()

    controller.abort()
    deferredsBySymbol.get('AAPL')!.reject(abortError())
    deferredsBySymbol.get('MSFT')!.reject(abortError())

    await expect(promise).rejects.toSatisfy((error: unknown) => isAbortError(error))
  })

  it('never starts a queued request once the signal is aborted, even as in-flight slots free up', async () => {
    const symbols = ['A', 'B', 'C', 'D', 'E', 'F']
    const controller = new AbortController()
    const { fetchBars, calls, deferredsBySymbol } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(symbols, START, END, { signal: controller.signal, fetchBars })
    await Promise.resolve()
    expect(calls).toHaveLength(4)

    controller.abort()
    // A and B resolve successfully (not via rejection) -- their slots
    // free up, but the signal is already aborted, so no new request
    // (E or F) should ever be dispatched.
    deferredsBySymbol.get('A')!.resolve(makeResponse('A', []))
    deferredsBySymbol.get('B')!.resolve(makeResponse('B', []))
    await flushMicrotasks()

    expect(calls).toHaveLength(4)
    expect(calls.map((c) => c.symbol)).not.toContain('E')
    expect(calls.map((c) => c.symbol)).not.toContain('F')

    // Settle the remaining in-flight ones so the promise resolves/rejects
    // and nothing is left dangling.
    deferredsBySymbol.get('C')!.reject(abortError())
    deferredsBySymbol.get('D')!.reject(abortError())
    await expect(promise).rejects.toSatisfy((error: unknown) => isAbortError(error))
  })

  it('distinguishes batch cancellation (a rejection) from an ordinary per-symbol failure (a resolved "failed" entry)', async () => {
    const { fetchBars: fetchBarsOrdinary, deferredsBySymbol: deferredsOrdinary } = createTrackedFetchBars()
    const ordinaryPromise = fetchWatchlistPerformance(['AAPL'], START, END, { fetchBars: fetchBarsOrdinary })
    deferredsOrdinary.get('AAPL')!.reject(new Error('503'))
    await expect(ordinaryPromise).resolves.toEqual([{ symbol: 'AAPL', status: 'failed' }])

    const controller = new AbortController()
    controller.abort()
    const { fetchBars: fetchBarsAborted } = createTrackedFetchBars()
    await expect(
      fetchWatchlistPerformance(['AAPL'], START, END, { signal: controller.signal, fetchBars: fetchBarsAborted }),
    ).rejects.toSatisfy((error: unknown) => isAbortError(error))
  })

  it('leaves no unhandled promise rejection when every in-flight request rejects with an abort error at once', async () => {
    const symbols = ['A', 'B', 'C', 'D']
    const controller = new AbortController()
    const { fetchBars, calls, deferredsBySymbol } = createTrackedFetchBars()

    const promise = fetchWatchlistPerformance(symbols, START, END, { signal: controller.signal, fetchBars })
    await Promise.resolve()
    expect(calls).toHaveLength(4)

    controller.abort()
    // All four in-flight requests reject with an abort error in the same
    // tick -- Promise.allSettled inside the implementation is what
    // guarantees every one of these rejections is actually observed,
    // rather than only the first one Promise.all would have noticed.
    for (const symbol of symbols) {
      deferredsBySymbol.get(symbol)!.reject(abortError())
    }

    await expect(promise).rejects.toSatisfy((error: unknown) => isAbortError(error))
  })
})

describe('toWatchlistMemberReturn', () => {
  it('maps an observed result down to the minimal shape, dropping display-only fields', () => {
    const rich: WatchlistMemberFetchResult = {
      symbol: 'AAPL',
      status: 'observed',
      returnPercent: '5.00',
      observedStart: '2026-01-05',
      observedEnd: '2026-01-09',
      latestClose: '110.0000',
      startMatchesRequested: true,
      endMatchesRequested: true,
    }

    expect(toWatchlistMemberReturn(rich)).toEqual({ symbol: 'AAPL', status: 'observed', returnPercent: '5.00' })
  })

  it('maps an unavailable result down to the minimal shape, dropping the reason', () => {
    const rich: WatchlistMemberFetchResult = { symbol: 'AAPL', status: 'unavailable', reason: 'no-data' }

    expect(toWatchlistMemberReturn(rich)).toEqual({ symbol: 'AAPL', status: 'unavailable' })
  })

  it('maps a failed result through unchanged', () => {
    const rich: WatchlistMemberFetchResult = { symbol: 'AAPL', status: 'failed' }

    expect(toWatchlistMemberReturn(rich)).toEqual({ symbol: 'AAPL', status: 'failed' })
  })
})
