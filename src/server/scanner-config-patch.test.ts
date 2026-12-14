import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import type { AnyPatch, ConfigPatch } from './scanner-config-patch.js'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// Pure-function tests for scanner-config-patch.ts. buildPreviewConfig and
// validateAndNormalizeThresholds need a real ScannerConfig, so we seed a
// fresh in-memory DB and pull one via getOrCreateScannerConfig — same
// reset-modules pattern as scanner-routes.test.ts.
async function loadModules() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const db = await import('./db/index.js')
  const patch = await import('./scanner-config-patch.js')
  return { db, patch }
}

describe('stored', () => {
  it('returns null when value equals the default', async () => {
    const { patch } = await loadModules()
    expect(patch.stored(70, 70)).toBeNull()
    expect(patch.stored(true, true)).toBeNull()
  })

  it('returns the value when it differs from the default', async () => {
    const { patch } = await loadModules()
    expect(patch.stored(80, 70)).toBe(80)
    expect(patch.stored(false, true)).toBe(false)
  })
})

describe('validatePendingThresholds', () => {
  async function prev(overrides: Record<string, unknown> = {}) {
    const { patch } = await loadModules()
    const config = { approve_enabled: false, approve_threshold: 10, reject_enabled: false, reject_threshold: 90, ...overrides }
    return { patch, config: config as unknown as Parameters<typeof patch.validatePendingThresholds>[1] }
  }

  it('accepts approve below reject with both on', async () => {
    const { patch, config } = await prev()
    expect(patch.validatePendingThresholds({ approve_enabled: true, reject_enabled: true, approve_threshold: 10, reject_threshold: 90 }, config)).toBeNull()
  })

  it('refuses approve at or above reject with both on, counting saved values', async () => {
    const { patch, config } = await prev({ reject_enabled: true, reject_threshold: 40 })
    expect(patch.validatePendingThresholds({ approve_enabled: true, approve_threshold: 40 }, config)).toMatch(/below/)
  })

  it('checks the saved reject score when the sent one is out of range and dropped', async () => {
    const { patch, config } = await prev({ reject_enabled: true, reject_threshold: 40 })
    expect(patch.validatePendingThresholds({ approve_enabled: true, approve_threshold: 60, reject_threshold: 101 }, config)).toMatch(/below/)
  })

  it('ignores the order while either is off', async () => {
    const { patch, config } = await prev({ reject_threshold: 5 })
    expect(patch.validatePendingThresholds({ approve_enabled: true, approve_threshold: 50 }, config)).toBeNull()
  })
})

describe('applyBool / applyIntInRange', () => {
  it('applyBool only writes when value is a boolean', async () => {
    const { patch } = await loadModules()
    const p: AnyPatch = {}
    patch.applyBool(p, true, 'enabled', false)
    patch.applyBool(p, 'not-a-bool', 'ignored', false)
    expect(p).toEqual({ enabled: true })
  })

  it('applyIntInRange rejects out-of-range and non-number values', async () => {
    const { patch } = await loadModules()
    const p: AnyPatch = {}
    patch.applyIntInRange(p, 150, 'score', 1, 100, 30)
    patch.applyIntInRange(p, 'nope', 'score2', 1, 100, 30)
    patch.applyIntInRange(p, 50, 'score3', 1, 100, 30)
    expect(p).toEqual({ score3: 50 })
  })
})

describe('isValidTimezone', () => {
  it('accepts a real IANA timezone', async () => {
    const { patch } = await loadModules()
    expect(patch.isValidTimezone('America/New_York')).toBe(true)
  })

  it('rejects garbage', async () => {
    const { patch } = await loadModules()
    expect(patch.isValidTimezone('Not/A/Zone')).toBe(false)
  })
})

