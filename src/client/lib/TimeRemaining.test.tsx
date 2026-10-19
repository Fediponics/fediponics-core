// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import { TimeRemaining } from './TimeRemaining.tsx'

describe('TimeRemaining', () => {
  beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-10-17T12:00:00Z') }) })
  // Unmount under the fake clock, then restore real timers.
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('counts down each second on its own', () => {
    render(<TimeRemaining until={new Date(Date.now() + 65_000)} />)
    expect(screen.getByText('in 1m 5s')).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(6_000) })
    expect(screen.getByText('in 59s')).toBeInTheDocument()
  })

  it('stops ticking once the time has passed', () => {
    render(<TimeRemaining until={new Date(Date.now() + 2_000)} />)
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(screen.getByText('shortly')).toBeInTheDocument()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows "shortly" with no timer for an invalid date', () => {
    render(<TimeRemaining until={new Date('not a date')} />)
    expect(screen.getByText('shortly')).toBeInTheDocument()
    expect(vi.getTimerCount()).toBe(0)
  })
})
