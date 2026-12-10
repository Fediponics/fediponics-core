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

describe('useScannerFormState — syncForm', () => {
  it('populates state from a config and leaves it clean (not dirty)', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig({ silence_threshold: 55, timezone: 'America/New_York' })

    act(() => result.current.syncForm(config))

    expect(result.current.silenceThreshold).toBe(55)
    expect(result.current.timezone).toBe('America/New_York')
    expect(result.current.computeIsDirty(config)).toBe(false)
  })

  it('falls back to defaults for null timezone and custom lists', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.syncForm(defaultConfig({ timezone: null, suspicious_tlds_custom: null })))
    expect(result.current.timezone).toBe('')
    expect(result.current.useCustomTlds).toBe(false)
  })

  it('marks custom lists as in use when the config has a custom list', () => {
    const { result } = renderHook(() => useScannerFormState())
    act(() => result.current.syncForm(defaultConfig({ suspicious_tlds_custom: ['xyz', 'top'] })))
    expect(result.current.useCustomTlds).toBe(true)
    expect(result.current.tldListText).toBe('xyz top')
  })
})

describe('useScannerFormState — computeIsDirty', () => {
  it('is dirty after a threshold changes', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig()
    act(() => result.current.syncForm(config))
    act(() => result.current.setSilenceThreshold(60))
    expect(result.current.computeIsDirty(config)).toBe(true)
  })

  it('ignores custom list text edits when the custom list toggle is off', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig()
    act(() => result.current.syncForm(config))
    act(() => result.current.setTldListText('totally different text'))
    expect(result.current.computeIsDirty(config)).toBe(false)
  })

  it('is dirty when custom list text changes while the toggle is on', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig({ suspicious_tlds_custom: ['xyz'] })
    act(() => result.current.syncForm(config))
    act(() => result.current.setTldListText('xyz top'))
    expect(result.current.computeIsDirty(config)).toBe(true)
  })

  it('is not dirty when an action message is set back to the built-in default text', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig({ silence_action_message: null })
    act(() => result.current.syncForm(config))
    const defaultText = result.current.silenceActionMessage
    act(() => result.current.setSilenceActionMessage('something custom'))
    expect(result.current.computeIsDirty(config)).toBe(true)
    act(() => result.current.setSilenceActionMessage(defaultText))
    expect(result.current.computeIsDirty(config)).toBe(false)
  })

  it('is dirty when a signal config sub-object changes', () => {
    const { result } = renderHook(() => useScannerFormState())
    const config = defaultConfig()
    act(() => result.current.syncForm(config))
    act(() => result.current.setUsernameSignals({
      ...result.current.usernameSignals,
      hex: { ...result.current.usernameSignals.hex, enabled: !result.current.usernameSignals.hex.enabled },
    }))
    expect(result.current.computeIsDirty(config)).toBe(true)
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
