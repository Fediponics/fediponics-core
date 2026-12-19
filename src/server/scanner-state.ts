import { getOrCreateScannerConfig, getInstanceById, getInstanceSetting, countOrphanTokensForInstance, isTokenInUseByAnyFeature, tokenKeepersForInstance, tokensSignedInOnSeveralBrowsers, tokenSignedInOnSeveralBrowsers, getScannerPreferredTokenId } from './db/index.js'
import { getAppSetting } from './db/app-settings.js'
import { broadcastConfig } from './scanner-sse.js'
import { getScannerEntitlements, applyCustomListEntitlement, effectiveIntervalMinutes } from './entitlements-hooks.js'
import type { InstanceScannerState } from './scanner-types.js'
import { RECENT_RUNS_LIMIT, type RecentScanRun } from '../shared/scanner-run-history.js'

const instanceStates = new Map<string, InstanceScannerState>()

export function getState(instanceId: string): InstanceScannerState {
  if (!instanceStates.has(instanceId)) {
    instanceStates.set(instanceId, {
      timer: null,
      lastRunAt: null,
      lastRunAccountsChecked: 0,
      lastRunError: null,
      lastRunErrorAt: null,
      recentRuns: [],
      isScanning: false,
      isDryRunning: false,
      rateLimitedUntil: null,
      scopeErrorStreak: 0,
    })
  }
  return instanceStates.get(instanceId)!
}

export function getScannerState(instanceId: string) {
  const state = instanceStates.get(instanceId)
  return {
    isScanning: state?.isScanning ?? false,
    isDryRunning: state?.isDryRunning ?? false,
    lastRunAt: state?.lastRunAt ?? null,
    lastRunAccountsChecked: state?.lastRunAccountsChecked ?? 0,
    lastRunError: state?.lastRunError ?? null,
    rateLimitedUntil: state?.rateLimitedUntil ?? null,
  }
}

export function setRunError(state: InstanceScannerState, message: string | null): void {
  state.lastRunError = message
  state.lastRunErrorAt = message ? new Date() : null
}

export function recordRecentRun(state: InstanceScannerState, run: Omit<RecentScanRun, 'at'>): void {
  state.recentRuns.unshift({ at: new Date().toISOString(), ...run })
  if (state.recentRuns.length > RECENT_RUNS_LIMIT) state.recentRuns.length = RECENT_RUNS_LIMIT
}

export function clearScannerError(instanceId: string): void {
  const state = instanceStates.get(instanceId)
  if (state) setRunError(state, null)
}

export function buildScannerStatePayload(instanceId: string) {
  const rawConfig = getOrCreateScannerConfig(instanceId)
  const entitlements = getScannerEntitlements(instanceId)
  // Strip stale custom content the same way scoring does, so the UI doesn't
  // show it as still configured while the scanner scores with defaults.
  const config = applyCustomListEntitlement(rawConfig, entitlements)
  const state = getState(instanceId)
  const orphan_token_count = config.ephemeral_token_mode ? countOrphanTokensForInstance(instanceId) : 0
  const instance = getInstanceById(instanceId)
  const instanceUrl = instance?.instance_url
  const ip_reputation_vendor = (instanceUrl ? getInstanceSetting(instanceUrl, 'ip_reputation_vendor') : null) === 'abuseipdb' ? 'abuseipdb' : 'ipqs'
  const ipqs_enabled = instanceUrl ? getInstanceSetting(instanceUrl, 'ipqs_enabled') !== '0' : true
  const abuseipdb_enabled = instanceUrl ? getInstanceSetting(instanceUrl, 'abuseipdb_enabled') !== '0' : true
  const sfs_region = (instanceUrl ? getInstanceSetting(instanceUrl, 'sfs_region') : null) === 'eu' ? 'eu' : 'global'
  // Report the effective interval, not the raw stored one — a value saved
  // under a higher tier can be below the current plan's floor after a
  // downgrade (startScanner() already clamps this for real scheduling; the
  // API/UI need to agree with what actually runs). Resaving any field
  // resubmits this corrected value, which now clears applyIntInRange's
  // floor check and self-heals the stored row.
  return {
    _type: 'scanner_state' as const,
    ...config,
    interval_minutes: effectiveIntervalMinutes(config, entitlements),
    is_scanning: state.isScanning,
    is_dry_running: state.isDryRunning,
    last_run_at: state.lastRunAt?.toISOString() ?? (config.last_run_at != null ? new Date(config.last_run_at * 1000).toISOString() : null),
    last_run_accounts_checked: state.lastRunAccountsChecked,
    last_run_error: state.lastRunError,
    last_run_error_at: state.lastRunErrorAt?.toISOString() ?? null,
    recent_runs: state.recentRuns,
    rate_limited_until: state.rateLimitedUntil?.toISOString() ?? null,
    orphan_token_count,
    ip_reputation_vendor,
    ipqs_enabled,
    abuseipdb_enabled,
    sfs_region,
    // Lets open tabs reload the account picker when the scanner's account changes.
    scanner_token_id: getScannerPreferredTokenId(instanceId),
  }
}

