import { describe, it, expect } from 'vitest'
import { normalizeDomain, canonicalInstanceUrl } from './instance-lock.js'

describe('normalizeDomain', () => {
  it('returns null for null', () => expect(normalizeDomain(null)).toBeNull())
  it('returns null for undefined', () => expect(normalizeDomain(undefined)).toBeNull())
  it('returns null for empty string', () => expect(normalizeDomain('')).toBeNull())
  it('returns null for whitespace-only string', () => expect(normalizeDomain('   ')).toBeNull())

  it('extracts hostname from https URL', () => {
    expect(normalizeDomain('https://mastodon.social')).toBe('mastodon.social')
  })

  it('extracts hostname from http URL', () => {
    expect(normalizeDomain('http://mastodon.social')).toBe('mastodon.social')
  })

  it('extracts hostname from URL with path', () => {
    expect(normalizeDomain('https://mastodon.social/admin')).toBe('mastodon.social')
  })

  it('prepends https:// when no scheme is present', () => {
    expect(normalizeDomain('mastodon.social')).toBe('mastodon.social')
  })

  it('lowercases the result', () => {
    expect(normalizeDomain('MASTODON.SOCIAL')).toBe('mastodon.social')
  })

  it('trims leading/trailing whitespace before normalizing', () => {
    expect(normalizeDomain('  mastodon.social  ')).toBe('mastodon.social')
  })

  it('does not prepend https to a domain starting with "http2" (not a real scheme)', () => {
    // "http2.example.com" starts with "http" but has no "://" so it must
    // get https:// prepended, not be parsed bare.
    expect(normalizeDomain('http2.example.com')).toBe('http2.example.com')
  })

  it('handles a URL with a trailing slash', () => {
    expect(normalizeDomain('https://mastodon.social/')).toBe('mastodon.social')
  })

  it('handles a subdomain URL', () => {
    expect(normalizeDomain('https://social.example.com')).toBe('social.example.com')
  })

  it('returns null for input that cannot be parsed as a URL', () => {
    // Spaces in hostname make new URL() throw
    expect(normalizeDomain('not a domain')).toBeNull()
  })
})

describe('canonicalInstanceUrl', () => {
  it.each([
    ['mastodon.social', 'https://mastodon.social'],
    ['https://Mastodon.Social/', 'https://mastodon.social'],
    ['https://mastodon.social:443', 'https://mastodon.social'],
    ['mastodon.social.', 'https://mastodon.social'],
    ['https://mastodon.social:8443', 'https://mastodon.social:8443'],
    ['http://localhost:3001', 'http://localhost:3001'],
  ])('%s -> %s', (raw, expected) => {
    expect(canonicalInstanceUrl(raw)).toBe(expected)
  })

  it.each(['https://user@mastodon.social', 'https://mastodon.social/foo', 'https://mastodon.social//',
    'https://mastodon.social/?x=1', 'https://mastodon.social/#x', 'https://', '.'])('rejects %s', (raw) => {
    expect(canonicalInstanceUrl(raw)).toBeNull()
  })
})
