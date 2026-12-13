import { describe, expect, it } from 'vitest'
import { defaultScannerForm, formFromConfig, isFormDirty, payloadFromForm, rebaseForm, sameValue } from './scannerForm.ts'
import type { ScannerConfig } from './types.ts'
import {
  DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS,
  DEFAULT_IPQS_EMAIL_SIGNALS, DEFAULT_IPQS_IP_SIGNALS, DEFAULT_MISC_SIGNALS,
} from '../../../shared/scanner-signal-configs.ts'

// Every saved setting off its default, so a field dropped or misnamed in either
// direction shows up in the round trip.
function customConfig(): ScannerConfig {
  return {
    enabled: true, interval_minutes: 30, interval_enabled: false,
    silence_threshold: 40, silence_enabled: false, freeze_threshold: 60, freeze_enabled: false,
    suspend_threshold: 95, suspend_enabled: true, reject_threshold: 85, reject_enabled: true,
    approve_threshold: 5, approve_enabled: true, max_account_age_days: 14,
    last_run_at: null, last_run_accounts_checked: 0, last_run_error: null, rate_limited_until: null,
    last_run_checked: null, last_run_actioned: null, last_run_ipqs_api_calls: null, last_run_ipqs_cache_hits: null,
    last_run_ipqs_error: null, last_run_service_errors: null, last_run_warnings: null, is_scanning: false, is_dry_running: false,
    timezone: 'Europe/Berlin',
    suspicious_tlds_custom: ['xyz', 'top'],
    not_common_provider_custom: ['example.com'],
    disposable_custom: ['spam.com', 'evil.org'],
    known_vps_host_keywords_custom: ['Amazon Web Services', 'DigitalOcean'],
    asn_blocklist_custom: ['14061', '16509'],
    common_tlds_custom: ['com', 'net'],
    payment_domains_custom: ['pay.example'],
    commercial_domains_custom: ['shop.example'],
    commercial_keyword_lists: [{ code: 'en', label: 'English', enabled: false, score: 7, custom: ['buy now'] }],
    custom_keyword_groups: [{
      id: 'g1', label: 'Mine', enabled: true, score: -20, words: ['hello'],
      targets: { displayName: true, bio: true, posts: false },
    }],
    misc_signals: {
      ...DEFAULT_MISC_SIGNALS,
      suspiciousTlds: { enabled: false, score: 11 },
      homoglyphMatching: { enabled: false },
      domainAge: { enabled: true, bands: DEFAULT_MISC_SIGNALS.domainAge.bands },
      mxCustomProviders: { enabled: true, entries: [{ host: 'mx.example', score: 40 }] },
    },
    ipqs_email_signals: { ...DEFAULT_IPQS_EMAIL_SIGNALS, leaked: { enabled: true, score: 9 } },
    ipqs_ip_signals: { ...DEFAULT_IPQS_IP_SIGNALS, country: { enabled: true, entries: [{ code: 'DE', score: -10 }], defaultScore: 5 } },
    username_signals: { ...DEFAULT_USERNAME_SIGNALS, hex: { ...DEFAULT_USERNAME_SIGNALS.hex, enabled: !DEFAULT_USERNAME_SIGNALS.hex.enabled } },
    email_signals: DEFAULT_EMAIL_SIGNALS,
    account_signals: DEFAULT_ACCOUNT_SIGNALS,
    activity_signals: DEFAULT_ACTIVITY_SIGNALS,
    post_signals: DEFAULT_POST_SIGNALS,
    ip_signals: DEFAULT_IP_SIGNALS,
    public_scanner_profile: false,
    ephemeral_token_mode: true,
    silence_action_message: 'Limited, {{username}}.',
    freeze_action_message: 'Frozen.',
    suspend_action_message: 'Suspended.',
    ip_reputation_vendor: 'abuseipdb',
    ipqs_enabled: false,
    abuseipdb_enabled: false,
    sfs_region: 'eu',
    orphan_token_count: 0,
  }
}

