import { describe, it, expect } from 'vitest'
import {
  DEFAULT_USERNAME_SIGNALS,
  DEFAULT_EMAIL_SIGNALS,
  DEFAULT_ACCOUNT_SIGNALS,
  DEFAULT_ACTIVITY_SIGNALS,
  DEFAULT_POST_SIGNALS,
  DEFAULT_IP_SIGNALS,
  DEFAULT_IPQS_EMAIL_SIGNALS,
  DEFAULT_IPQS_IP_SIGNALS,
  DEFAULT_MISC_SIGNALS,
  readSignalGroup,
  changedChecks,
  sanitizeIpqsEmailSignals,
  sanitizeIpqsIpSignals,
  sanitizeMiscSignals,
} from './scanner-signal-configs.js'

const ALL_DEFAULTS = [
  ['username', DEFAULT_USERNAME_SIGNALS],
  ['email', DEFAULT_EMAIL_SIGNALS],
  ['account', DEFAULT_ACCOUNT_SIGNALS],
  ['activity', DEFAULT_ACTIVITY_SIGNALS],
  ['post', DEFAULT_POST_SIGNALS],
  ['ip', DEFAULT_IP_SIGNALS],
] as const

describe('DEFAULT signal configs', () => {
  it.each(ALL_DEFAULTS)('%s: every signal has a boolean enabled flag', (_, config) => {
    for (const [key, signal] of Object.entries(config)) {
      expect(typeof signal.enabled, key).toBe('boolean')
    }
  })

  it.each(ALL_DEFAULTS)('%s: every signal score is an integer between 1 and 100', (_, config) => {
    for (const [key, signal] of Object.entries(config)) {
      expect(Number.isInteger(signal.score), `${key} score must be integer`).toBe(true)
      expect(signal.score, `${key} score must be >= 1`).toBeGreaterThanOrEqual(1)
      expect(signal.score, `${key} score must be <= 100`).toBeLessThanOrEqual(100)
    }
  })

  it.each(ALL_DEFAULTS)('%s: no signal entry is undefined or null', (_, config) => {
    for (const [key, signal] of Object.entries(config)) {
      expect(signal, key).not.toBeNull()
      expect(signal, key).not.toBeUndefined()
    }
  })
})

describe('changedChecks', () => {
  const bands = [{ count: 4, withinHours: 1, score: 25 }, { count: 10, score: 10 }]

  it('ignores a check whose bands are only reordered', () => {
    const prev = { multipleIps: { enabled: true, bands } }
    expect(changedChecks(prev, { multipleIps: { enabled: true, bands: [...bands].reverse() } })).toBeNull()
  })

  it('returns only the checks that really changed', () => {
    const prev = { a: { enabled: true, score: 1 }, b: { enabled: true, bands } }
    expect(changedChecks(prev, { a: { enabled: false, score: 1 }, b: { enabled: true, bands } }))
      .toEqual({ a: { enabled: false, score: 1 } })
  })
})

// The nested groups' sanitizers keep only the keys they list. A default check
// they drop would read as off for every instance, new ones included.
describe('nested sanitizers keep every default check', () => {
  it.each([
    ['ipqs_email_signals', sanitizeIpqsEmailSignals, DEFAULT_IPQS_EMAIL_SIGNALS],
    ['ipqs_ip_signals', sanitizeIpqsIpSignals, DEFAULT_IPQS_IP_SIGNALS],
    ['misc_signals', sanitizeMiscSignals, DEFAULT_MISC_SIGNALS],
  ] as const)('%s: add a new check to its sanitizer too', (_, sanitize, defaults) => {
    expect(sanitize(defaults)).toEqual(defaults)
  })
})

describe('readSignalGroup', () => {
  it('reads a check in neither the baseline nor the stored group as off, keeping its other default fields', () => {
    const result = readSignalGroup(DEFAULT_IPQS_EMAIL_SIGNALS, {}, {})
    expect(result.fraudScore).toEqual({ ...DEFAULT_IPQS_EMAIL_SIGNALS.fraudScore, enabled: false })
    expect(Object.values(result).every((c) => c.enabled === false)).toBe(true)
  })

  it('falls back to the baseline, and stored values win over it', () => {
    const baseline = { hex: { enabled: true, score: 30 }, length: { enabled: true, score: 12 } }
    const result = readSignalGroup(DEFAULT_USERNAME_SIGNALS, baseline, { hex: { enabled: false, score: 30 } })
    expect(result.hex).toEqual({ enabled: false, score: 30 })
    expect(result.length).toEqual({ enabled: true, score: 12 })
    expect(result.trailingDigits).toEqual({ ...DEFAULT_USERNAME_SIGNALS.trailingDigits, enabled: false })
  })

  it('drops a check that is no longer in the defaults', () => {
    const removed = { retiredCheck: { enabled: true, score: 5 } } as never
    const result = readSignalGroup(DEFAULT_USERNAME_SIGNALS, removed, removed)
    expect(Object.keys(result)).toEqual(Object.keys(DEFAULT_USERNAME_SIGNALS))
  })

  it('fills a stored check\'s missing sub-fields', () => {
    const result = readSignalGroup(DEFAULT_EMAIL_SIGNALS, null, { stopForumSpam: { enabled: true, score: 80 } as never })
    expect(result.stopForumSpam).toEqual({ enabled: true, score: 80, useBlacklist: false, hashEmail: true })
  })
})