describe('applyStringArray', () => {
  it('leaves the patch untouched when the key is absent from the body', async () => {
    const { patch } = await loadModules()
    const p: ConfigPatch = {}
    patch.applyStringArray(p, {}, 'suspicious_tlds_custom')
    expect(p).toEqual({})
  })

  it('normalizes an empty array to null (falls back to the built-in default)', async () => {
    const { patch } = await loadModules()
    const p: ConfigPatch = {}
    patch.applyStringArray(p, { suspicious_tlds_custom: [] }, 'suspicious_tlds_custom')
    expect((p as Record<string, unknown>).suspicious_tlds_custom).toBeNull()
  })

  it('stores a non-empty array of strings', async () => {
    const { patch } = await loadModules()
    const p: ConfigPatch = {}
    patch.applyStringArray(p, { suspicious_tlds_custom: ['xyz', 'top'] }, 'suspicious_tlds_custom')
    expect((p as Record<string, unknown>).suspicious_tlds_custom).toEqual(['xyz', 'top'])
  })

  it('ignores an array with non-string entries', async () => {
    const { patch } = await loadModules()
    const p: ConfigPatch = {}
    patch.applyStringArray(p, { suspicious_tlds_custom: ['xyz', 5] }, 'suspicious_tlds_custom')
    expect(p).toEqual({})
  })
})

describe('isValidCommercialKeywordLists / isValidCustomKeywordGroups', () => {
  it('accepts null', async () => {
    const { patch } = await loadModules()
    expect(patch.isValidCommercialKeywordLists(null)).toBe(true)
    expect(patch.isValidCustomKeywordGroups(null)).toBe(true)
  })

  it('rejects a keyword group with an out-of-range score', async () => {
    const { patch } = await loadModules()
    const group = { id: 'a', label: 'A', enabled: true, score: 0, words: ['x'], targets: {} }
    expect(patch.isValidCustomKeywordGroups([group])).toBe(false)
    expect(patch.isValidCustomKeywordGroups([{ ...group, score: 101 }])).toBe(false)
    expect(patch.isValidCustomKeywordGroups([{ ...group, score: -1001 }])).toBe(false)
  })

  it('accepts a subtracting keyword group down to -1000', async () => {
    const { patch } = await loadModules()
    const group = { id: 'a', label: 'A', enabled: true, score: -1000, words: ['x'], targets: {} }
    expect(patch.isValidCustomKeywordGroups([group])).toBe(true)
    expect(patch.isValidCustomKeywordGroups([{ ...group, score: -1 }])).toBe(true)
  })

  it('accepts a valid commercial keyword list entry', async () => {
    const { patch } = await loadModules()
    const list = { code: 'en', label: 'English', enabled: true, score: 10, custom: null }
    expect(patch.isValidCommercialKeywordLists([list])).toBe(true)
  })

  it('accepts a regex-mode group whose patterns all compile', async () => {
    const { patch } = await loadModules()
    const group = { id: 'a', label: 'A', enabled: true, score: 10, words: ['casino', 'buy\\s+now'], targets: {}, useRegex: true }
    expect(patch.isValidCustomKeywordGroups([group])).toBe(true)
  })

  it('rejects a regex-mode group with an invalid pattern', async () => {
    const { patch } = await loadModules()
    const group = { id: 'a', label: 'A', enabled: true, score: 10, words: ['casino', '[unterminated'], targets: {}, useRegex: true }
    expect(patch.isValidCustomKeywordGroups([group])).toBe(false)
  })

  it('rejects a regex-mode group using a construct RE2 cannot run safely (backreference)', async () => {
    const { patch } = await loadModules()
    const group = { id: 'a', label: 'A', enabled: true, score: 10, words: ['(a)\\1'], targets: {}, useRegex: true }
    expect(patch.isValidCustomKeywordGroups([group])).toBe(false)
  })

  it('rejects a regex-mode group over the line-count cap', async () => {
    const { patch } = await loadModules()
    const words = Array.from({ length: 31 }, (_, i) => `word${i}`)
    const group = { id: 'a', label: 'A', enabled: true, score: 10, words, targets: {}, useRegex: true }
    expect(patch.isValidCustomKeywordGroups([group])).toBe(false)
  })

  it('rejects a regex-mode group whose combined pattern is too complex, even though every line compiles alone', async () => {
    const { patch } = await loadModules()
    const words = Array.from({ length: 30 }, (_, i) => `[a-z0-9]{1,100}${i}`)
    const group = { id: 'a', label: 'A', enabled: true, score: 10, words, targets: {}, useRegex: true }
    expect(patch.isValidCustomKeywordGroups([group])).toBe(false)
  })

  it('does not require patterns to compile when useRegex is off, even if they look like broken regex', async () => {
    const { patch } = await loadModules()
    const group = { id: 'a', label: 'A', enabled: true, score: 10, words: ['[unterminated'], targets: {} }
    expect(patch.isValidCustomKeywordGroups([group])).toBe(true)
  })
})

