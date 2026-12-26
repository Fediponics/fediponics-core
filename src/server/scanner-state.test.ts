import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MISC_SIGNALS } from '../shared/scanner-signal-configs.js'

process.env.DB_PATH = ':memory:'

async function loadModules() {
  vi.resetModules()
  const db = await import('./db/index.js')
  const appSettings = await import('./db/app-settings.js')
  const state = await import('./scanner-state.js')
  return { db, appSettings, state }
}

describe('scanner-state', () => {
  let mods: Awaited<ReturnType<typeof loadModules>>
  let instanceId: string

  beforeEach(async () => {
    mods = await loadModules()
    const r = globalThis.crypto.randomUUID();
    mods.db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(r, 'https://state.test', 'cid', 'csec')
    instanceId = r
  })

  describe('getState / getScannerState', () => {
    it('creates default in-memory state on first access', () => {
      const s = mods.state.getState(instanceId)
      expect(s).toEqual({
        timer: null, lastRunAt: null, lastRunAccountsChecked: 0,
        lastRunError: null, lastRunErrorAt: null, recentRuns: [], isScanning: false, isDryRunning: false, rateLimitedUntil: null,
        scopeErrorStreak: 0,
      })
    })

    it('returns the same object on subsequent calls (persists mutations)', () => {
      const first = mods.state.getState(instanceId)
      first.isScanning = true
      const second = mods.state.getState(instanceId)
      expect(second.isScanning).toBe(true)
      expect(second).toBe(first)
    })

    it('getScannerState reflects mutated in-memory state', () => {
      const s = mods.state.getState(instanceId)
      s.isScanning = true
      s.lastRunAccountsChecked = 42
      s.lastRunError = 'boom'
      expect(mods.state.getScannerState(instanceId)).toEqual({
        isScanning: true, isDryRunning: false, lastRunAt: null,
        lastRunAccountsChecked: 42, lastRunError: 'boom', rateLimitedUntil: null,
      })
    })

    it('getScannerState returns defaults for an instance with no state yet', () => {
      expect(mods.state.getScannerState('999999')).toEqual({
        isScanning: false, isDryRunning: false, lastRunAt: null,
        lastRunAccountsChecked: 0, lastRunError: null, rateLimitedUntil: null,
      })
    })
  })

  describe('clearScannerError', () => {
    it('clears an existing error', () => {
      const s = mods.state.getState(instanceId)
      s.lastRunError = 'oops'
      mods.state.clearScannerError(instanceId)
      expect(mods.state.getState(instanceId).lastRunError).toBeNull()
    })

    it('is a no-op for an instance with no state yet', () => {
      expect(() => mods.state.clearScannerError('999999')).not.toThrow()
    })

    it('clears the error time with the error', () => {
      const s = mods.state.getState(instanceId)
      mods.state.setRunError(s, 'oops')
      mods.state.clearScannerError(instanceId)
      expect(s.lastRunErrorAt).toBeNull()
    })
  })

  describe('setRunError', () => {
    it('stamps the error time, separate from lastRunAt', () => {
      const s = mods.state.getState(instanceId)
      s.lastRunAt = new Date('2026-12-19T08:13:00Z')
      mods.state.setRunError(s, 'timed out')
      expect(s.lastRunError).toBe('timed out')
      expect(s.lastRunErrorAt).toBeInstanceOf(Date)
      const payload = mods.state.buildScannerStatePayload(instanceId)
      expect(payload.last_run_error_at).toBe(s.lastRunErrorAt!.toISOString())
      expect(payload.last_run_at).toBe('2026-12-19T08:13:00.000Z')
    })

    it('reports null in the payload when there is no error', () => {
      expect(mods.state.buildScannerStatePayload(instanceId).last_run_error_at).toBeNull()
    })
  })

  describe('recordRecentRun', () => {
    const run = { kind: 'recent' as const, trigger: 'interval' as const, ok: true, checked: 5, actioned: 0, error: null }

    it('keeps runs newest first, stamped, and in the payload', () => {
      const s = mods.state.getState(instanceId)
      mods.state.recordRecentRun(s, run)
      mods.state.recordRecentRun(s, { ...run, ok: false, checked: 0, error: 'timed out' })
      expect(s.recentRuns.map((r) => r.error)).toEqual(['timed out', null])
      expect(Date.parse(s.recentRuns[0].at)).not.toBeNaN()
      expect(mods.state.buildScannerStatePayload(instanceId).recent_runs).toHaveLength(2)
    })

    it('caps the list at RECENT_RUNS_LIMIT, dropping the oldest', async () => {
      const { RECENT_RUNS_LIMIT } = await import('../shared/scanner-run-history.js')
      const s = mods.state.getState(instanceId)
      for (let i = 0; i < RECENT_RUNS_LIMIT + 5; i++) mods.state.recordRecentRun(s, { ...run, checked: i })
      expect(s.recentRuns).toHaveLength(RECENT_RUNS_LIMIT)
      expect(s.recentRuns[0].checked).toBe(RECENT_RUNS_LIMIT + 4)
    })
  })

  describe('buildScannerStatePayload', () => {
    it('merges the DB config with in-memory run state', () => {
      const s = mods.state.getState(instanceId)
      s.isScanning = true
      s.lastRunAccountsChecked = 7

      const payload = mods.state.buildScannerStatePayload(instanceId)
      expect(payload._type).toBe('scanner_state')
      expect(payload.is_scanning).toBe(true)
      expect(payload.last_run_accounts_checked).toBe(7)
      expect(payload.enabled).toBe(false) // default from getOrCreateScannerConfig
    })

    it('defaults ip_reputation_vendor to ipqs when no instance setting is stored', () => {
      const payload = mods.state.buildScannerStatePayload(instanceId)
      expect(payload.ip_reputation_vendor).toBe('ipqs')
      expect(payload.ipqs_enabled).toBe(true)
      expect(payload.abuseipdb_enabled).toBe(true)
    })

    it('reflects abuseipdb as the vendor when set', () => {
      mods.db.setInstanceSetting('https://state.test', 'ip_reputation_vendor', 'abuseipdb')
      const payload = mods.state.buildScannerStatePayload(instanceId)
      expect(payload.ip_reputation_vendor).toBe('abuseipdb')
    })

    it('reflects ipqs_enabled/abuseipdb_enabled disabled via instance settings', () => {
      mods.db.setInstanceSetting('https://state.test', 'ipqs_enabled', '0')
      mods.db.setInstanceSetting('https://state.test', 'abuseipdb_enabled', '0')
      const payload = mods.state.buildScannerStatePayload(instanceId)
      expect(payload.ipqs_enabled).toBe(false)
      expect(payload.abuseipdb_enabled).toBe(false)
    })

    it('includes orphan_token_count only when ephemeral_token_mode is on', () => {
      const withoutEphemeral = mods.state.buildScannerStatePayload(instanceId)
      expect(withoutEphemeral.orphan_token_count).toBe(0)

      mods.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
      const withEphemeral = mods.state.buildScannerStatePayload(instanceId)
      expect(withEphemeral.orphan_token_count).toBe(0) // no orphan tokens seeded
    })

    it('strips stored custom-list values when the caller is not entitled to them, same as scoring does', async () => {
      mods.db.updateScannerConfig(instanceId, {
        suspicious_tlds_custom: ['zzz'],
        misc_signals: { ...DEFAULT_MISC_SIGNALS, nightSignup: { enabled: true, score: 35 }, mxCustomProviders: { enabled: true, entries: [{ host: 'evil.example', score: 50 }] } },
      })
      const { setEntitlementsHook } = await import('./entitlements-hooks.js')
      setEntitlementsHook(() => ({
        scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: false, onboardingEnabled: true,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }))

      const payload = mods.state.buildScannerStatePayload(instanceId)
      expect(payload.suspicious_tlds_custom).toBeNull()
      expect(payload.misc_signals.mxCustomProviders).toEqual({ enabled: false, entries: [] })
      expect(payload.misc_signals.nightSignup).toEqual({ enabled: true, score: 35 })
      // The raw stored row is untouched — this is a read-time transform only.
      expect(mods.db.getOrCreateScannerConfig(instanceId).suspicious_tlds_custom).toEqual(['zzz'])
    })
  })

  describe('broadcastState', () => {
    it('does not throw when there are no SSE clients', () => {
      expect(() => mods.state.broadcastState(instanceId)).not.toThrow()
    })
  })

  describe('isScannerGloballyDisabled', () => {
    it('is false by default', () => {
      expect(mods.state.isScannerGloballyDisabled()).toBe(false)
    })

    it('is true once the app setting is set to "true"', () => {
      mods.appSettings.setAppSetting('bot_scanner_disabled', 'true')
      expect(mods.state.isScannerGloballyDisabled()).toBe(true)
    })
  })
})
