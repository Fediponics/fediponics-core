import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import { DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS } from '../shared/scanner-signal-configs.js'
import { DEFAULT_EMAIL_FRAUD_BANDS, DEFAULT_IP_FRAUD_BANDS } from '../shared/scanner-defaults.js'
import type { ScannerConfig } from './db/scanner-config.js'

process.env.DB_PATH = ':memory:'
process.env.MASTO_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

function makeConfig(overrides: Partial<ScannerConfig> = {}): ScannerConfig {
  return {
    enabled: true, interval_minutes: 60, interval_enabled: false,
    silence_threshold: 70, silence_enabled: true,
    freeze_threshold: 80, freeze_enabled: true,
    suspend_threshold: 90, suspend_enabled: false,
    max_account_age_days: 30,
    last_run_at: null, last_run_checked: null, last_run_actioned: null,
    last_run_ipqs_api_calls: null, last_run_ipqs_cache_hits: null,
    last_run_ipqs_error: null, last_run_service_errors: null,
    timezone: null,
    suspicious_tlds_enabled: true, suspicious_tlds_score: 30, suspicious_tlds_custom: null,
    not_common_provider_custom: null,
    common_tlds_enabled: true, common_tlds_score: 30, common_tlds_custom: null,
    subdomain_enabled: true, subdomain_score: 25,
    night_signup_enabled: true, night_signup_score: 35,
    language_check_enabled: true, language_check_score: 30, homoglyph_matching_enabled: false,
    no_avatar_enabled: false, no_avatar_score: 10,
    empty_bio_enabled: false, empty_bio_score: 8,
    no_header_enabled: false, no_header_score: 5,
    no_posts_enabled: false, no_posts_score: 5,
    payment_domains_enabled: true, payment_domains_score: 20, payment_domains_custom: null,
    commercial_domains_enabled: true, commercial_domains_score: 8, commercial_domains_custom: null,
    commercial_keyword_lists: null, custom_keyword_groups: null,
    webhook_secret: null,
    ipqs_email_honeypot_enabled: true, ipqs_email_honeypot_score: 50,
    ipqs_email_spam_trap_enabled: true, ipqs_email_spam_trap_score: 40,
    ipqs_email_disposable_enabled: true, ipqs_email_disposable_score: 35,
    ipqs_email_fraud_enabled: true, ipqs_email_fraud_bands: DEFAULT_EMAIL_FRAUD_BANDS,
    ipqs_email_recent_abuse_enabled: true, ipqs_email_recent_abuse_score: 20,
    ipqs_email_leaked_enabled: true, ipqs_email_leaked_score: 2,
    ipqs_ip_bot_enabled: true, ipqs_ip_bot_score: 35,
    ipqs_ip_fraud_enabled: true, ipqs_ip_fraud_bands: DEFAULT_IP_FRAUD_BANDS,
    ipqs_ip_proxy_enabled: true, ipqs_ip_proxy_score: 15,
    ipqs_ip_vpn_enabled: true, ipqs_ip_vpn_score: 10,
    ipqs_ip_recent_abuse_enabled: true, ipqs_ip_recent_abuse_score: 15,
    ipqs_ip_country_enabled: false, ipqs_ip_country_entries: null,
    username_signals: DEFAULT_USERNAME_SIGNALS,
    email_signals: DEFAULT_EMAIL_SIGNALS,
    account_signals: DEFAULT_ACCOUNT_SIGNALS,
    activity_signals: DEFAULT_ACTIVITY_SIGNALS,
    post_signals: DEFAULT_POST_SIGNALS,
    ip_signals: DEFAULT_IP_SIGNALS,
    welcome_post_enabled: false, welcome_post_template: null,
    welcome_post_visibility: 'public',
    welcome_post_min_interaction_seconds: 60,
    welcome_post_too_fast_reply_enabled: false, welcome_post_too_fast_reply_score: 15,
    welcome_post_too_fast_fav_enabled: false, welcome_post_too_fast_fav_score: 10,
    welcome_post_too_fast_boost_enabled: false, welcome_post_too_fast_boost_score: 10,
    notification_watermark: null,
    public_scanner_profile: false, ephemeral_token_mode: false,
    silence_action_message: null, freeze_action_message: null, suspend_action_message: null,
    invite_chain_enabled: true, invite_chain_score: 20,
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

  it('leaves tlds undefined when suspicious_tlds_custom is null', () => {
    const result = opts.buildScoringOptions(makeConfig({ suspicious_tlds_custom: null }))
    expect(result.suspiciousTlds?.tlds).toBeUndefined()
  })

  it('converts suspicious_tlds_custom array to a Set', () => {
    const result = opts.buildScoringOptions(makeConfig({ suspicious_tlds_custom: ['xyz', 'tk'] }))
    expect(result.suspiciousTlds?.tlds).toEqual(new Set(['xyz', 'tk']))
  })

  it('sorts IPQS email fraud bands descending by threshold', () => {
    const bands = [
      { threshold: 60, score: 10 },
      { threshold: 85, score: 40 },
      { threshold: 75, score: 25 },
    ]
    const result = opts.buildScoringOptions(makeConfig({ ipqs_email_fraud_bands: bands }))
    const thresholds = result.ipqsEmail?.fraudScore?.bands?.map(b => b.threshold) ?? []
    expect(thresholds).toEqual([85, 75, 60])
  })

  it('sorts IPQS IP fraud bands descending by threshold', () => {
    const bands = [
      { threshold: 50, score: 8 },
      { threshold: 90, score: 45 },
      { threshold: 70, score: 20 },
    ]
    const result = opts.buildScoringOptions(makeConfig({ ipqs_ip_fraud_bands: bands }))
    const thresholds = result.ipqsIp?.fraudScore?.bands?.map(b => b.threshold) ?? []
    expect(thresholds).toEqual([90, 70, 50])
  })

  it('passes username_signals through unchanged', () => {
    const result = opts.buildScoringOptions(makeConfig())
    expect(result.usernameSignals).toEqual(DEFAULT_USERNAME_SIGNALS)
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
  // missing or disabled, which would mislead any downstream code that
  // routes on `vendor`.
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