describe('restrictToBuiltInCommercialKeywordLists', () => {
  it('passes null through unchanged', async () => {
    const { patch } = await loadModules()
    expect(patch.restrictToBuiltInCommercialKeywordLists(null)).toBeNull()
  })

  it('keeps a built-in list unchanged when it already uses default words', async () => {
    const { patch } = await loadModules()
    const list = { code: 'en', label: 'English', enabled: true, score: 12, custom: null }
    expect(patch.restrictToBuiltInCommercialKeywordLists([list])).toEqual([list])
  })

  it('forces a built-in list\'s custom word override back to null, keeping enabled/score', async () => {
    const { patch } = await loadModules()
    const list = { code: 'en', label: 'English', enabled: false, score: 30, custom: ['buy now'] }
    expect(patch.restrictToBuiltInCommercialKeywordLists([list])).toEqual([
      { code: 'en', label: 'English', enabled: false, score: 30, custom: null },
    ])
  })

  it('drops a list whose code is not a recognized built-in language', async () => {
    const { patch } = await loadModules()
    const list = { code: 'my-lang', label: 'Made Up', enabled: true, score: 12, custom: ['foo'] }
    expect(patch.restrictToBuiltInCommercialKeywordLists([list])).toEqual([])
  })
})

describe('applyBuiltInCommercialKeywordListChanges', () => {
  it('falls back to restrictToBuiltInCommercialKeywordLists when nothing is stored yet', async () => {
    const { patch } = await loadModules()
    const submitted = [
      { code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] },
      { code: 'my-lang', label: 'Made Up', enabled: true, score: 12, custom: ['foo'] },
    ]
    expect(patch.applyBuiltInCommercialKeywordListChanges(null, submitted)).toEqual([
      { code: 'en', label: 'English', enabled: true, score: 12, custom: null },
    ])
  })

  it('returns the stored value unchanged when nothing is submitted', async () => {
    const { patch } = await loadModules()
    const stored = [{ code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] }]
    expect(patch.applyBuiltInCommercialKeywordListChanges(stored, null)).toBe(stored)
  })

  it('updates a built-in list\'s enabled/score from the submission, without touching its stored custom override', async () => {
    const { patch } = await loadModules()
    const stored = [{ code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] }]
    const submitted = [{ code: 'en', label: 'English', enabled: false, score: 40, custom: null }]
    expect(patch.applyBuiltInCommercialKeywordListChanges(stored, submitted)).toEqual([
      { code: 'en', label: 'English', enabled: false, score: 40, custom: ['buy now'] },
    ])
  })

  it('leaves a caller-added (non-built-in) stored list completely untouched, even if present in the submission', async () => {
    const { patch } = await loadModules()
    const stored = [
      { code: 'en', label: 'English', enabled: true, score: 12, custom: null },
      { code: 'es', label: 'Spanish', enabled: true, score: 12, custom: ['comprar'] },
    ]
    // Client resubmits the restricted GET view (never had the Spanish list).
    const submitted = [{ code: 'en', label: 'English', enabled: true, score: 12, custom: null }]
    expect(patch.applyBuiltInCommercialKeywordListChanges(stored, submitted)).toEqual(stored)
  })

  it('leaves a built-in list untouched when the submission omits its code entirely', async () => {
    const { patch } = await loadModules()
    const stored = [{ code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] }]
    expect(patch.applyBuiltInCommercialKeywordListChanges(stored, [])).toEqual(stored)
  })
})

describe('validateAndNormalizeThresholds', () => {
  let env: Awaited<ReturnType<typeof loadModules>>
  beforeEach(async () => { env = await loadModules() })
  afterEach(() => { vi.resetModules() })

  it('rejects enabled thresholds that are out of order', () => {
    const base = env.db.getOrCreateScannerConfig(
      ((() => { const __iid = globalThis.crypto.randomUUID(); env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(__iid, 'https://a.social', 'c', 's'); return __iid })())
    )
    const result = env.patch.validateAndNormalizeThresholds(
      { silence_threshold: 90, silence_enabled: true, freeze_threshold: 50, freeze_enabled: true },
      base,
    )
    expect(result).toEqual({ error: 'enabled thresholds must be in strict order: silence < freeze < suspend' })
  })

  it('accepts a valid strictly-ordered triple', () => {
    const base = env.db.getOrCreateScannerConfig(
      ((() => { const __iid = globalThis.crypto.randomUUID(); env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(__iid, 'https://b.social', 'c', 's'); return __iid })())
    )
    const result = env.patch.validateAndNormalizeThresholds(
      { silence_threshold: 60, freeze_threshold: 80, suspend_threshold: 95 },
      base,
    )
    expect('normalized' in result).toBe(true)
    if ('normalized' in result) {
      expect(result.normalized).toEqual({ silence: 60, freeze: 80, suspend: 95 })
    }
  })
})

