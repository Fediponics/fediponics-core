// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useScannerFormState } from './useScannerFormState.ts'
import type { ScannerConfig } from './types.ts'
import {
  DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS,
  DEFAULT_IPQS_EMAIL_SIGNALS, DEFAULT_IPQS_IP_SIGNALS, DEFAULT_MISC_SIGNALS,
} from '../../../shared/scanner-signal-configs.ts'

function defaultConfig(overrides: Partial<ScannerConfig> = {}): ScannerConfig {
  return {
    enabled: false,
    interval_minutes: 5,
    silence_threshold: 70,
    silence_enabled: true,
    freeze_threshold: 80,
    freeze_enabled: true,
    suspend_threshold: 90,
    suspend_enabled: false,
    reject_threshold: 90,
    reject_enabled: false,
    approve_threshold: 10,
    approve_enabled: false,
    max_account_age_days: 7,
    last_run_at: null,
    last_run_accounts_checked: 0,
    last_run_error: null,
    rate_limited_until: null,
    last_run_checked: null,
    last_run_actioned: null,
    last_run_ipqs_api_calls: null,
    last_run_ipqs_cache_hits: null,
    last_run_ipqs_error: null,
    last_run_service_errors: null,
    last_run_warnings: null,
    is_scanning: false,
    is_dry_running: false,
    timezone: null,
    suspicious_tlds_custom: null,
    not_common_provider_custom: null,
    disposable_custom: null,
    known_vps_host_keywords_custom: null,
    asn_blocklist_custom: null,
    common_tlds_custom: null,
    payment_domains_custom: null,
    commercial_domains_custom: null,
    commercial_keyword_lists: null,
    custom_keyword_groups: null,
    interval_enabled: true,
    misc_signals: DEFAULT_MISC_SIGNALS,
    ipqs_email_signals: DEFAULT_IPQS_EMAIL_SIGNALS,
    ipqs_ip_signals: DEFAULT_IPQS_IP_SIGNALS,
    username_signals: DEFAULT_USERNAME_SIGNALS,
    email_signals: DEFAULT_EMAIL_SIGNALS,
    account_signals: DEFAULT_ACCOUNT_SIGNALS,
    activity_signals: DEFAULT_ACTIVITY_SIGNALS,
    post_signals: DEFAULT_POST_SIGNALS,
    ip_signals: DEFAULT_IP_SIGNALS,
    public_scanner_profile: false,
    ephemeral_token_mode: false,
    silence_action_message: null,
    freeze_action_message: null,
    suspend_action_message: null,
    ip_reputation_vendor: 'ipqs',
    ipqs_enabled: true,
    abuseipdb_enabled: true,
    sfs_region: 'global',
    orphan_token_count: 0,
    ...overrides,
  }
}

describe('useScannerFormState — initial defaults', () => {
  it('matches the server defaults out of the box', () => {
    const { result } = renderHook(() => useScannerFormState())
    expect(result.current.intervalEnabled).toBe(true)
    expect(result.current.silenceThreshold).toBe(70)
    expect(result.current.freezeThreshold).toBe(80)
    expect(result.current.suspendThreshold).toBe(90)
    expect(result.current.suspendEnabled).toBe(false)
    expect(result.current.timezone).toBe('')
  })
})

describe('useScannerFormState — loading a config', () => {
  it('populates state from a config and leaves it clean (not dirty)', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig({ silence_threshold: 55, timezone: 'America/New_York' })

    act(() => result.current.receiveConfig(config))

    expect(result.current.silenceThreshold).toBe(55)
    expect(result.current.timezone).toBe('America/New_York')
    expect(result.current.isDirty).toBe(false)
  })

  it('falls back to defaults for null timezone and custom lists', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig({ timezone: null, suspicious_tlds_custom: null })))
    expect(result.current.timezone).toBe('')
    expect(result.current.useCustomTlds).toBe(false)
  })

  it('marks custom lists as in use when the config has a custom list', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig({ suspicious_tlds_custom: ['xyz', 'top'] })))
    expect(result.current.useCustomTlds).toBe(true)
    expect(result.current.tldListText).toBe('xyz top')
  })
})

