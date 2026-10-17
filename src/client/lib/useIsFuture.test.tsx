// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import { useIsFuture } from './useIsFuture.ts'

describe('useIsFuture', () => {
  beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-10-17T12:00:00Z') }) })
  // Unmount under the fake clock, then restore real timers.
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('flips to false once the time passes', () => {
    const until = Date.now() + 5_000
    const { result } = renderHook(() => useIsFuture(until))
    expect(result.current).toBe(true)
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(result.current).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reads a value that arrives already expired as false straight away', () => {
    const { result, rerender } = renderHook(({ until }) => useIsFuture(until), { initialProps: { until: null as number | null } })
    expect(result.current).toBe(false)
    rerender({ until: Date.now() - 1 })
    expect(result.current).toBe(false)
  })

  it('treats null and NaN as not ahead, with no timer', () => {
    expect(renderHook(() => useIsFuture(null)).result.current).toBe(false)
    expect(renderHook(() => useIsFuture(NaN)).result.current).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stays true past the ~24.8-day timer cap and flips at the real time', () => {
    const day = 86_400_000
    const until = Date.now() + 30 * day
    const { result } = renderHook(() => useIsFuture(until))
    act(() => { vi.advanceTimersByTime(25 * day) })
    expect(result.current).toBe(true)
    act(() => { vi.advanceTimersByTime(5 * day) })
    expect(result.current).toBe(false)
  })
})