describe('scanner form', () => {
  it('saves exactly the config it was loaded from', () => {
    const config = customConfig()
    const payload = payloadFromForm(formFromConfig(config))
    for (const [key, value] of Object.entries(payload)) {
      expect(value, key).toEqual(config[key as keyof ScannerConfig])
    }
  })

  it('starts from what an untouched server config would load', () => {
    const fresh = formFromConfig({
      ...customConfig(),
      interval_minutes: 5, interval_enabled: true, silence_threshold: 70, silence_enabled: true, freeze_threshold: 80, freeze_enabled: true,
      suspend_threshold: 90, suspend_enabled: false, reject_threshold: 90, reject_enabled: false, approve_threshold: 10, approve_enabled: false,
      max_account_age_days: 7, timezone: null,
      suspicious_tlds_custom: null, not_common_provider_custom: null, disposable_custom: null, known_vps_host_keywords_custom: null,
      asn_blocklist_custom: null, common_tlds_custom: null, payment_domains_custom: null, commercial_domains_custom: null,
      commercial_keyword_lists: null, custom_keyword_groups: null,
      misc_signals: DEFAULT_MISC_SIGNALS, ipqs_email_signals: DEFAULT_IPQS_EMAIL_SIGNALS, ipqs_ip_signals: DEFAULT_IPQS_IP_SIGNALS,
      username_signals: DEFAULT_USERNAME_SIGNALS, ephemeral_token_mode: false,
      silence_action_message: null, freeze_action_message: null, suspend_action_message: null,
      ip_reputation_vendor: 'ipqs', ipqs_enabled: true, abuseipdb_enabled: true, sfs_region: 'global',
    })
    expect(fresh).toEqual(defaultScannerForm())
  })

  it('counts only edits that would change what is saved as unsaved', () => {
    const config = customConfig()
    const form = formFromConfig(config)
    expect(isFormDirty(form, config)).toBe(false)
    expect(isFormDirty({ ...form, tldListText: 'xyz  TOP, ' }, config)).toBe(false)
    expect(isFormDirty({ ...form, tldListText: 'xyz top club' }, config)).toBe(true)
    expect(isFormDirty({ ...form, useCustomTlds: false }, config)).toBe(true)
    expect(isFormDirty(form, null)).toBe(false)
  })

  it('rebases an untouched form onto the new config', () => {
    const base = formFromConfig(customConfig())
    const next = formFromConfig({ ...customConfig(), freeze_threshold: 70, reject_enabled: false })
    expect(rebaseForm(base, base, next)).toEqual(next)
  })

  it('keeps edits in progress, even ones saving would drop, and takes the rest from the new config', () => {
    const base = formFromConfig(customConfig())
    const next = formFromConfig({ ...customConfig(), freeze_threshold: 70, reject_enabled: false })
    const halfRow = [...base.mxCustomProviderEntries, { host: '', score: 1 }]
    const form = { ...base, tldListText: 'xyz top ', mxCustomProviderEntries: halfRow, freezeThreshold: 66 }
    expect(rebaseForm(form, base, next)).toEqual({ ...next, tldListText: 'xyz top ', mxCustomProviderEntries: halfRow, freezeThreshold: 66 })
  })

  it('rebases keyword lists per entry, unless entries were added or removed', () => {
    const base = formFromConfig(customConfig())
    const lists = base.keywordLists
    const edited = { ...base, keywordLists: lists.map((l, i) => i === 0 ? { ...l, score: 99 } : l) }
    const next = { ...base, keywordLists: lists.map((l, i) => i === 1 ? { ...l, enabled: false } : l) }
    expect(rebaseForm(edited, base, next).keywordLists).toEqual(lists.map((l, i) => i === 0 ? { ...l, score: 99 } : i === 1 ? { ...l, enabled: false } : l))

    const removed = { ...base, keywordLists: lists.slice(1) }
    expect(rebaseForm(removed, base, next).keywordLists).toEqual(lists.slice(1))
  })

  it('compares values regardless of key order', () => {
    expect(sameValue({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 })).toBe(true)
    expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(sameValue([1, 2], [2, 1])).toBe(false)
    expect(sameValue({ a: null }, { a: {} })).toBe(false)
    expect(sameValue([], {})).toBe(false)
  })
})
