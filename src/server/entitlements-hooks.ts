import type { ScannerConfig } from './db/scanner-config.js'
import { DEFAULT_MISC_SIGNALS } from '../shared/scanner-signal-configs.js'
import { ALL_CUSTOM_LIST_FIELDS, restrictToBuiltInCommercialKeywordLists } from './scanner-config-patch.js'

// Generic extension seam for plan-based entitlements the scanner needs to
// enforce internally (interval floor, action-log retention, webhook-scan
// permission, custom-list permission) — code that doesn't receive
// CoreAppHooks (scanner.ts, scanner-routes.ts, the inline webhook receiver
// in create-app.ts). A deployment registers a resolver at boot; self-hosted/
// OSS registers nothing and gets the fully permissive default below.

export interface ScannerEntitlements {
  scanIntervalFloorMinutes: number
  // null = no limit (self-hosted default).
  actionLogRetentionDays: number | null
  webhookScanningEnabled: boolean
  customListsEnabled: boolean
  // Whether the account.created webhook may enqueue an onboarding send. The
  // /api/onboarding/* routes are already blocked by subscription-gate.ts
  // when this is false, but the inline webhook receiver in create-app.ts
  // doesn't go through that gate, so it needs its own check.
  onboardingEnabled: boolean
  // Whether POST /bot-scanner/run may start a scan. That route authenticates
  // with a Mastodon token rather than a session, so it never passes through
  // any /api gate a deployment applies — without this it would keep serving
  // on-demand scans that gate would otherwise refuse.
  externalScanApiEnabled: boolean
  // Whether the scheduled scanner may run. False pauses it without turning
  // it off, so it picks up again by itself when this becomes true.
  scheduledScanningEnabled: boolean
  // Whether notify() may dispatch to the instance's channels. Sends happen
  // off the scanner and webhook paths, which never pass the /api gate.
  notificationsEnabled: boolean
  // Whether timeline scan may stream. Like the scheduled scanner, false
  // pauses it without turning it off.
  timelineScanEnabled: boolean
}

const DEFAULT_SCANNER_ENTITLEMENTS: ScannerEntitlements = {
  scanIntervalFloorMinutes: 1,
  actionLogRetentionDays: null,
  webhookScanningEnabled: true,
  customListsEnabled: true,
  onboardingEnabled: true,
  externalScanApiEnabled: true,
  scheduledScanningEnabled: true,
  notificationsEnabled: true,
  timelineScanEnabled: true,
}

let resolver: ((instanceId: string) => ScannerEntitlements) | null = null
// Optional: answers for many instances in one go, for views that list them.
let batchResolver: ((instanceIds: string[]) => Map<string, ScannerEntitlements>) | null = null

// Collapses redundant per-instance lookups (a scan cycle calls this 3+
// times) into the sqlite resolver. Sized above the Scanner Health dashboard's
// 10s poll interval, not just a single scan/webhook burst, so the cache
// actually hits on every poll tick. Real subscription changes don't expire
// this on their own; they must call clearEntitlementsCache() (see
// subscriptions.ts). 15s just bounds the damage if one is ever missed.
const CACHE_TTL_MS = 15_000
const cache = new Map<string, { value: ScannerEntitlements; expiresAt: number }>()

// The batch resolver must agree with the single one; clearing the single one clears both.
export function setEntitlementsHook(
  fn: ((instanceId: string) => ScannerEntitlements) | null,
  batch: ((instanceIds: string[]) => Map<string, ScannerEntitlements>) | null = null,
): void {
  resolver = fn
  batchResolver = fn ? batch : null
  cache.clear()
}

// Call whenever a subscription's status/plan_tier actually changes (webhook
// or admin override); CACHE_TTL_MS won't expire it promptly on its own.
// Pass the affected instanceId(s) (see getInstanceIdsForOrganization) to
// evict only those tenants, not every cached entry. Omit to clear
// everything (setEntitlementsHook does this since a new resolver
// invalidates all entries regardless of instance).
export function clearEntitlementsCache(instanceIds?: readonly string[]): void {
  if (instanceIds === undefined) {
    cache.clear()
    return
  }
  for (const id of instanceIds) cache.delete(id)
}

export function getScannerEntitlements(instanceId: string): ScannerEntitlements {
  if (!resolver) return DEFAULT_SCANNER_ENTITLEMENTS
  const now = Date.now()
  const cached = cache.get(instanceId)
  if (cached && cached.expiresAt > now) return cached.value
  const value = resolver(instanceId)
  cache.set(instanceId, { value, expiresAt: now + CACHE_TTL_MS })
  return value
}

// getScannerEntitlements for many instances: cache hits as usual, and the misses
// in one batch call when the deployment provides one.
export function getScannerEntitlementsMany(instanceIds: string[]): Map<string, ScannerEntitlements> {
  const result = new Map<string, ScannerEntitlements>()
  if (!resolver) {
    for (const id of instanceIds) result.set(id, DEFAULT_SCANNER_ENTITLEMENTS)
    return result
  }
  const now = Date.now()
  const misses: string[] = []
  for (const id of instanceIds) {
    const cached = cache.get(id)
    if (cached && cached.expiresAt > now) result.set(id, cached.value)
    else misses.push(id)
  }
  if (misses.length === 0) return result
  const fetched = batchResolver ? batchResolver(misses) : new Map(misses.map((id) => [id, resolver!(id)]))
  for (const id of misses) {
    const value = fetched.get(id) ?? resolver(id)
    cache.set(id, { value, expiresAt: now + CACHE_TTL_MS })
    result.set(id, value)
  }
  return result
}

// Strips custom keyword/list overrides from a config when the caller's plan
// doesn't include them, so scoring falls back to system defaults regardless
// of what's stored — correct even against a config saved before a downgrade.
export function applyCustomListEntitlement(config: ScannerConfig, entitlements: ScannerEntitlements): ScannerConfig {
  if (entitlements.customListsEnabled) return config
  const stripped = { ...config } as Record<string, unknown>
  for (const key of ALL_CUSTOM_LIST_FIELDS) stripped[key] = null
  return {
    ...stripped,
    // Same custom-list category as the fields above (an admin-authored
    // scored host list), but nested inside misc_signals rather than its
    // own top-level column, so it isn't in ALL_CUSTOM_LIST_FIELDS.
    misc_signals: { ...config.misc_signals, mxCustomProviders: DEFAULT_MISC_SIGNALS.mxCustomProviders },
    // Not all-or-nothing: built-in lists stay on/off/score-adjustable, only
    // custom overrides (or caller-added languages) are gated. See restrictToBuiltInCommercialKeywordLists.
    commercial_keyword_lists: restrictToBuiltInCommercialKeywordLists(config.commercial_keyword_lists),
  } as ScannerConfig
}

// Shorthand for applyCustomListEntitlement(config, getScannerEntitlements(instanceId)).
export function getEntitledScoringConfig(instanceId: string, config: ScannerConfig): ScannerConfig {
  return applyCustomListEntitlement(config, getScannerEntitlements(instanceId))
}

// Clamps a stored interval to the plan floor (e.g. after a downgrade).
// startScanner, buildScannerStatePayload, and POST /config's response must all agree on this.
export function effectiveIntervalMinutes(config: ScannerConfig, entitlements: ScannerEntitlements): number {
  return Math.max(config.interval_minutes, entitlements.scanIntervalFloorMinutes)
}
