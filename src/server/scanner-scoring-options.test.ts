import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import {
  DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS,
  DEFAULT_IPQS_EMAIL_SIGNALS, DEFAULT_IPQS_IP_SIGNALS, DEFAULT_MISC_SIGNALS,
} from '../shared/scanner-signal-configs.js'
import { MAX_COUNTRY_LOOKUPS_PER_RUN } from '../shared/scanner-defaults.js'
import type { ScannerConfig } from './db/scanner-config.js'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

function makeConfig(overrides: Partial<ScannerConfig> = {}): ScannerConfig {
  return {
    enabled: true, interval_minutes: 60, interval_enabled: false,
    silence_threshold: 70, silence_enabled: true,
    freeze_threshold: 80, freeze_enabled: true,
    suspend_threshold: 90, suspend_enabled: false,
    reject_threshold: 90, reject_enabled: false,
    approve_threshold: 10, approve_enabled: false,
    max_account_age_days: 30,
    last_run_at: null, last_listed_at: null, last_run_checked: null, last_run_actioned: null,
    last_run_ipqs_api_calls: null, last_run_ipqs_cache_hits: null,
    last_run_ipqs_error: null, last_run_service_errors: null, last_run_warnings: null,
    timezone: null,
    suspicious_tlds_custom: null,
    disposable_custom: null,
    not_common_provider_custom: null,
    known_vps_host_keywords_custom: null,
    asn_blocklist_custom: null,
    common_tlds_custom: null,
    payment_domains_custom: null,
    commercial_domains_custom: null,
    commercial_keyword_lists: null, custom_keyword_groups: null,
    misc_signals: { ...DEFAULT_MISC_SIGNALS, homoglyphMatching: { enabled: false } },
    ipqs_email_signals: DEFAULT_IPQS_EMAIL_SIGNALS,
    ipqs_ip_signals: DEFAULT_IPQS_IP_SIGNALS,
    username_signals: DEFAULT_USERNAME_SIGNALS,
    email_signals: DEFAULT_EMAIL_SIGNALS,
    account_signals: DEFAULT_ACCOUNT_SIGNALS,
    activity_signals: DEFAULT_ACTIVITY_SIGNALS,
    post_signals: DEFAULT_POST_SIGNALS,
    ip_signals: DEFAULT_IP_SIGNALS,
    public_scanner_profile: false, ephemeral_token_mode: false,
    silence_action_message: null, freeze_action_message: null, suspend_action_message: null,
    ...overrides,
  }
}

const INSTANCE = 'https://test.social'

async function load() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const db = await import('./db/index.js')
  const opts = await import('./scanner-scoring-options.js')
  return { db, opts }
}

describe('predictedAction', () => {
  let opts: Awaited<ReturnType<typeof load>>['opts']
  beforeEach(async () => { ({ opts } = await load()) })

  const thresholds = {
    silence_threshold: 70, silence_enabled: true,
    freeze_threshold: 80, freeze_enabled: true,
    suspend_threshold: 90, suspend_enabled: true,
  }

  it('returns none when score is below all thresholds', () => {
    expect(opts.predictedAction(50, thresholds)).toBe('none')
  })

  it('returns silenced at the silence threshold', () => {
    expect(opts.predictedAction(70, thresholds)).toBe('silenced')
  })

  it('returns frozen at the freeze threshold (takes priority over silence)', () => {
    expect(opts.predictedAction(80, thresholds)).toBe('frozen')
  })

  it('returns suspended at the suspend threshold (takes priority over all)', () => {
    expect(opts.predictedAction(90, thresholds)).toBe('suspended')
  })

  it('skips silence when silence_enabled is false', () => {
    expect(opts.predictedAction(75, { ...thresholds, silence_enabled: false })).toBe('none')
  })

  it('skips freeze when freeze_enabled is false, falls through to silence', () => {
    expect(opts.predictedAction(80, { ...thresholds, freeze_enabled: false })).toBe('silenced')
  })

  it('skips suspend when suspend_enabled is false, falls through to freeze', () => {
    expect(opts.predictedAction(95, { ...thresholds, suspend_enabled: false })).toBe('frozen')
  })

  it('works with DEFAULT_THRESHOLDS (suspend disabled by default)', () => {
    expect(opts.predictedAction(75, opts.DEFAULT_THRESHOLDS)).toBe('silenced')
    expect(opts.predictedAction(91, opts.DEFAULT_THRESHOLDS)).toBe('frozen')
    expect(opts.predictedAction(96, opts.DEFAULT_THRESHOLDS)).toBe('frozen') // suspend off
  })
})