describe('buildPreviewConfig', () => {
  let env: Awaited<ReturnType<typeof loadModules>>
  let instanceId: string
  let base: ReturnType<typeof env.db.getOrCreateScannerConfig>

  beforeEach(async () => {
    env = await loadModules()
    instanceId = (() => { const __iid = globalThis.crypto.randomUUID(); env.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(__iid, 'https://preview.social', 'c', 's'); return __iid })()
    base = env.db.getOrCreateScannerConfig(instanceId)
  })
  afterEach(() => { vi.resetModules() })

  it('does not mutate the base config or touch the database', () => {
    const before = env.db.getOrCreateScannerConfig(instanceId)
    const result = env.patch.buildPreviewConfig({ misc_signals: { ...base.misc_signals, suspiciousTlds: { enabled: true, score: 99 } } }, base)
    expect('error' in result).toBe(false)
    // base itself is untouched...
    expect(base.misc_signals.suspiciousTlds.score).not.toBe(99)
    // ...and nothing was persisted.
    expect(env.db.getOrCreateScannerConfig(instanceId).misc_signals.suspiciousTlds.score).toEqual(before.misc_signals.suspiciousTlds.score)
  })

  it('previews unsaved reject and approve thresholds, ignoring out-of-range ones', () => {
    const result = env.patch.buildPreviewConfig(
      { reject_enabled: true, reject_threshold: 85, approve_enabled: true, approve_threshold: 15 }, base,
    )
    if ('error' in result) throw new Error(result.error)
    expect(result).toMatchObject({ reject_enabled: true, reject_threshold: 85, approve_enabled: true, approve_threshold: 15 })

    const kept = env.patch.buildPreviewConfig({ reject_threshold: 0, approve_threshold: 100 }, base)
    if ('error' in kept) throw new Error(kept.error)
    expect(kept).toMatchObject({ reject_threshold: base.reject_threshold, approve_threshold: base.approve_threshold })
  })

  it('refuses to preview an approve threshold at or above the reject threshold', () => {
    const body = { reject_enabled: true, approve_enabled: true, reject_threshold: 40, approve_threshold: 40 }
    expect(env.patch.buildPreviewConfig(body, base)).toEqual({ error: 'approve_threshold must be below reject_threshold' })
    // With either rule off, the two never meet.
    expect('error' in env.patch.buildPreviewConfig({ ...body, approve_enabled: false }, base)).toBe(false)
  })

  it('merges a partial flat group over the saved one, like a save does', () => {
    const saved = { ...base, username_signals: { ...base.username_signals, hex: { enabled: false, score: 30 } } }
    const result = env.patch.buildPreviewConfig({ username_signals: { length: { enabled: false, score: 12 } } }, saved)
    if ('error' in result) throw new Error(result.error)
    expect(result.username_signals).toEqual({
      ...base.username_signals,
      hex: { enabled: false, score: 30 },
      length: { enabled: false, score: 12 },
    })
  })

  it('never sends more to a third-party lookup than the saved settings allow', () => {
    // Saved: Stop Forum Spam on with hashing; Gravatar and Tor off.
    const saved = {
      ...base,
      email_signals: { ...base.email_signals, stopForumSpam: { ...base.email_signals.stopForumSpam, enabled: true, hashEmail: true } },
    }
    const body = {
      // hashEmail left out, as a stale tab or an API caller might.
      email_signals: {
        ...saved.email_signals,
        stopForumSpam: { enabled: true, score: 100, useBlacklist: false },
        gravatar: { enabled: true, score: 10 },
      },
      ip_signals: { ...saved.ip_signals, torExit: { enabled: true, score: 35 } },
    }
    const result = env.patch.buildPreviewConfig(body, saved)
    if ('error' in result) throw new Error(result.error)
    expect(result.email_signals.stopForumSpam).toMatchObject({ enabled: true, hashEmail: true })
    expect(result.email_signals.gravatar.enabled).toBe(false)
    expect(result.ip_signals.torExit.enabled).toBe(false)

    const unhashed = { ...saved.email_signals.stopForumSpam, hashEmail: false }
    const plain = env.patch.buildPreviewConfig({ email_signals: { ...saved.email_signals, stopForumSpam: unhashed } }, saved)
    if ('error' in plain) throw new Error(plain.error)
    expect(plain.email_signals.stopForumSpam.hashEmail).toBe(true)
  })

  it('lets a preview turn a third-party lookup off or keep a saved one on', () => {
    const saved = {
      ...base,
      email_signals: {
        ...base.email_signals,
        stopForumSpam: { ...base.email_signals.stopForumSpam, enabled: true },
        gravatar: { ...base.email_signals.gravatar, enabled: true },
      },
    }
    const sfsOff = { ...saved.email_signals.stopForumSpam, enabled: false }
    const off = env.patch.buildPreviewConfig({ email_signals: { ...saved.email_signals, stopForumSpam: sfsOff } }, saved)
    if ('error' in off) throw new Error(off.error)
    expect(off.email_signals.stopForumSpam.enabled).toBe(false)
    expect(off.email_signals.gravatar.enabled).toBe(true)

    // Stop Forum Spam is off in the saved settings: a preview cannot switch it on.
    const sfsOn = { ...base.email_signals.stopForumSpam, enabled: true }
    const on = env.patch.buildPreviewConfig({ email_signals: { ...base.email_signals, stopForumSpam: sfsOn } }, base)
    if ('error' in on) throw new Error(on.error)
    expect(on.email_signals.stopForumSpam.enabled).toBe(false)
  })

  it('applies an enabled/score pair even when the score equals the code default', () => {
    // Regression guard for the difference from POST /config: buildPreviewConfig
    // assigns values directly (no stored()-style null-for-default collapsing),
    // so an unsaved edit that happens to equal the default must still be honoured.
    const result = env.patch.buildPreviewConfig({ misc_signals: { ...base.misc_signals, suspiciousTlds: { enabled: true, score: 30 } } }, base)
    expect('error' in result).toBe(false)
    if (!('error' in result)) {
      expect(result.misc_signals.suspiciousTlds.enabled).toBe(true)
      expect(result.misc_signals.suspiciousTlds.score).toBe(30)
    }
  })

  it('rejects an out-of-order threshold triple', () => {
    const result = env.patch.buildPreviewConfig({ silence_threshold: 95, silence_enabled: true, freeze_threshold: 50, freeze_enabled: true }, base)
    expect(result).toEqual({ error: 'enabled thresholds must be in strict order: silence < freeze < suspend' })
  })

  it('applies a valid timezone and ignores an invalid one', () => {
    const valid = env.patch.buildPreviewConfig({ timezone: 'Europe/Berlin' }, base)
    expect('error' in valid).toBe(false)
    if (!('error' in valid)) expect(valid.timezone).toBe('Europe/Berlin')

    const invalid = env.patch.buildPreviewConfig({ timezone: 'Not/Real' }, base)
    expect('error' in invalid).toBe(false)
    if (!('error' in invalid)) expect(invalid.timezone).toBe(base.timezone)
  })

  it('applies custom list overrides and normalizes an empty array to null', () => {
    const withList = env.patch.buildPreviewConfig({ suspicious_tlds_custom: ['xyz'] }, base)
    if (!('error' in withList)) expect(withList.suspicious_tlds_custom).toEqual(['xyz'])

    const emptied = env.patch.buildPreviewConfig({ suspicious_tlds_custom: [] }, base)
    if (!('error' in emptied)) expect(emptied.suspicious_tlds_custom).toBeNull()
  })

  it('applies misc_signals.unconfirmedEmail.bands', () => {
    const bands = [{ hours: 6, score: 5 }, { hours: 168, score: 30 }]
    const withBands = env.patch.buildPreviewConfig({ misc_signals: { ...base.misc_signals, unconfirmedEmail: { enabled: false, bands } } }, base)
    if (!('error' in withBands)) expect(withBands.misc_signals.unconfirmedEmail.bands).toEqual(bands)
  })

  it('dedupes ipqs_ip_signals.country.entries by country code', () => {
    const entries = [{ code: 'US', score: 10 }, { code: 'US', score: 20 }]
    const result = env.patch.buildPreviewConfig({ ipqs_ip_signals: { ...base.ipqs_ip_signals, country: { enabled: true, entries } } }, base)
    if (!('error' in result)) {
      expect(result.ipqs_ip_signals.country.entries).toEqual([{ code: 'US', score: 20 }])
    }
  })

  it('applies a valid custom_keyword_groups array and ignores an invalid one', () => {
    const group = { id: 'promo', label: 'Promo', enabled: true, score: 15, words: ['deals'], targets: { displayName: true, bio: true, posts: true } }
    const valid = env.patch.buildPreviewConfig({ custom_keyword_groups: [group] }, base)
    if (!('error' in valid)) expect(valid.custom_keyword_groups).toEqual([group])

    const invalidGroup = { ...group, score: 0 }
    const invalid = env.patch.buildPreviewConfig({ custom_keyword_groups: [invalidGroup] }, base)
    if (!('error' in invalid)) expect(invalid.custom_keyword_groups).toEqual(base.custom_keyword_groups)
  })

  it('applies a valid signal config field and ignores a malformed one', () => {
    const goodUsername = { ...base.username_signals, hex: { enabled: true, score: 42 } }
    const valid = env.patch.buildPreviewConfig({ username_signals: goodUsername }, base)
    if (!('error' in valid)) expect(valid.username_signals).toEqual(goodUsername)

    const malformed = { ...base.username_signals, hex: { enabled: 'yes', score: 42 } }
    const invalid = env.patch.buildPreviewConfig({ username_signals: malformed }, base)
    if (!('error' in invalid)) expect(invalid.username_signals).toEqual(base.username_signals)
  })
})

