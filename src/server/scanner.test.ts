import { describe, expect, it } from 'vitest'
import { parseLinkNext, getScannerState } from './scanner.js'

describe('parseLinkNext', () => {
  it('returns null for null input', () => {
    expect(parseLinkNext(null)).toBeNull()
  })

  it('returns null when no rel=next link present', () => {
    expect(parseLinkNext('<https://example.com/prev>; rel="prev"')).toBeNull()
  })

  it('extracts the next URL from a standard Link header', () => {
    const link = '<https://mastodon.social/api/v1/admin/accounts?since_id=123>; rel="next", <https://mastodon.social/api/v1/admin/accounts?max_id=456>; rel="prev"'
    expect(parseLinkNext(link)).toBe('https://mastodon.social/api/v1/admin/accounts?since_id=123')
  })

  it('works when next is the only link', () => {
    expect(parseLinkNext('<https://example.com/api?page=2>; rel="next"')).toBe('https://example.com/api?page=2')
  })

  it('handles extra whitespace around the rel attribute', () => {
    expect(parseLinkNext('<https://example.com/page2>;  rel="next"')).toBe('https://example.com/page2')
  })
})

describe('getScannerState', () => {
  it('returns default state for an unknown instance id', () => {
    const state = getScannerState(999999)
    expect(state.isScanning).toBe(false)
    expect(state.lastRunAt).toBeNull()
    expect(state.lastRunAccountsChecked).toBe(0)
    expect(state.lastRunError).toBeNull()
    expect(state.rateLimitedUntil).toBeNull()
  })
})