describe('useScannerFormState — isDirty', () => {
  it('is dirty after a threshold changes', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig()
    act(() => result.current.receiveConfig(config))
    act(() => result.current.setSilenceThreshold(60))
    expect(result.current.isDirty).toBe(true)
  })

  it('ignores custom list text edits when the custom list toggle is off', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig()
    act(() => result.current.receiveConfig(config))
    act(() => result.current.setTldListText('totally different text'))
    expect(result.current.isDirty).toBe(false)
  })

  it('is dirty when custom list text changes while the toggle is on', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig({ suspicious_tlds_custom: ['xyz'] })
    act(() => result.current.receiveConfig(config))
    act(() => result.current.setTldListText('xyz top'))
    expect(result.current.isDirty).toBe(true)
  })

  it('is not dirty when an action message is set back to the built-in default text', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig({ silence_action_message: null })
    act(() => result.current.receiveConfig(config))
    const defaultText = result.current.silenceActionMessage
    act(() => result.current.setSilenceActionMessage('something custom'))
    expect(result.current.isDirty).toBe(true)
    act(() => result.current.setSilenceActionMessage(defaultText))
    expect(result.current.isDirty).toBe(false)
  })

  it('is dirty when a signal config sub-object changes', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig()
    act(() => result.current.receiveConfig(config))
    act(() => result.current.setUsernameSignals({
      ...result.current.usernameSignals,
      hex: { ...result.current.usernameSignals.hex, enabled: !result.current.usernameSignals.hex.enabled },
    }))
    expect(result.current.isDirty).toBe(true)
  })
})

describe('useScannerFormState — buildPayload', () => {
  it('lowercases, trims, and splits the disposable domain list', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.setCustomDisposableListText('  Spam.COM, evil.org\nmore.net '))
    const payload = result.current.buildPayload()
    expect(payload.disposable_custom).toEqual(['spam.com', 'evil.org', 'more.net'])
  })

  it('sends null for disposable_custom when the text is blank', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.setCustomDisposableListText('   '))
    expect(result.current.buildPayload().disposable_custom).toBeNull()
  })

  it('sends null for suspicious_tlds_custom when the custom toggle is off', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.setTldListText('xyz'))
    expect(result.current.buildPayload().suspicious_tlds_custom).toBeNull()
  })

  it('sends the parsed list for suspicious_tlds_custom when the custom toggle is on', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => {
      result.current.setUseCustomTlds(true)
      result.current.setTldListText('xyz top')
    })
    expect(result.current.buildPayload().suspicious_tlds_custom).toEqual(['xyz', 'top'])
  })

  it('sends null for known_vps_host_keywords_custom when the custom toggle is off', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.setVpsHostKeywordListText('Acme Cloud'))
    expect(result.current.buildPayload().known_vps_host_keywords_custom).toBeNull()
  })

  it('splits known_vps_host_keywords_custom on commas/newlines but preserves internal spaces (multi-word ISP names)', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => {
      result.current.setUseCustomVpsHostKeywords(true)
      result.current.setVpsHostKeywordListText('  DigitalOcean,\nAmazon Web Services , The Constant Company ')
    })
    expect(result.current.buildPayload().known_vps_host_keywords_custom).toEqual([
      'DigitalOcean', 'Amazon Web Services', 'The Constant Company',
    ])
  })

  it('parses the ASN blocklist, stripping AS prefixes and blank entries', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.setAsnBlocklistText(' AS14061, 63949\n , as16509 '))
    expect(result.current.buildPayload().asn_blocklist_custom).toEqual(['14061', '63949', '16509'])
  })

  it('sends null for asn_blocklist_custom when the text is blank', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.setAsnBlocklistText('   '))
    expect(result.current.buildPayload().asn_blocklist_custom).toBeNull()
  })

  it('normalizes an action message back to null when set to blank', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.setSilenceActionMessage('   '))
    expect(result.current.buildPayload().silence_action_message).toBeNull()
  })
})

