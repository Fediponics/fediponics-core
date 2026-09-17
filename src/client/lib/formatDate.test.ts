import { describe, it, expect } from 'vitest'
import { formatDate, formatDateTime } from './formatDate.ts'

describe('formatDate', () => {
  it('formats a date with the default month/day/year style', () => {
    const d = new Date('2026-01-15T00:00:00')
    expect(formatDate(d)).toBe('Jan 15, 2026')
  })

  it('accepts custom Intl options', () => {
    const d = new Date('2026-01-15T00:00:00')
    expect(formatDate(d, { month: 'long', year: 'numeric' })).toBe('January 2026')
  })
})

describe('formatDateTime', () => {
  it('formats a date and time with the default style', () => {
    const d = new Date('2026-01-15T09:05:00')
    expect(formatDateTime(d)).toBe('Jan 15, 2026, 9:05 AM')
  })

  it('accepts custom Intl options', () => {
    const d = new Date('2026-01-15T09:05:00')
    expect(formatDateTime(d, { dateStyle: 'medium', timeStyle: 'short' })).toBe('Jan 15, 2026, 9:05 AM')
  })
})
