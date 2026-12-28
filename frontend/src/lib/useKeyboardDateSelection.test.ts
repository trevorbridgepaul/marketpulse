import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useKeyboardDateSelection } from './useKeyboardDateSelection'

const AXIS = ['2026-01-05', '2026-01-06', '2026-01-07']

describe('useKeyboardDateSelection - initial state', () => {
  it('starts with no selected date', () => {
    const { result } = renderHook(() => useKeyboardDateSelection(AXIS, 'owner-a'))

    expect(result.current.selectedDate).toBeNull()
  })
})

describe('useKeyboardDateSelection - navigation through observations', () => {
  it('navigate(ArrowRight) selects the last observation from no prior selection', () => {
    const { result } = renderHook(() => useKeyboardDateSelection(AXIS, 'owner-a'))

    act(() => result.current.navigate('ArrowRight'))

    expect(result.current.selectedDate).toBe('2026-01-07')
  })

  it('steps backward and forward through observations across multiple calls', () => {
    const { result } = renderHook(() => useKeyboardDateSelection(AXIS, 'owner-a'))

    act(() => result.current.navigate('ArrowLeft')) // no selection -> second-to-last
    expect(result.current.selectedDate).toBe('2026-01-06')

    act(() => result.current.navigate('ArrowLeft'))
    expect(result.current.selectedDate).toBe('2026-01-05')

    act(() => result.current.navigate('ArrowRight'))
    expect(result.current.selectedDate).toBe('2026-01-06')
  })
})

describe('useKeyboardDateSelection - Home and End', () => {
  it('Home selects the first observation, End selects the last', () => {
    const { result } = renderHook(() => useKeyboardDateSelection(AXIS, 'owner-a'))

    act(() => result.current.navigate('Home'))
    expect(result.current.selectedDate).toBe('2026-01-05')

    act(() => result.current.navigate('End'))
    expect(result.current.selectedDate).toBe('2026-01-07')
  })
})

describe('useKeyboardDateSelection - boundary behavior', () => {
  it('clamps at the first and last observation without wrapping', () => {
    const { result } = renderHook(() => useKeyboardDateSelection(AXIS, 'owner-a'))

    act(() => result.current.navigate('Home'))
    act(() => result.current.navigate('ArrowLeft'))
    expect(result.current.selectedDate).toBe('2026-01-05')

    act(() => result.current.navigate('End'))
    act(() => result.current.navigate('ArrowRight'))
    expect(result.current.selectedDate).toBe('2026-01-07')
  })
})

describe('useKeyboardDateSelection - clearing', () => {
  it('clear() resets the selection to null', () => {
    const { result } = renderHook(() => useKeyboardDateSelection(AXIS, 'owner-a'))

    act(() => result.current.navigate('Home'))
    expect(result.current.selectedDate).toBe('2026-01-05')

    act(() => result.current.clear())
    expect(result.current.selectedDate).toBeNull()
  })

  it('clear() works identically whether called to model a blur or a future Escape handler', () => {
    const { result } = renderHook(() => useKeyboardDateSelection(AXIS, 'owner-a'))

    act(() => result.current.navigate('End'))
    act(() => result.current.clear()) // stands in for a future Escape-key handler
    expect(result.current.selectedDate).toBeNull()

    act(() => result.current.navigate('Home'))
    act(() => result.current.clear()) // stands in for a blur handler
    expect(result.current.selectedDate).toBeNull()
  })

  it('navigating again after clear() behaves exactly like the original initial-navigation state', () => {
    const { result } = renderHook(() => useKeyboardDateSelection(AXIS, 'owner-a'))

    act(() => result.current.navigate('Home'))
    act(() => result.current.clear())
    act(() => result.current.navigate('ArrowLeft'))

    expect(result.current.selectedDate).toBe('2026-01-06')
  })
})

describe('useKeyboardDateSelection - dataset identity invalidation', () => {
  it('invalidates a selection when the owner reference changes, even with an identical axis', () => {
    const ownerA = { id: 'a' }
    const ownerB = { id: 'b' }
    const { result, rerender } = renderHook(
      ({ owner }: { owner: object }) => useKeyboardDateSelection(AXIS, owner),
      { initialProps: { owner: ownerA } },
    )

    act(() => result.current.navigate('Home'))
    expect(result.current.selectedDate).toBe('2026-01-05')

    rerender({ owner: ownerB })

    expect(result.current.selectedDate).toBeNull()
  })

  it('does not preserve a stale selection when the exact same date string exists in the new dataset', () => {
    const ownerA = { id: 'a' }
    const ownerB = { id: 'b' }
    const { result, rerender } = renderHook(
      ({ owner }: { owner: object }) => useKeyboardDateSelection(AXIS, owner),
      { initialProps: { owner: ownerA } },
    )

    act(() => result.current.navigate('Home')) // selects '2026-01-05' under ownerA
    rerender({ owner: ownerB }) // identical AXIS, identical date string, different owner

    expect(result.current.selectedDate).toBeNull()
  })

  it('a navigation made after dataset replacement uses the initial-selection rule, never the stale raw date', () => {
    const ownerA = { id: 'a' }
    const ownerB = { id: 'b' }
    const { result, rerender } = renderHook(
      ({ owner }: { owner: object }) => useKeyboardDateSelection(AXIS, owner),
      { initialProps: { owner: ownerA } },
    )

    act(() => result.current.navigate('Home')) // selects '2026-01-05' under ownerA
    rerender({ owner: ownerB })
    act(() => result.current.navigate('ArrowRight'))

    // If the stale raw date ('2026-01-05') were used as "current" despite
    // the owner mismatch, this would incorrectly land on '2026-01-06' (one
    // step from '2026-01-05') instead of the correct initial-navigation
    // result for a fresh owner.
    expect(result.current.selectedDate).toBe('2026-01-07')
  })
})

describe('useKeyboardDateSelection - unmount safety', () => {
  it('does not throw when unmounted with an active selection', () => {
    const { result, unmount } = renderHook(() => useKeyboardDateSelection(AXIS, 'owner-a'))

    act(() => result.current.navigate('Home'))

    expect(() => unmount()).not.toThrow()
  })
})