describe('useScannerFormState — config updates', () => {
  it('loads the first config into the form', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig({ silence_threshold: 55 })))
    expect(result.current.config?.silence_threshold).toBe(55)
    expect(result.current.silenceThreshold).toBe(55)
  })

  it('merges a partial update into the saved config', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig({ silence_threshold: 55 })))
    act(() => result.current.receiveConfig({ is_scanning: true }))
    expect(result.current.config).toMatchObject({ silence_threshold: 55, is_scanning: true })
  })

  it('reloads an untouched form, and keeps edits while following the server elsewhere', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig()))
    act(() => result.current.receiveConfig(defaultConfig({ freeze_threshold: 85 })))
    expect(result.current.freezeThreshold).toBe(85)

    act(() => result.current.setSilenceThreshold(60))
    act(() => result.current.receiveConfig(defaultConfig({ freeze_threshold: 88, is_scanning: true })))
    expect(result.current.silenceThreshold).toBe(60)
    expect(result.current.freezeThreshold).toBe(88)
  })

  it("follows the server when an edit wouldn't change what's saved, rather than offering to undo it", () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig({ suspicious_tlds_custom: ['xyz'] })))
    act(() => result.current.setTldListText('xyz '))
    // The server (or another admin) turns reject on.
    act(() => result.current.receiveConfig({ reject_enabled: true, is_scanning: true }))
    expect(result.current.tldListText).toBe('xyz ')
    expect(result.current.rejectEnabled).toBe(true)
    expect(result.current.isDirty).toBe(false)
  })

  it('ignores partial updates until a full config has arrived', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig({ is_scanning: true }))
    expect(result.current.config).toBeNull()
    act(() => result.current.receiveConfig(defaultConfig({ silence_threshold: 55 })))
    expect(result.current.config?.silence_threshold).toBe(55)
  })

  it("loads the saved config into the form once the save's own response arrives", () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig()))
    act(() => result.current.setSilenceThreshold(60))
    act(() => result.current.setIpVendor('abuseipdb'))
    const sent = result.current.buildPayload()
    const before = result.current.config
    // An unrelated update mid-save changes nothing for the edits.
    act(() => result.current.receiveConfig({ is_scanning: true }))
    expect(result.current.silenceThreshold).toBe(60)
    // The server normalized the threshold; the vendor isn't in its response.
    act(() => result.current.saveSucceeded(sent, { ...sent, silence_threshold: 61, ip_reputation_vendor: undefined, last_run_at: '1' }, before))
    expect(result.current.silenceThreshold).toBe(61)
    expect(result.current.ipVendor).toBe('abuseipdb')
    // Only saved fields come from the response.
    expect(result.current.config?.last_run_at).toBeNull()
    // The vendor is saved even before (or without) the scanner's broadcast.
    expect(result.current.config?.ip_reputation_vendor).toBe('abuseipdb')
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.receiveConfig(defaultConfig({ silence_threshold: 61, ip_reputation_vendor: 'abuseipdb' })))
    expect(result.current.isDirty).toBe(false)
    expect(result.current.ipVendor).toBe('abuseipdb')
  })

  it('keeps edits made while a save was in flight', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig()))
    act(() => result.current.setSilenceThreshold(60))
    const sent = result.current.buildPayload()
    const before = result.current.config
    act(() => result.current.setFreezeThreshold(85))
    act(() => result.current.saveSucceeded(sent, sent, before))
    expect(result.current.silenceThreshold).toBe(60)
    expect(result.current.freezeThreshold).toBe(85)
    expect(result.current.isDirty).toBe(true)
  })

  it("doesn't roll back a newer save that arrived before this save's response", () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig()))
    act(() => result.current.setSilenceThreshold(60))
    const sent = result.current.buildPayload()
    const before = result.current.config
    // This save's broadcast, then another admin's newer save.
    act(() => result.current.receiveConfig({ silence_threshold: 60 }))
    act(() => result.current.receiveConfig({ silence_threshold: 65 }))
    act(() => result.current.saveSucceeded(sent, sent, before))
    expect(result.current.config?.silence_threshold).toBe(65)
    expect(result.current.silenceThreshold).toBe(65)
    expect(result.current.isDirty).toBe(false)
  })

  it("follows another admin's change to a field this admin only reformatted", () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig({ suspicious_tlds_custom: ['xyz'] })))
    act(() => result.current.setTldListText('xyz '))
    act(() => result.current.receiveConfig({ suspicious_tlds_custom: ['abc'] }))
    expect(result.current.tldListText).toBe('abc')
    expect(result.current.isDirty).toBe(false)
  })

  it("keeps another admin's change to a different check in the same signal group", () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig()))
    act(() => result.current.setPostSignals((s) => ({ ...s, urlOnly: { ...s.urlOnly, enabled: false } })))
    act(() => result.current.receiveConfig({ post_signals: { ...DEFAULT_POST_SIGNALS, burstPosting: { enabled: true, score: 40 } } }))
    expect(result.current.postSignals.urlOnly.enabled).toBe(false)
    expect(result.current.postSignals.burstPosting.score).toBe(40)
    expect(result.current.buildPayload().post_signals.burstPosting.score).toBe(40)
  })

  it("keeps a custom list's toggle and text together when someone else turns the list off", () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig({ suspicious_tlds_custom: ['xyz'] })))
    act(() => result.current.setTldListText('xyz top'))
    act(() => result.current.receiveConfig({ suspicious_tlds_custom: null }))
    expect(result.current.useCustomTlds).toBe(true)
    expect(result.current.tldListText).toBe('xyz top')
    expect(result.current.isDirty).toBe(true)
  })

  it('keeps edits when a save fails, whatever updates arrive meanwhile', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.receiveConfig(defaultConfig()))
    act(() => result.current.setSilenceThreshold(60))
    act(() => result.current.receiveConfig({ is_scanning: true }))
    act(() => result.current.receiveConfig({ is_scanning: false }))
    expect(result.current.silenceThreshold).toBe(60)
    expect(result.current.isDirty).toBe(true)
  })

  it('keeps the config-update functions stable across renders', () => {
    const { result } = renderHook(() => useScannerFormState())
    const first = result.current.receiveConfig
    act(() => result.current.setSilenceThreshold(60))
    expect(result.current.receiveConfig).toBe(first)
  })
})

