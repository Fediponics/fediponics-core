import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  setEntitlementsHook, getScannerEntitlements, getScannerEntitlementsMany, applyCustomListEntitlement, clearEntitlementsCache,
  type ScannerEntitlements,
} from './entitlements-hooks.js'
import { buildPreviewConfig } from './scanner-config-patch.js'
import type { ScannerConfig } from './db/scanner-config.js'

afterEach(() => setEntitlementsHook(null))

const makeConfig = (overrides: Partial<ScannerConfig> = {}): ScannerConfig => ({
  suspicious_tlds_custom: ['xyz'],
  common_tlds_custom: null,
  payment_domains_custom: null,
  commercial_domains_custom: null,
  not_common_provider_custom: null,
  disposable_custom: null,
  known_vps_host_keywords_custom: null,
  asn_blocklist_custom: null,
  commercial_keyword_lists: [{ code: 'en', label: 'English', enabled: true, score: 12, custom: null }],
  custom_keyword_groups: [{ id: 'g1', label: 'group', enabled: true, score: 10, words: ['x'], targets: {}, wordBoundary: true }],
  misc_signals: {
    nightSignup: { enabled: true, score: 35 },
    mxCustomProviders: { enabled: true, entries: [{ host: 'evil.example', score: 50 }] },
  },
  ...overrides,
} as unknown as ScannerConfig)