describe('buildScoringOptions', () => {
  let opts: Awaited<ReturnType<typeof load>>['opts']
  beforeEach(async () => { ({ opts } = await load()) })

  it('passes ipqsApiKey and ipVendor straight through', () => {
    const result = opts.buildScoringOptions(makeConfig(), 'my-key', 'abuseipdb')
    expect(result.ipqsApiKey).toBe('my-key')
    expect(result.ipVendor).toBe('abuseipdb')
  })

  it('passes sfsRegion straight through', () => {
    const result = opts.buildScoringOptions(makeConfig(), undefined, undefined, 'eu')
    expect(result.sfsRegion).toBe('eu')
  })

  it('leaves tlds undefined when suspicious_tlds_custom is null', () => {
    const result = opts.buildScoringOptions(makeConfig({ suspicious_tlds_custom: null }))
    expect(result.suspiciousTlds?.tlds).toBeUndefined()
  })

  it('converts suspicious_tlds_custom array to a Set', () => {
    const result = opts.buildScoringOptions(makeConfig({ suspicious_tlds_custom: ['xyz', 'tk'] }))
    expect(result.suspiciousTlds?.tlds).toEqual(new Set(['xyz', 'tk']))
  })

  it('leaves asnBlocklist undefined when asn_blocklist_custom is null', () => {
    expect(opts.buildScoringOptions(makeConfig({ asn_blocklist_custom: null })).asnBlocklist).toBeUndefined()
  })

  it('parses asn_blocklist_custom strings into positive integers, dropping junk and AS prefixes', () => {
    const result = opts.buildScoringOptions(makeConfig({ asn_blocklist_custom: ['14061', 'AS63949', 'notanumber', '0', '-5'] }))
    expect(result.asnBlocklist).toEqual([14061, 63949])
  })

  it('sorts IPQS email fraud bands descending by threshold', () => {
    const bands = [
      { threshold: 60, score: 10 },
      { threshold: 85, score: 40 },
      { threshold: 75, score: 25 },
    ]
    const result = opts.buildScoringOptions(makeConfig({ ipqs_email_signals: { ...DEFAULT_IPQS_EMAIL_SIGNALS, fraudScore: { enabled: true, bands } } }))
    const thresholds = result.ipqsEmail?.fraudScore?.bands?.map(b => b.threshold) ?? []
    expect(thresholds).toEqual([85, 75, 60])
  })

  it('sorts IPQS IP fraud bands descending by threshold', () => {
    const bands = [
      { threshold: 50, score: 8 },
      { threshold: 90, score: 45 },
      { threshold: 70, score: 20 },
    ]
    const result = opts.buildScoringOptions(makeConfig({ ipqs_ip_signals: { ...DEFAULT_IPQS_IP_SIGNALS, fraudScore: { enabled: true, bands } } }))
    const thresholds = result.ipqsIp?.fraudScore?.bands?.map(b => b.threshold) ?? []
    expect(thresholds).toEqual([90, 70, 50])
  })

  it('sorts unconfirmed-email bands descending by hours', () => {
    const bands = [
      { hours: 6, score: 5 },
      { hours: 168, score: 30 },
      { hours: 72, score: 15 },
    ]
    const result = opts.buildScoringOptions(makeConfig({ misc_signals: { ...DEFAULT_MISC_SIGNALS, unconfirmedEmail: { enabled: false, bands } } }))
    const hours = result.unconfirmedEmail?.bands?.map(b => b.hours) ?? []
    expect(hours).toEqual([168, 72, 6])
  })

  it('sorts domain-age bands ascending by days so the tightest tier matches first', () => {
    const bands = [
      { days: 180, score: 10 },
      { days: 30, score: 25 },
      { days: 90, score: 15 },
    ]
    const result = opts.buildScoringOptions(makeConfig({ misc_signals: { ...DEFAULT_MISC_SIGNALS, domainAge: { enabled: true, bands } } }))
    expect(result.domainAge?.bands?.map(b => b.days)).toEqual([30, 90, 180])
  })

  it('sorts multiple-IP bands descending by score so the highest-scoring tier matches first', () => {
    const bands = [
      { count: 10, score: 10 },
      { count: 4, withinHours: 1, score: 25 },
      { count: 6, withinHours: 24, score: 20 },
    ]
    const result = opts.buildScoringOptions(makeConfig({ misc_signals: { ...DEFAULT_MISC_SIGNALS, multipleIps: { enabled: true, bands } } }))
    expect(result.multipleIps?.bands?.map(b => b.score)).toEqual([25, 20, 10])
  })

  it('sorts multiple-country bands descending by score, then count', () => {
    const bands = [{ count: 2, score: 10 }, { count: 4, score: 30 }, { count: 3, score: 10 }]
    const result = opts.buildScoringOptions(makeConfig({ misc_signals: { ...DEFAULT_MISC_SIGNALS, multipleCountries: { enabled: true, bands } } }))
    expect(result.multipleCountries?.bands?.map(b => b.count)).toEqual([4, 3, 2])
  })

  it('gives each run its own country lookup budget', () => {
    const a = opts.buildScoringOptions(makeConfig())
    const b = opts.buildScoringOptions(makeConfig())
    expect(a.countryLookupBudget).toEqual({ remaining: MAX_COUNTRY_LOOKUPS_PER_RUN })
    expect(a.countryLookupBudget).not.toBe(b.countryLookupBudget)
  })

  it('passes username_signals through unchanged', () => {
    const result = opts.buildScoringOptions(makeConfig())
    expect(result.usernameSignals).toEqual(DEFAULT_USERNAME_SIGNALS)
  })

  it('compiles payment domains so the post paymentLink signal can fire', async () => {
    const { scoreAccountSignals } = await import('./scanner-scoring-account.js')
    const allOff = <T extends object>(defaults: T) =>
      Object.fromEntries(Object.keys(defaults).map((k) => [k, { enabled: false, score: 0 }])) as unknown as T
    const now = new Date().toISOString()
    const { signals } = scoreAccountSignals({
      account: {
        id: '1', username: 'alice', domain: null, email: 'alice@gmail.com', created_at: now, ip: null, ips: [],
        confirmed: true, suspended: false, silenced: false, disabled: false, approved: true,
        invite_request: null, invited_by_account: null,
        account: {
          display_name: 'Alice', note: '', avatar: '', header: '', bot: false, fields: [],
          followers_count: 0, following_count: 0, statuses_count: 1, created_at: now, last_status_at: null,
        },
      },
      posts: [{
        content: 'tip me at https://paypal.me/alice', tags: [], mentions: [], reblog: null, language: null,
        in_reply_to_id: null, in_reply_to_account_id: null, created_at: now,
      }],
      instanceLanguage: null, timezone: null,
      opts: opts.buildScoringOptions(makeConfig()),
      accountSignalConfig: allOff(DEFAULT_ACCOUNT_SIGNALS),
      activitySignalConfig: allOff(DEFAULT_ACTIVITY_SIGNALS),
      postSignalConfig: { ...allOff(DEFAULT_POST_SIGNALS), paymentLink: { enabled: true, score: 20 } },
      firstFollowing: null,
      seenDisplayNames: new Map(),
    })
    expect(signals.map((s) => s.key)).toContain('paymentLink')
  })

  it('wraps a custom keyword group pattern in \\b by default (wordBoundary omitted)', () => {
    const result = opts.buildScoringOptions(makeConfig({
      custom_keyword_groups: [{ id: 'g', label: 'Promo', enabled: true, score: 10, words: ['deals'], targets: { displayName: true, bio: true, posts: true } }],
    }))
    const pattern = result.compiledRegexes?.customGroupPatterns[0]?.pattern
    expect(pattern?.kind).toBe('native')
    expect(pattern?.kind === 'native' && pattern.value.source).toBe('\\b(deals)\\b')
  })

  it('omits \\b from a custom keyword group pattern when wordBoundary is false', () => {
    const result = opts.buildScoringOptions(makeConfig({
      custom_keyword_groups: [{ id: 'g', label: 'Promo', enabled: true, score: 10, words: ['deals'], targets: { displayName: true, bio: true, posts: true }, wordBoundary: false }],
    }))
    const pattern = result.compiledRegexes?.customGroupPatterns[0]?.pattern
    expect(pattern?.kind).toBe('native')
    expect(pattern?.kind === 'native' && pattern.value.source).toBe('deals')
  })
})

