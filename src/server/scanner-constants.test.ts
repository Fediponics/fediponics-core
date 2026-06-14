import { describe, it, expect } from 'vitest'
import { isDisposableDomain } from './scanner-constants.js'

describe('isDisposableDomain', () => {
  it('returns true for a known disposable domain', () => {
    expect(isDisposableDomain('guerrillamail.com')).toBe(true)
  })

  it('returns true for a subdomain of a listed domain', () => {
    expect(isDisposableDomain('foo.guerrillamail.com')).toBe(true)
  })

  it('returns true for a deep subdomain of a listed multi-part entry', () => {
    // 0-mailer.dynv6.net is listed directly; a subdomain of it should also match
    expect(isDisposableDomain('user.0-mailer.dynv6.net')).toBe(true)
  })

  it('is case-insensitive', () => {
    expect(isDisposableDomain('GuerrillaMAIL.COM')).toBe(true)
  })

  it('returns false for a legitimate email domain', () => {
    expect(isDisposableDomain('gmail.com')).toBe(false)
  })

  it('returns false for a domain that contains a disposable name only as a substring', () => {
    expect(isDisposableDomain('notguerrillamail.com')).toBe(false)
  })

  it('returns false for a single-label input (no dot)', () => {
    // Loop condition is i < labels.length - 1, so a single label never iterates
    expect(isDisposableDomain('guerrillamail')).toBe(false)
  })

  it('returns false for an empty string', () => {
    expect(isDisposableDomain('')).toBe(false)
  })
})