describe('keepStoredStopForumSpamOptions', () => {
  const stored = { stopForumSpam: { enabled: true, score: 100, useBlacklist: true, hashEmail: false } } as never
  const sfs = (o: object) => ({ stopForumSpam: { enabled: true, score: 100, ...o } }) as never

  it('keeps valid booleans from the request', async () => {
    const { keepStoredStopForumSpamOptions } = await import('./scanner-config-patch.js')
    expect(keepStoredStopForumSpamOptions(sfs({ hashEmail: true, useBlacklist: false }), stored).stopForumSpam)
      .toMatchObject({ hashEmail: true, useBlacklist: false })
  })

  it('keeps the stored choice when an option is missing or not a boolean', async () => {
    const { keepStoredStopForumSpamOptions } = await import('./scanner-config-patch.js')
    expect(keepStoredStopForumSpamOptions(sfs({ hashEmail: null }), stored).stopForumSpam)
      .toMatchObject({ hashEmail: false, useBlacklist: true })
    expect(keepStoredStopForumSpamOptions({} as never, stored).stopForumSpam)
      .toMatchObject({ hashEmail: false, useBlacklist: true })
  })
})

describe('mergeFlatSignalGroups — similar-username options', () => {
  async function merge(similarUsername: object) {
    const { mergeFlatSignalGroups } = await import('./scanner-config-patch.js')
    const { DEFAULT_USERNAME_SIGNALS } = await import('../shared/scanner-signal-configs.js')
    const base = {
      username_signals: { ...DEFAULT_USERNAME_SIGNALS, similarUsername: { enabled: true, score: 20, minLength: 8, strictness: 'strict' } },
    } as never
    return mergeFlatSignalGroups(base, { username_signals: { similarUsername } }).username_signals!.similarUsername
  }

  it('keeps valid options from the request', async () => {
    expect(await merge({ enabled: true, score: 15, minLength: 5, strictness: 'loose' }))
      .toEqual({ enabled: true, score: 15, minLength: 5, strictness: 'loose' })
  })

  it('keeps the current option when one is missing or invalid', async () => {
    expect(await merge({ enabled: true, score: 15, minLength: 99, strictness: 'wild' }))
      .toEqual({ enabled: true, score: 15, minLength: 8, strictness: 'strict' })
    expect(await merge({ enabled: false, score: 15, minLength: 6.5 }))
      .toEqual({ enabled: false, score: 15, minLength: 8, strictness: 'strict' })
  })

  it('keeps valid match tiers and drops invalid ones', async () => {
    const matchTiers = [{ count: 1, score: 10 }, { count: 4, score: 40 }]
    expect(await merge({ enabled: true, score: 40, minLength: 8, strictness: 'strict', matchTiers }))
      .toMatchObject({ matchTiers })
    expect(await merge({ enabled: true, score: 40, minLength: 8, strictness: 'strict', matchTiers: [{ count: 1, score: 101 }] }))
      .not.toHaveProperty('matchTiers')
    expect(await merge({ enabled: true, score: 40, matchTiers: [] })).not.toHaveProperty('matchTiers')
  })
})