describe('useScannerFormState — threshold toggle helpers', () => {
  it('toggleSilence disables silence without adjusting the threshold', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.toggleSilence())
    expect(result.current.silenceEnabled).toBe(false)
    expect(result.current.silenceThreshold).toBe(70)
  })

  it('toggleSilence re-enabling adjusts the threshold down if it now exceeds the ceiling', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => {
      result.current.setSilenceEnabled(false)
      result.current.setSilenceThreshold(95)
      result.current.setFreezeEnabled(true)
      result.current.setFreezeThreshold(80)
    })
    act(() => result.current.toggleSilence())
    expect(result.current.silenceEnabled).toBe(true)
    expect(result.current.silenceThreshold).toBeLessThan(80)
  })

  it('toggleFreeze re-enabling adjusts the threshold into range when out of bounds', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => {
      result.current.setFreezeEnabled(false)
      result.current.setSilenceEnabled(true)
      result.current.setSilenceThreshold(70)
      result.current.setSuspendEnabled(true)
      result.current.setSuspendThreshold(75)
      result.current.setFreezeThreshold(10)
    })
    act(() => result.current.toggleFreeze())
    expect(result.current.freezeEnabled).toBe(true)
    expect(result.current.freezeThreshold).toBeGreaterThan(70)
    expect(result.current.freezeThreshold).toBeLessThan(75)
  })

  it('toggleSuspend shows a warning instead of enabling immediately', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.toggleSuspend())
    expect(result.current.suspendEnabled).toBe(false)
    expect(result.current.showSuspendWarning).toBe(true)
  })

  it('toggleSuspend disables directly when already enabled', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.setSuspendEnabled(true))
    act(() => result.current.toggleSuspend())
    expect(result.current.suspendEnabled).toBe(false)
    expect(result.current.showSuspendWarning).toBe(false)
  })

  it('confirmEnableSuspend enables suspend and dismisses the warning', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.toggleSuspend())
    act(() => result.current.confirmEnableSuspend())
    expect(result.current.suspendEnabled).toBe(true)
    expect(result.current.showSuspendWarning).toBe(false)
  })

  it('toggleReject and toggleApprove ask first, and turn off directly', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.toggleReject())
    act(() => result.current.toggleApprove())
    expect(result.current).toMatchObject({ rejectEnabled: false, approveEnabled: false, showRejectWarning: true, showApproveWarning: true })

    act(() => { result.current.setRejectEnabled(true); result.current.setApproveEnabled(true) })
    act(() => result.current.toggleReject())
    act(() => result.current.toggleApprove())
    expect(result.current).toMatchObject({ rejectEnabled: false, approveEnabled: false })
  })

  it('confirmEnableReject moves reject above an enabled approve, and dismisses the warning', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => {
      result.current.setApproveEnabled(true)
      result.current.setApproveThreshold(40)
      result.current.setRejectThreshold(30)
      result.current.toggleReject()
    })
    act(() => result.current.confirmEnableReject())
    expect(result.current).toMatchObject({ rejectEnabled: true, rejectThreshold: 41, showRejectWarning: false })
  })

  it('confirmEnableApprove moves approve below an enabled reject, and leaves it alone otherwise', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => {
      result.current.setRejectEnabled(true)
      result.current.setRejectThreshold(50)
      result.current.setApproveThreshold(60)
    })
    act(() => result.current.confirmEnableApprove())
    expect(result.current).toMatchObject({ approveEnabled: true, approveThreshold: 49 })

    const other = renderHook(() => useScannerFormState())
    act(() => other.result.current.setApproveThreshold(60))
    act(() => other.result.current.confirmEnableApprove())
    expect(other.result.current.approveThreshold).toBe(60)
  })

  it('confirmEnableSuspend raises the threshold above freeze/silence when too low', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => {
      result.current.setFreezeEnabled(true)
      result.current.setFreezeThreshold(85)
      result.current.setSuspendThreshold(50)
    })
    act(() => result.current.confirmEnableSuspend())
    expect(result.current.suspendThreshold).toBeGreaterThan(85)
  })
})
