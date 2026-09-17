import { describe, it, expect } from 'vitest'
import {
  DEFAULT_USERNAME_SIGNALS,
  DEFAULT_EMAIL_SIGNALS,
  DEFAULT_ACCOUNT_SIGNALS,
  DEFAULT_ACTIVITY_SIGNALS,
  DEFAULT_POST_SIGNALS,
  DEFAULT_IP_SIGNALS,
  DEFAULT_IPQS_EMAIL_SIGNALS,
  sparseSignalGroup,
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

describe('sparseSignalGroup', () => {
  // Regression: an earlier version compared with plain JSON.stringify,
  // sensitive to order not just value — a reordered bands array would be
  // wrongly treated as a customization and pinned instead of defaulting.
  it('treats a bands array as unchanged from the default even when its entries are reordered', () => {
    const reorderedDefault = {
      ...DEFAULT_IPQS_EMAIL_SIGNALS,
      fraudScore: {
        ...DEFAULT_IPQS_EMAIL_SIGNALS.fraudScore,
        bands: [...DEFAULT_IPQS_EMAIL_SIGNALS.fraudScore.bands].reverse(),
      },
    }
    const result = sparseSignalGroup(DEFAULT_IPQS_EMAIL_SIGNALS, reorderedDefault)
    expect(result).toBeNull()
  })

  it('still detects a genuinely different bands array as a customization', () => {
    const changed = {
      ...DEFAULT_IPQS_EMAIL_SIGNALS,
      fraudScore: { enabled: true, bands: [{ threshold: 50, score: 5 }] },
    }
    const result = sparseSignalGroup(DEFAULT_IPQS_EMAIL_SIGNALS, changed)
    expect(result).toEqual({ fraudScore: { enabled: true, bands: [{ threshold: 50, score: 5 }] } })
  })

  it('returns null when every key matches the default', () => {
    const result = sparseSignalGroup(DEFAULT_IPQS_EMAIL_SIGNALS, { ...DEFAULT_IPQS_EMAIL_SIGNALS })
    expect(result).toBeNull()
  })
})