// Per-recipient (see scanner-sse.ts's enrichForClient), so each connected
// tab gets token_will_be_deleted_on_logout for its OWN token. The single
// entry point every call site should use instead of assembling
// broadcastConfig(instanceId, buildScannerStatePayload(instanceId), ...)
// by hand — that pattern used to also re-fetch the scanner config a second
// time inside tokenFateEnricher; building the payload once here and handing
// its ephemeral_token_mode down avoids that.
export function broadcastState(instanceId: string): void {
  const payload = buildScannerStatePayload(instanceId)
  broadcastConfig(instanceId, payload, tokenFateEnricher(instanceId, payload.ephemeral_token_mode))
}

// Whether /auth/logout would delete the token: always in ephemeral mode, else
// only when no feature uses it and no other device is signed in with it.
export function willDeleteTokenOnLogout(instanceId: string, tokenId: string): boolean {
  return getOrCreateScannerConfig(instanceId).ephemeral_token_mode
    || (!isTokenInUseByAnyFeature(instanceId, tokenId) && !tokenSignedInOnSeveralBrowsers(tokenId))
}

const OTHER_DEVICE_LABEL = 'another device you are signed in on'

// For a single known session's own response (initial SSE write, GET
// /config, a POST /config's own JSON reply).
export function withTokenFate(payload: ReturnType<typeof buildScannerStatePayload>, instanceId: string, tokenId: string) {
  return { ...payload, ...tokenFateEnricher(instanceId, payload.ephemeral_token_mode)(tokenId) }
}

// For broadcastConfig's enrichForClient: each connected client supplies its
// own token id, so one broadcast is correct for every open tab. Takes
// ephemeralTokenMode from the caller (already known from the payload being
// broadcast) rather than re-querying it. The protected-token-id lookup is
// deferred to the first client's enrichment call rather than done here, so
// it happens once per broadcast (not once per client) while still running
// inside broadcastConfig's own try/catch — this function itself must stay
// DB-free so a query failure can't escape before broadcastConfig is entered.
// token_kept_for names the features keeping the token, for the Sign out tooltip.
function tokenFateEnricher(instanceId: string, ephemeralTokenMode: boolean) {
  let keepers: Map<string, string[]> | null = null
  let onSeveralBrowsers: Set<string> | null = null
  return (tokenId: string) => {
    if (ephemeralTokenMode) return { token_will_be_deleted_on_logout: true, token_kept_for: [] as string[] }
    keepers ??= tokenKeepersForInstance(instanceId)
    onSeveralBrowsers ??= tokensSignedInOnSeveralBrowsers(instanceId)
    const keptFor = [...keepers.get(tokenId) ?? [], ...onSeveralBrowsers.has(tokenId) ? [OTHER_DEVICE_LABEL] : []]
    return { token_will_be_deleted_on_logout: keptFor.length === 0, token_kept_for: keptFor }
  }
}

export function isScannerGloballyDisabled(): boolean {
  return getAppSetting('bot_scanner_disabled') === 'true'
}
