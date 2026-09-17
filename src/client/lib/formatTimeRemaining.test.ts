import { describe, it, expect } from 'vitest'
import { formatTimeRemaining } from './formatTimeRemaining.ts'

describe('formatTimeRemaining', () => {
  it('returns "shortly" when the time has already passed', () => {
    const now = Date.now()
    expect(formatTimeRemaining(new Date(now - 5000), now)).toBe('shortly')
  })

  it('returns "shortly" when exactly at the boundary', () => {
    const now = Date.now()
    expect(formatTimeRemaining(new Date(now), now)).toBe('shortly')
  })

  it('formats sub-minute durations in seconds', () => {
    const now = Date.now()
    expect(formatTimeRemaining(new Date(now + 45_000), now)).toBe('in 45s')
  })

  it('formats durations of a minute or more as minutes and seconds', () => {
    const now = Date.now()
    expect(formatTimeRemaining(new Date(now + 90_000), now)).toBe('in 1m 30s')
  })

  it('formats an exact minute with 0 seconds', () => {
    const now = Date.now()
    expect(formatTimeRemaining(new Date(now + 120_000), now)).toBe('in 2m 0s')
  })

  it('floors sub-second remainders', () => {
    const now = Date.now()
    expect(formatTimeRemaining(new Date(now + 59_900), now)).toBe('in 59s')
  })
})