describe('mergeFlatSignalGroups — match tiers on other batch signals', () => {
  it('keeps valid tiers and falls back to the stored ones', async () => {
    const { mergeFlatSignalGroups } = await import('./scanner-config-patch.js')
    const { DEFAULT_ACTIVITY_SIGNALS } = await import('../shared/scanner-signal-configs.js')
    const stored = [{ count: 2, score: 40 }]
    const base = { activity_signals: { ...DEFAULT_ACTIVITY_SIGNALS, inviteRequestDuplicate: { enabled: true, score: 40, matchTiers: stored } } } as never
    const merge = (matchTiers: unknown) => mergeFlatSignalGroups(base, {
      activity_signals: { inviteRequestDuplicate: { enabled: true, score: 40, matchTiers } },
    }).activity_signals!.inviteRequestDuplicate
    expect(merge([{ count: 1, score: 10 }]).matchTiers).toEqual([{ count: 1, score: 10 }])
    expect(merge('nope').matchTiers).toEqual(stored)
    expect(merge(undefined).matchTiers).toEqual(stored)
    expect(merge(null)).not.toHaveProperty('matchTiers')
  })

  it('resets username tiers with null too', async () => {
    const { mergeFlatSignalGroups } = await import('./scanner-config-patch.js')
    const { DEFAULT_USERNAME_SIGNALS } = await import('../shared/scanner-signal-configs.js')
    const similarUsername = { ...DEFAULT_USERNAME_SIGNALS.similarUsername, matchTiers: [{ count: 1, score: 5 }] }
    const base = { username_signals: { ...DEFAULT_USERNAME_SIGNALS, similarUsername } } as never
    const out = mergeFlatSignalGroups(base, { username_signals: { similarUsername: { ...DEFAULT_USERNAME_SIGNALS.similarUsername, matchTiers: null } } })
    expect(out.username_signals!.similarUsername).not.toHaveProperty('matchTiers')
  })
})

