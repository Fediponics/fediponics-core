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
  isMatchTierArray,
  effectiveMatchTiers,
  matchTierScore,
  validMatchTiers,
  MATCH_TIER_DEFAULTS,
  MAX_MATCH_TIERS,
  MATCH_TIER_COUNT_MAX,
} from './scanner-signal-configs.js'

describe('match tiers', () => {
  it('accepts only 1–5 tiers of whole counts 1–50 and scores 1–100', () => {
    expect(isMatchTierArray([{ count: 1, score: 1 }, { count: MATCH_TIER_COUNT_MAX, score: 100 }])).toBe(true)
    for (const bad of [
      [], [{ count: 0, score: 10 }], [{ count: MATCH_TIER_COUNT_MAX + 1, score: 10 }], [{ count: 2.5, score: 10 }],
      [{ count: 2, score: 0 }], [{ count: 2, score: 101 }], [{ count: 2 }], [null], 'tiers', null,
      Array.from({ length: MAX_MATCH_TIERS + 1 }, (_, i) => ({ count: i + 1, score: 10 })),
    ]) expect(isMatchTierArray(bad), JSON.stringify(bad)).toBe(false)
  })

  it('derives each signal\'s default tiers from its score', () => {
    expect(effectiveMatchTiers({ score: 25 }, 'usernameTemplate')).toEqual([{ count: 2, score: 13 }, { count: 4, score: 25 }])
    expect(effectiveMatchTiers({ score: 30 }, 'sharedDisplayName')).toEqual([{ count: 1, score: 15 }, { count: 2, score: 30 }])
    expect(effectiveMatchTiers({ score: 1 }, 'similarUsername')).toEqual([
      { count: 2, score: 1 }, { count: 4, score: 1 }, { count: 8, score: 2 }, { count: 15, score: 3 },
    ])
    expect(effectiveMatchTiers({ score: 0 }, 'similarUsername')).toEqual([])
  })

  it('keeps raising similar-username scores for large clusters, capped at 100', () => {
    expect(effectiveMatchTiers({ score: 20 }, 'similarUsername')).toEqual([
      { count: 2, score: 10 }, { count: 4, score: 20 }, { count: 8, score: 35 }, { count: 15, score: 50 },
    ])
    expect(effectiveMatchTiers({ score: 60 }, 'similarUsername').map((t) => t.score)).toEqual([30, 60, 100, 100])
  })

  it('ignores invalid saved tiers', () => {
    const defaults = effectiveMatchTiers({ score: 20 }, 'similarUsername')
    expect(effectiveMatchTiers({ score: 20, matchTiers: [{ count: 0, score: 5 }] }, 'similarUsername')).toEqual(defaults)
    expect(effectiveMatchTiers({ score: 20, matchTiers: null }, 'similarUsername')).toEqual(defaults)
  })

  it('scores the highest tier reached, in any order, and 0 below every tier', () => {
    const tiers = [{ count: 5, score: 50 }, { count: 1, score: 5 }, { count: 3, score: 60 }]
    expect(matchTierScore(tiers, 0)).toBe(0)
    expect(matchTierScore(tiers, 1)).toBe(5)
    expect(matchTierScore(tiers, 4)).toBe(60)
    expect(matchTierScore(tiers, 9)).toBe(60)
  })

  it('keeps only count and score from saved tiers', () => {
    expect(validMatchTiers([{ count: 2, score: 20, blob: 'x' }], null)).toEqual({ matchTiers: [{ count: 2, score: 20 }] })
  })

  it('drops an invalid stored fallback instead of throwing', () => {
    expect(validMatchTiers(undefined, 'tiers' as never)).toEqual({})
    expect(validMatchTiers(undefined, { count: 2 } as never)).toEqual({})
  })

  it('lists only signal keys that exist in the defaults', () => {
    const allKeys = new Set([
      ...Object.keys(DEFAULT_USERNAME_SIGNALS), ...Object.keys(DEFAULT_EMAIL_SIGNALS),
      ...Object.keys(DEFAULT_ACCOUNT_SIGNALS), ...Object.keys(DEFAULT_ACTIVITY_SIGNALS), ...Object.keys(DEFAULT_IP_SIGNALS),
    ])
    for (const key of Object.keys(MATCH_TIER_DEFAULTS)) expect(allKeys.has(key), key).toBe(true)
  })
})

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
