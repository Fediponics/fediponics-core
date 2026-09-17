import { describe, it, expect } from 'vitest'
import { isWithinQuietHours } from './onboarding-quiet-hours.js'

// Fixed instant: 2024-01-01T05:30:00Z → 05:xx UTC, 00:xx America/New_York (UTC-5).
const at0530Z = new Date('2024-01-01T05:30:00Z')

describe('isWithinQuietHours', () => {
  it('returns false when either bound is null (disabled)', () => {
    expect(isWithinQuietHours(null, 7, 'UTC', at0530Z)).toBe(false)
    expect(isWithinQuietHours(22, null, 'UTC', at0530Z)).toBe(false)
    expect(isWithinQuietHours(null, null, 'UTC', at0530Z)).toBe(false)
  })

  it('returns false for a degenerate start === end window', () => {
    expect(isWithinQuietHours(5, 5, 'UTC', at0530Z)).toBe(false)
  })

  it('handles a same-day window [start, end)', () => {
    expect(isWithinQuietHours(1, 6, 'UTC', at0530Z)).toBe(true)   // 05 in [1,6)
    expect(isWithinQuietHours(6, 9, 'UTC', at0530Z)).toBe(false)  // 05 not in [6,9)
  })

  it('is inclusive of start and exclusive of end', () => {
    expect(isWithinQuietHours(5, 8, 'UTC', at0530Z)).toBe(true)   // 05 == start
    expect(isWithinQuietHours(3, 5, 'UTC', at0530Z)).toBe(false)  // 05 == end, excluded
  })

  it('wraps past midnight when start > end', () => {
    expect(isWithinQuietHours(22, 7, 'UTC', at0530Z)).toBe(true)   // 05 in 22..7
    expect(isWithinQuietHours(22, 4, 'UTC', at0530Z)).toBe(false)  // 05 not in 22..4
  })

  it('respects the time zone (00:xx in New York vs 05:xx UTC)', () => {
    // 05:30 UTC is 00:30 in New York, inside 22..7 for both, but a window that
    // only catches the NY hour proves the tz is applied.
    expect(isWithinQuietHours(0, 1, 'America/New_York', at0530Z)).toBe(true)   // 00 in [0,1)
    expect(isWithinQuietHours(0, 1, 'UTC', at0530Z)).toBe(false)               // 05 not in [0,1)
  })

  it('falls back to UTC on an invalid time zone', () => {
    expect(isWithinQuietHours(5, 6, 'Not/AZone', at0530Z)).toBe(true) // treated as 05 UTC
  })
})