describe('mergeFlatSignalGroups — username-template options', () => {
  const current = { enabled: true, score: 25, minTailLength: 10, maxPrefixLength: 4, prefixMatch: 'exact', hexTails: true, digitTails: false }
  async function merge(usernameTemplate: object) {
    const { mergeFlatSignalGroups } = await import('./scanner-config-patch.js')
    const { DEFAULT_USERNAME_SIGNALS } = await import('../shared/scanner-signal-configs.js')
    const base = { username_signals: { ...DEFAULT_USERNAME_SIGNALS, usernameTemplate: current } } as never
    return mergeFlatSignalGroups(base, { username_signals: { usernameTemplate } }).username_signals!.usernameTemplate
  }

  it('keeps valid options from the request', async () => {
    const next = { enabled: true, score: 15, minTailLength: 6, maxPrefixLength: 0, prefixMatch: 'length', hexTails: false, digitTails: true }
    expect(await merge(next)).toEqual(next)
  })

  it('keeps the current option when one is missing or invalid', async () => {
    expect(await merge({ enabled: false, score: 15, minTailLength: 5, maxPrefixLength: 11, prefixMatch: 'fuzzy', hexTails: 1 }))
      .toEqual({ ...current, enabled: false, score: 15 })
  })

  it('keeps the stored match tiers when the request\'s are invalid', async () => {
    const { mergeFlatSignalGroups } = await import('./scanner-config-patch.js')
    const { DEFAULT_USERNAME_SIGNALS } = await import('../shared/scanner-signal-configs.js')
    const matchTiers = [{ count: 2, score: 30 }]
    const base = { username_signals: { ...DEFAULT_USERNAME_SIGNALS, usernameTemplate: { ...current, matchTiers } } } as never
    const body = { username_signals: { usernameTemplate: { ...current, matchTiers: [{ count: 51, score: 30 }] } } }
    expect(mergeFlatSignalGroups(base, body).username_signals!.usernameTemplate.matchTiers).toEqual(matchTiers)
  })
})