describe('entitlements-hooks', () => {
  it('returns a fully permissive default when no hook is registered', () => {
    const e = getScannerEntitlements('inst-1')
    expect(e).toEqual<ScannerEntitlements>({
      scanIntervalFloorMinutes: 1,
      actionLogRetentionDays: null,
      webhookScanningEnabled: true,
      customListsEnabled: true,
      onboardingEnabled: true,
      externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    })
  })

  it('returns the registered hook\'s value', () => {
    setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: 60, actionLogRetentionDays: 7, webhookScanningEnabled: false, customListsEnabled: false, onboardingEnabled: false,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    }))
    expect(getScannerEntitlements('inst-1')).toEqual({
      scanIntervalFloorMinutes: 60, actionLogRetentionDays: 7, webhookScanningEnabled: false, customListsEnabled: false, onboardingEnabled: false,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    })
  })

  describe('getScannerEntitlementsMany', () => {
    // Taken with no hook set, so the resolvers below don't call back into themselves.
    const defaults = getScannerEntitlements('x')
    const plan = (timelineScanEnabled: boolean): ScannerEntitlements => ({ ...defaults, timelineScanEnabled })

    it('asks the batch resolver once for every cache miss, and caches the answers', () => {
      const single = vi.fn(() => plan(false))
      const batch = vi.fn((ids: string[]) => new Map(ids.map((id) => [id, plan(id === 'b')])))
      setEntitlementsHook(single, batch)
      getScannerEntitlements('a')
      const result = getScannerEntitlementsMany(['a', 'b', 'c'])
      expect(batch).toHaveBeenCalledTimes(1)
      expect(batch).toHaveBeenCalledWith(['b', 'c'])
      expect([...result.values()].map((e) => e.timelineScanEnabled)).toEqual([false, true, false])
      expect(getScannerEntitlements('b').timelineScanEnabled).toBe(true)
      expect(single).toHaveBeenCalledTimes(1)
    })

    it('falls back to the single resolver without a batch one, and to the default without either', () => {
      const single = vi.fn(() => plan(false))
      setEntitlementsHook(single)
      expect(getScannerEntitlementsMany(['a', 'b']).get('b')!.timelineScanEnabled).toBe(false)
      expect(single).toHaveBeenCalledTimes(2)
      setEntitlementsHook(null)
      expect(getScannerEntitlementsMany(['a']).get('a')!.timelineScanEnabled).toBe(true)
    })
  })

  it('can be cleared back to the permissive default', () => {
    setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: 60, actionLogRetentionDays: 7, webhookScanningEnabled: false, customListsEnabled: false, onboardingEnabled: false,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    }))
    setEntitlementsHook(null)
    expect(getScannerEntitlements('inst-1').scanIntervalFloorMinutes).toBe(1)
  })

  it('caches the resolved value per instance rather than calling the hook on every read', () => {
    let calls = 0
    setEntitlementsHook(() => {
      calls++
      return { scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true }
    })
    getScannerEntitlements('inst-1')
    getScannerEntitlements('inst-1')
    getScannerEntitlements('inst-1')
    expect(calls).toBe(1)
    // A different instance still gets its own resolver call.
    getScannerEntitlements('inst-2')
    expect(calls).toBe(2)
  })

  it('invalidates the cache when the hook is re-registered, so a new resolver takes effect immediately', () => {
    setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: 60, actionLogRetentionDays: 7, webhookScanningEnabled: false, customListsEnabled: false, onboardingEnabled: false,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    }))
    expect(getScannerEntitlements('inst-1').scanIntervalFloorMinutes).toBe(60)
    setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: 5, actionLogRetentionDays: 90, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    }))
    expect(getScannerEntitlements('inst-1').scanIntervalFloorMinutes).toBe(5)
  })

  it('clearEntitlementsCache forces the next read to call the resolver again, without needing to re-register it', () => {
    let floor = 60
    setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: floor, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    }))
    expect(getScannerEntitlements('inst-1').scanIntervalFloorMinutes).toBe(60)
    floor = 5 // simulates a subscription change the resolver will now reflect
    expect(getScannerEntitlements('inst-1').scanIntervalFloorMinutes).toBe(60) // still cached
    clearEntitlementsCache()
    expect(getScannerEntitlements('inst-1').scanIntervalFloorMinutes).toBe(5)
  })

  it('clearEntitlementsCache(instanceIds), given a list, evicts only those instances and leaves others cached', () => {
    let floors: Record<string, number> = { 'inst-a': 60, 'inst-b': 60 }
    setEntitlementsHook((id) => ({
      scanIntervalFloorMinutes: floors[id], actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    }))
    expect(getScannerEntitlements('inst-a').scanIntervalFloorMinutes).toBe(60)
    expect(getScannerEntitlements('inst-b').scanIntervalFloorMinutes).toBe(60)
    floors = { 'inst-a': 5, 'inst-b': 5 } // both would resolve differently now, but only inst-a is invalidated below

    clearEntitlementsCache(['inst-a'])

    expect(getScannerEntitlements('inst-a').scanIntervalFloorMinutes).toBe(5) // re-resolved
    expect(getScannerEntitlements('inst-b').scanIntervalFloorMinutes).toBe(60) // still the stale cached value
  })

  it('clearEntitlementsCache([]) with an empty list evicts nothing', () => {
    let floor = 60
    setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: floor, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    }))
    expect(getScannerEntitlements('inst-1').scanIntervalFloorMinutes).toBe(60)
    floor = 5
    clearEntitlementsCache([])
    expect(getScannerEntitlements('inst-1').scanIntervalFloorMinutes).toBe(60) // still cached — nothing was evicted
  })

  describe('applyCustomListEntitlement', () => {
    it('returns the config unchanged when custom lists are entitled', () => {
      const config = makeConfig()
      const entitlements: ScannerEntitlements = {
        scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }
      expect(applyCustomListEntitlement(config, entitlements)).toBe(config)
    })

    it('strips every custom-list field to null when not entitled, leaving the rest untouched', () => {
      const config = makeConfig()
      const entitlements: ScannerEntitlements = {
        scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: false, onboardingEnabled: true,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }
      const result = applyCustomListEntitlement(config, entitlements)
      expect(result.suspicious_tlds_custom).toBeNull()
      expect(result.common_tlds_custom).toBeNull()
      expect(result.payment_domains_custom).toBeNull()
      expect(result.commercial_domains_custom).toBeNull()
      expect(result.not_common_provider_custom).toBeNull()
      expect(result.disposable_custom).toBeNull()
      expect(result.known_vps_host_keywords_custom).toBeNull()
      expect(result.asn_blocklist_custom).toBeNull()
      expect(result.custom_keyword_groups).toBeNull()
    })

    it('restricts commercial_keyword_lists to built-in languages with default words, rather than nulling it entirely', () => {
      const config = makeConfig({
        commercial_keyword_lists: [
          { code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] }, // built-in, overridden
          { code: 'my-lang', label: 'Made Up', enabled: true, score: 12, custom: ['foo'] }, // not built-in
        ],
      })
      const entitlements: ScannerEntitlements = {
        scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: false, onboardingEnabled: true,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }
      const result = applyCustomListEntitlement(config, entitlements)
      expect(result.commercial_keyword_lists).toEqual([
        { code: 'en', label: 'English', enabled: true, score: 12, custom: null },
      ])
    })

    it('composed with buildPreviewConfig, restricts an ungated preview to safe custom-list content', () => {
      // buildPreviewConfig has no entitlement awareness on its own.
      const baseConfig = makeConfig({
        silence_threshold: 50, freeze_threshold: 70, suspend_threshold: 90,
        silence_enabled: false, freeze_enabled: false, suspend_enabled: false,
      } as Partial<ScannerConfig>)
      const previewBody = {
        suspicious_tlds_custom: ['evil-tld'],
        commercial_keyword_lists: [
          { code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] },
          { code: 'my-lang', label: 'Made Up', enabled: true, score: 12, custom: ['foo'] },
        ],
        custom_keyword_groups: [{ id: 'g2', label: 'sneaky', enabled: true, score: 20, words: ['spam'], targets: {} }],
      }
      const previewConfig = buildPreviewConfig(previewBody, baseConfig)
      if ('error' in previewConfig) throw new Error('unexpected validation error')
      // Sanity check: the unrestricted merge carries ungated content through.
      expect(previewConfig.suspicious_tlds_custom).toEqual(['evil-tld'])

      const entitlements: ScannerEntitlements = {
        scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: false, onboardingEnabled: true,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }
      const restricted = applyCustomListEntitlement(previewConfig, entitlements)
      expect(restricted.suspicious_tlds_custom).toBeNull()
      expect(restricted.custom_keyword_groups).toBeNull()
      expect(restricted.commercial_keyword_lists).toEqual([
        { code: 'en', label: 'English', enabled: true, score: 12, custom: null },
      ])
    })

    it('strips misc_signals.mxCustomProviders to its default when not entitled, leaving other misc_signals untouched', () => {
      const config = makeConfig()
      const entitlements: ScannerEntitlements = {
        scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: false, onboardingEnabled: true,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }
      const result = applyCustomListEntitlement(config, entitlements)
      expect(result.misc_signals.mxCustomProviders).toEqual({ enabled: false, entries: [] })
      expect(result.misc_signals.nightSignup).toEqual({ enabled: true, score: 35 })
    })
  })
})