describe('getActiveIpReputationConfig', () => {
  let env: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { env = await load() })

  it('defaults to ipqs when no vendor is set and no key is configured', () => {
    const r = env.opts.getActiveIpReputationConfig(INSTANCE)
    expect(r).toEqual({ apiKey: undefined, vendor: undefined })
  })

  it('returns ipqs vendor + key when ipqs is configured and enabled', () => {
    env.db.setInstanceSetting(INSTANCE, 'ipqs_api_key', 'ipqs-secret')
    const r = env.opts.getActiveIpReputationConfig(INSTANCE)
    expect(r).toEqual({ apiKey: 'ipqs-secret', vendor: 'ipqs' })
  })

  it('returns vendor=undefined when ipqs key is present but disabled', () => {
    env.db.setInstanceSetting(INSTANCE, 'ipqs_api_key', 'ipqs-secret')
    env.db.setInstanceSetting(INSTANCE, 'ipqs_enabled', '0')
    const r = env.opts.getActiveIpReputationConfig(INSTANCE)
    expect(r).toEqual({ apiKey: undefined, vendor: undefined })
  })

  it('returns abuseipdb vendor + key when abuseipdb is selected and enabled', () => {
    env.db.setInstanceSetting(INSTANCE, 'ip_reputation_vendor', 'abuseipdb')
    env.db.setInstanceSetting(INSTANCE, 'abuseipdb_api_key', 'abuse-secret')
    const r = env.opts.getActiveIpReputationConfig(INSTANCE)
    expect(r).toEqual({ apiKey: 'abuse-secret', vendor: 'abuseipdb' })
  })

  // Regression guard: both branches must gate `vendor` on the resolved
  // apiKey, so the returned vendor name always reflects what's actually
  // active. Earlier versions returned a vendor name even when the key was
  // missing or disabled, misleading any downstream code that routes on
  // `vendor`.
  it('returns vendor=undefined when abuseipdb is selected but key is missing', () => {
    env.db.setInstanceSetting(INSTANCE, 'ip_reputation_vendor', 'abuseipdb')
    const r = env.opts.getActiveIpReputationConfig(INSTANCE)
    expect(r).toEqual({ apiKey: undefined, vendor: undefined })
  })

  it('returns vendor=undefined when abuseipdb key is present but disabled', () => {
    env.db.setInstanceSetting(INSTANCE, 'ip_reputation_vendor', 'abuseipdb')
    env.db.setInstanceSetting(INSTANCE, 'abuseipdb_api_key', 'abuse-secret')
    env.db.setInstanceSetting(INSTANCE, 'abuseipdb_enabled', '0')
    const r = env.opts.getActiveIpReputationConfig(INSTANCE)
    expect(r).toEqual({ apiKey: undefined, vendor: undefined })
  })

  it('ignores an ipqs key when abuseipdb is the active vendor', () => {
    env.db.setInstanceSetting(INSTANCE, 'ipqs_api_key', 'ipqs-secret')
    env.db.setInstanceSetting(INSTANCE, 'ip_reputation_vendor', 'abuseipdb')
    // No abuseipdb key set — must NOT fall back to the ipqs key
    const r = env.opts.getActiveIpReputationConfig(INSTANCE)
    expect(r).toEqual({ apiKey: undefined, vendor: undefined })
  })

  it('isolates settings per instance', () => {
    const OTHER = 'https://other.social'
    env.db.setInstanceSetting(INSTANCE, 'ipqs_api_key', 'one')
    env.db.setInstanceSetting(OTHER, 'ipqs_api_key', 'two')
    expect(env.opts.getActiveIpReputationConfig(INSTANCE).apiKey).toBe('one')
    expect(env.opts.getActiveIpReputationConfig(OTHER).apiKey).toBe('two')
  })
})

describe('getSfsRegion', () => {
  let env: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { env = await load() })

  it('defaults to global when unset', () => {
    expect(env.opts.getSfsRegion(INSTANCE)).toBe('global')
  })

  it('returns eu when explicitly set', () => {
    env.db.setInstanceSetting(INSTANCE, 'sfs_region', 'eu')
    expect(env.opts.getSfsRegion(INSTANCE)).toBe('eu')
  })

  it('falls back to global for any other stored value', () => {
    env.db.setInstanceSetting(INSTANCE, 'sfs_region', 'garbage')
    expect(env.opts.getSfsRegion(INSTANCE)).toBe('global')
  })
})
