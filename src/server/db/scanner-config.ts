import * as Sentry from '@sentry/node'
import db from './client.js'
import { safeJsonParse, isStringArray } from './json-helpers.js'
import type { CommercialKeywordListConfig, CustomKeywordGroupConfig } from '../../shared/scanner-defaults.js'
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig, IpqsEmailSignalsConfig, IpqsIpSignalsConfig, MiscSignalsConfig } from '../../shared/scanner-signal-configs.js'
import {
  DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS,
  DEFAULT_IPQS_EMAIL_SIGNALS, DEFAULT_IPQS_IP_SIGNALS, DEFAULT_MISC_SIGNALS,
  sanitizeIpqsEmailSignals, sanitizeIpqsIpSignals, sanitizeMiscSignals, readSignalGroup,
} from '../../shared/scanner-signal-configs.js'
import { SCANNER_CONFIG_DEFAULTS as D, MAX_ACCOUNT_AGE_DAYS_LIMIT, type ScannerConfigDefaultKey } from './scanner-config-defaults.js'
import { getScannerEntitlements } from '../entitlements-hooks.js'
import { LEGACY_SIGNAL_BASELINE } from '../../shared/legacy-signal-baseline.js'
import { nowUnix } from './time.js'

export interface ScannerConfig {
  enabled: boolean
  interval_minutes: number
  silence_threshold: number
  silence_enabled: boolean
  freeze_threshold: number
  freeze_enabled: boolean
  suspend_threshold: number
  suspend_enabled: boolean
  reject_threshold: number
  reject_enabled: boolean
  approve_threshold: number
  approve_enabled: boolean
  max_account_age_days: number
  last_run_at: number | null
  last_listed_at: number | null  // when the last real run took its account listing
  timezone: string | null
  suspicious_tlds_custom: string[] | null
  not_common_provider_custom: string[] | null
  disposable_custom: string[] | null
  known_vps_host_keywords_custom: string[] | null
  asn_blocklist_custom: string[] | null
  common_tlds_custom: string[] | null
  payment_domains_custom: string[] | null
  commercial_domains_custom: string[] | null
  commercial_keyword_lists: CommercialKeywordListConfig[] | null
  custom_keyword_groups: CustomKeywordGroupConfig[] | null
  interval_enabled: boolean
  ipqs_email_signals: IpqsEmailSignalsConfig
  ipqs_ip_signals: IpqsIpSignalsConfig
  misc_signals: MiscSignalsConfig
  username_signals: UsernameSignalsConfig
  email_signals: EmailSignalsConfig
  account_signals: AccountSignalsConfig
  activity_signals: ActivitySignalsConfig
  post_signals: PostSignalsConfig
  ip_signals: IpSignalsConfig
  last_run_checked: number | null
  last_run_actioned: number | null
  last_run_ipqs_api_calls: number | null
  last_run_ipqs_cache_hits: number | null
  last_run_ipqs_error: string | null
  last_run_service_errors: string[] | null
  last_run_warnings: string[] | null
  public_scanner_profile: boolean
  ephemeral_token_mode: boolean
  silence_action_message: string | null
  freeze_action_message: string | null
  suspend_action_message: string | null
}

export function clearScanAlerts(instanceId: string): void {
  db.prepare('UPDATE bot_scanner_config SET last_run_ipqs_error = NULL, last_run_service_errors = NULL, last_run_warnings = NULL WHERE instance_id = ?').run(instanceId)
}

// `listedAt` (when given) is when the run took its account listing.
export function touchScannerLastRunAt(instanceId: string, listedAt?: number): void {
  db.prepare('UPDATE bot_scanner_config SET last_run_at = ?, last_listed_at = COALESCE(?, last_listed_at) WHERE instance_id = ?')
    .run(nowUnix(), listedAt ?? null, instanceId)
}

// Updates only last_run_warnings, leaving summary stats intact. Used when
// a cycle is deferred and never ran, so the banner updates without
// zeroing the previous real run's numbers. Cleared by the next saveScanResult.
export function setScannerLastRunWarnings(instanceId: string, warnings: string[]): void {
  db.prepare('UPDATE bot_scanner_config SET last_run_warnings = ? WHERE instance_id = ?')
    .run(warnings.length > 0 ? JSON.stringify(warnings) : null, instanceId)
}

export function saveScanResult(instanceId: string, result: {
  checked: number; actioned: number; ipqs_api_calls: number
  ipqs_cache_hits: number; ipqs_error?: string; service_errors?: string[]; warnings?: string[]
}): void {
  db.prepare(
    `UPDATE bot_scanner_config SET last_run_checked = ?, last_run_actioned = ?,
     last_run_ipqs_api_calls = ?, last_run_ipqs_cache_hits = ?,
     last_run_ipqs_error = ?, last_run_service_errors = ?, last_run_warnings = ? WHERE instance_id = ?`
  ).run(
    result.checked, result.actioned, result.ipqs_api_calls, result.ipqs_cache_hits,
    result.ipqs_error ?? null,
    result.service_errors ? JSON.stringify(result.service_errors) : null,
    result.warnings && result.warnings.length > 0 ? JSON.stringify(result.warnings) : null,
    instanceId,
  )
}

export function recordScanRun(instanceId: string, stats: {
  checked: number
  actioned: number
  silenced: number
  frozen: number
  suspended: number
  rejected: number
  // Not counted in `actioned`, which is negative actions only.
  approved: number
  ipqs_api_calls: number
  ipqs_cache_hits: number
}, timezone: string | null): void {
  const date = timezone
    ? new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date())
    : new Date().toISOString().slice(0, 10)
  db.prepare(`
    INSERT INTO scanner_daily_stats
      (instance_id, date, runs, accounts_checked, accounts_actioned, accounts_silenced, accounts_frozen, accounts_suspended,
       accounts_rejected, accounts_approved, ipqs_api_calls, ipqs_cache_hits)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (instance_id, date) DO UPDATE SET
      runs               = runs               + 1,
      accounts_checked   = accounts_checked   + excluded.accounts_checked,
      accounts_actioned  = accounts_actioned  + excluded.accounts_actioned,
      accounts_silenced  = accounts_silenced  + excluded.accounts_silenced,
      accounts_frozen    = accounts_frozen    + excluded.accounts_frozen,
      accounts_suspended = accounts_suspended + excluded.accounts_suspended,
      accounts_rejected  = accounts_rejected  + excluded.accounts_rejected,
      accounts_approved  = accounts_approved  + excluded.accounts_approved,
      ipqs_api_calls     = ipqs_api_calls     + excluded.ipqs_api_calls,
      ipqs_cache_hits    = ipqs_cache_hits    + excluded.ipqs_cache_hits
  `).run(
    instanceId, date, stats.checked, stats.actioned, stats.silenced, stats.frozen, stats.suspended,
    stats.rejected, stats.approved, stats.ipqs_api_calls, stats.ipqs_cache_hits,
  )
}

// At an instance's first activation: an approval-mode instance starts with
// reject on, unless the setting has already been saved.
export function enableRejectIfUnsaved(instanceId: string): boolean {
  ensureScannerConfigRow(instanceId)
  const changed = db.prepare('UPDATE bot_scanner_config SET reject_enabled = 1 WHERE instance_id = ? AND reject_enabled IS NULL')
    .run(instanceId).changes === 1
  if (changed) recomputeScannerWriteIntent(instanceId)
  return changed
}

// NULL is normal ("use the default"). Any other non-integer value
// indicates corruption; flag to Sentry so the silent fallback doesn't
// hide ongoing write-path bugs.
function safeInt(val: unknown, field: string): number | null {
  if (val === null || val === undefined) return null
  if (typeof val === 'number' && Number.isInteger(val)) return val
  Sentry.captureException(new Error(`safeInt: non-integer value for field "${field}", value ${JSON.stringify(val).slice(0, 200)}`))
  return null
}

const isObjectArray = <T>(v: unknown): v is T[] => Array.isArray(v) && v.every((x) => x !== null && typeof x === 'object')
const isPlainObject = <T>(v: unknown): v is T => v !== null && typeof v === 'object' && !Array.isArray(v)

// Thresholds must be strictly ordered (silence < freeze < suspend), but
// only for ones turned ON — a disabled threshold can't block a save.
// (Disabled values are still normalized, so re-enabling later needs no repair.)
export function areEnabledThresholdsOrdered(
  silence: number, silenceOn: boolean,
  freeze: number, freezeOn: boolean,
  suspend: number, suspendOn: boolean,
): boolean {
  if (silenceOn && freezeOn && silence >= freeze) return false
  if (freezeOn && suspendOn && freeze >= suspend) return false
  if (silenceOn && !freezeOn && suspendOn && silence >= suspend) return false
  return true
}

// Returns a best-effort ordered triple.
// - Enabled values violating ordering (corrupt row) are bumped up: keep
//   silence, raise freeze above it, raise suspend above freeze.
// - Disabled values are clamped into the gap between enabled neighbors so
//   a future re-enable doesn't trigger a load-time repair.
// Strict ordering isn't always achievable (e.g. silence=99, suspend=100,
// freeze OFF) — the disabled value is then left as-is; this only surfaces
// for already-corrupt rows (Sentry-alerted separately).
export function normalizeThresholds(
  silence: number, silenceOn: boolean,
  freeze: number, freezeOn: boolean,
  suspend: number, suspendOn: boolean,
): { silence: number; freeze: number; suspend: number } {
  let s = silence, f = freeze, sp = suspend

  if (silenceOn && freezeOn && s >= f) {
    f = Math.min(100, Math.max(s + 1, D.freeze_threshold))
  }
  if (freezeOn && suspendOn && f >= sp) {
    sp = Math.min(100, Math.max(f + 1, D.suspend_threshold))
  }
  if (silenceOn && !freezeOn && suspendOn && s >= sp) {
    sp = Math.min(100, Math.max(s + 1, D.suspend_threshold))
  }

  if (!freezeOn) {
    const lower = silenceOn ? s + 1 : 1
    const upper = suspendOn ? sp - 1 : 100
    if (lower <= upper) f = Math.min(upper, Math.max(lower, f))
  }
  if (!silenceOn) {
    const upper = f - 1
    if (upper >= 1) s = Math.min(upper, Math.max(1, s))
  }
  if (!suspendOn) {
    const lower = f + 1
    if (lower <= 100) sp = Math.min(100, Math.max(lower, sp))
  }

  return { silence: s, freeze: f, suspend: sp }
}

const SIGNAL_GROUP_DEFAULTS = {
  username_signals: DEFAULT_USERNAME_SIGNALS,
  email_signals: DEFAULT_EMAIL_SIGNALS,
  account_signals: DEFAULT_ACCOUNT_SIGNALS,
  activity_signals: DEFAULT_ACTIVITY_SIGNALS,
  post_signals: DEFAULT_POST_SIGNALS,
  ip_signals: DEFAULT_IP_SIGNALS,
  ipqs_email_signals: DEFAULT_IPQS_EMAIL_SIGNALS,
  ipqs_ip_signals: DEFAULT_IPQS_IP_SIGNALS,
  misc_signals: DEFAULT_MISC_SIGNALS,
}
type SignalGroups = typeof SIGNAL_GROUP_DEFAULTS
type SignalColumn = keyof SignalGroups
const SIGNAL_COLUMNS = Object.keys(SIGNAL_GROUP_DEFAULTS) as SignalColumn[]
const SIGNAL_BASELINE_JSON = JSON.stringify(SIGNAL_GROUP_DEFAULTS)

// Keeps only the checks that are objects, so a malformed one can't reach scoring.
function keepObjectChecks(v: unknown): Record<string, unknown> {
  if (!isPlainObject<Record<string, unknown>>(v)) return {}
  return Object.fromEntries(Object.entries(v).filter(([, check]) => isPlainObject(check)))
}

// Field-level sanitize for baselines and stored groups alike: one
// shape-invalid sub-field must not wipe out its siblings.
const SIGNAL_SANITIZERS: Record<SignalColumn, (v: unknown) => object> = {
  username_signals: keepObjectChecks,
  email_signals: keepObjectChecks,
  account_signals: keepObjectChecks,
  activity_signals: keepObjectChecks,
  post_signals: keepObjectChecks,
  ip_signals: keepObjectChecks,
  ipqs_email_signals: sanitizeIpqsEmailSignals,
  ipqs_ip_signals: sanitizeIpqsIpSignals,
  misc_signals: sanitizeMiscSignals,
}

// Created with insertInstance; also called by every writer below as a
// fallback. A new row's signal baseline is today's defaults. Checks first,
// since the row nearly always exists.
export function ensureScannerConfigRow(instanceId: string): void {
  if (db.prepare('SELECT 1 FROM bot_scanner_config WHERE instance_id = ?').get(instanceId)) return
  insertScannerConfigRow(instanceId)
}

function insertScannerConfigRow(instanceId: string): void {
  db.prepare('INSERT INTO bot_scanner_config (instance_id, signal_baseline) VALUES (?, ?) ON CONFLICT (instance_id) DO NOTHING')
    .run(instanceId, SIGNAL_BASELINE_JSON)
}

// Moves the baseline to today's defaults while no signal has been saved; see
// markInstanceActivated.
export function resetSignalBaselineIfUnsaved(instanceId: string): void {
  ensureScannerConfigRow(instanceId)
  db.prepare(`UPDATE bot_scanner_config SET signal_baseline = ?
    WHERE instance_id = ? AND ${SIGNAL_COLUMNS.map((c) => `${c} IS NULL`).join(' AND ')}`)
    .run(SIGNAL_BASELINE_JSON, instanceId)
}

// A missing or corrupt baseline reads as the legacy defaults, the oldest any
// instance had, so it can't turn on a newer signal or switch off an old one.
function parseBaseline(raw: unknown): Record<string, unknown> {
  return safeJsonParse<Record<string, unknown>>(raw, isPlainObject, 'signal_baseline') ?? LEGACY_SIGNAL_BASELINE
}

// Stored over the instance's baseline; a check in neither reads as off.
function readSignalColumn(column: SignalColumn, baseline: Record<string, unknown>, stored: unknown): object {
  const sanitize = SIGNAL_SANITIZERS[column]
  return readSignalGroup(SIGNAL_GROUP_DEFAULTS[column] as object, sanitize(baseline[column]), sanitize(stored))
}

// The signal settings the instance started with, in full (later signals off).
function resolveBaseline(baseline: Record<string, unknown>): SignalGroups {
  return Object.fromEntries(SIGNAL_COLUMNS.map((column) => [column, readSignalColumn(column, baseline, null)])) as SignalGroups
}

export function getOrCreateScannerConfig(instanceId: string): ScannerConfig {
  return loadScannerConfig(instanceId).config
}

// Also returns the resolved baseline, which the public profile diffs against
// rather than today's defaults.
export function getScannerConfigWithBaseline(instanceId: string): { config: ScannerConfig; baseline: SignalGroups } {
  const { config, baseline } = loadScannerConfig(instanceId)
  return { config, baseline: resolveBaseline(baseline) }
}

function loadScannerConfig(instanceId: string): { config: ScannerConfig; baseline: Record<string, unknown> } {
  const select = () => db.prepare('SELECT * FROM bot_scanner_config WHERE instance_id = ?').get(instanceId) as Record<string, unknown> | undefined
  // One query when the row exists, which is nearly always.
  let row = select()
  if (!row) {
    insertScannerConfigRow(instanceId)
    row = select()!
  }
  const baseline = parseBaseline(row.signal_baseline)
  const rawSilence = safeInt(row.silence_threshold, 'silence_threshold') ?? D.silence_threshold
  const rawFreeze = safeInt(row.freeze_threshold, 'freeze_threshold') ?? D.freeze_threshold
  const rawSuspend = safeInt(row.suspend_threshold, 'suspend_threshold') ?? D.suspend_threshold
  const rawSilenceOn = Boolean(row.silence_enabled ?? D.silence_enabled)
  const rawFreezeOn = Boolean(row.freeze_enabled ?? D.freeze_enabled)
  const rawSuspendOn = Boolean(row.suspend_enabled ?? D.suspend_enabled)
  // Only an out-of-order ENABLED triple indicates real corruption; a
  // disabled threshold is normalized silently below.
  const repaired = normalizeThresholds(rawSilence, rawSilenceOn, rawFreeze, rawFreezeOn, rawSuspend, rawSuspendOn)
  if (!areEnabledThresholdsOrdered(rawSilence, rawSilenceOn, rawFreeze, rawFreezeOn, rawSuspend, rawSuspendOn)) {
    Sentry.captureException(new Error(
      `scanner enabled thresholds out of order for instance ${instanceId}: silence=${rawSilence}(${rawSilenceOn}), freeze=${rawFreeze}(${rawFreezeOn}), suspend=${rawSuspend}(${rawSuspendOn})`
    ))
    // Persist so future loads don't re-alert.
    const thresholdPatch: Record<string, number> = {}
    if (repaired.silence !== rawSilence) thresholdPatch.silence_threshold = repaired.silence
    if (repaired.freeze !== rawFreeze) thresholdPatch.freeze_threshold = repaired.freeze
    if (repaired.suspend !== rawSuspend) thresholdPatch.suspend_threshold = repaired.suspend
    if (Object.keys(thresholdPatch).length) {
      const fields = Object.keys(thresholdPatch).map((k) => `${k} = ?`).join(', ')
      db.prepare(`UPDATE bot_scanner_config SET ${fields} WHERE instance_id = ?`).run(...Object.values(thresholdPatch), instanceId)
    }
  }
  const config: ScannerConfig = {
    enabled: Boolean(row.enabled ?? D.enabled),
    interval_minutes: safeInt(row.interval_minutes, 'interval_minutes') ?? D.interval_minutes,
    silence_threshold: repaired.silence,
    silence_enabled: rawSilenceOn,
    freeze_threshold: repaired.freeze,
    freeze_enabled: rawFreezeOn,
    suspend_threshold: repaired.suspend,
    suspend_enabled: rawSuspendOn,
    reject_threshold: Math.min(100, Math.max(1, safeInt(row.reject_threshold, 'reject_threshold') ?? D.reject_threshold)),
    reject_enabled: Boolean(row.reject_enabled ?? D.reject_enabled),
    approve_threshold: Math.min(99, Math.max(0, safeInt(row.approve_threshold, 'approve_threshold') ?? D.approve_threshold)),
    approve_enabled: Boolean(row.approve_enabled ?? D.approve_enabled),
    max_account_age_days: Math.min(safeInt(row.max_account_age_days, 'max_account_age_days') ?? D.max_account_age_days, MAX_ACCOUNT_AGE_DAYS_LIMIT),
    last_run_at: row.last_run_at as number | null,
    last_listed_at: (row.last_listed_at ?? null) as number | null,
    timezone: row.timezone as string | null,
    suspicious_tlds_custom: safeJsonParse<string[]>(row.suspicious_tlds_custom, isStringArray, 'suspicious_tlds_custom'),
    not_common_provider_custom: safeJsonParse<string[]>(row.not_common_provider_custom, isStringArray, 'not_common_provider_custom'),
    disposable_custom: safeJsonParse<string[]>(row.disposable_custom, isStringArray, 'disposable_custom'),
    known_vps_host_keywords_custom: safeJsonParse<string[]>(row.known_vps_host_keywords_custom, isStringArray, 'known_vps_host_keywords_custom'),
    asn_blocklist_custom: safeJsonParse<string[]>(row.asn_blocklist_custom, isStringArray, 'asn_blocklist_custom'),
    common_tlds_custom: safeJsonParse<string[]>(row.common_tlds_custom, isStringArray, 'common_tlds_custom'),
    payment_domains_custom: safeJsonParse<string[]>(row.payment_domains_custom, isStringArray, 'payment_domains_custom'),
    commercial_domains_custom: safeJsonParse<string[]>(row.commercial_domains_custom, isStringArray, 'commercial_domains_custom'),
    commercial_keyword_lists: safeJsonParse<CommercialKeywordListConfig[]>(row.commercial_keyword_lists, isObjectArray, 'commercial_keyword_lists'),
    custom_keyword_groups: safeJsonParse<CustomKeywordGroupConfig[]>(row.custom_keyword_groups, isObjectArray, 'custom_keyword_groups'),
    interval_enabled: Boolean(row.interval_enabled ?? D.interval_enabled),
    ...Object.fromEntries(SIGNAL_COLUMNS.map((column) => [
      column, readSignalColumn(column, baseline, safeJsonParse<Record<string, unknown>>(row[column], isPlainObject, column)),
    ])) as SignalGroups,
    last_run_checked: row.last_run_checked as number | null ?? null,
    last_run_actioned: row.last_run_actioned as number | null ?? null,
    last_run_ipqs_api_calls: row.last_run_ipqs_api_calls as number | null ?? null,
    last_run_ipqs_cache_hits: row.last_run_ipqs_cache_hits as number | null ?? null,
    last_run_ipqs_error: row.last_run_ipqs_error as string | null ?? null,
    last_run_service_errors: safeJsonParse<string[]>(row.last_run_service_errors, isStringArray, 'last_run_service_errors'),
    last_run_warnings: safeJsonParse<string[]>(row.last_run_warnings, isStringArray, 'last_run_warnings'),
    public_scanner_profile: Boolean(row.public_scanner_profile),
    ephemeral_token_mode: Boolean(row.ephemeral_token_mode ?? D.ephemeral_token_mode),
    silence_action_message: (row.silence_action_message as string | null) ?? null,
    freeze_action_message: (row.freeze_action_message as string | null) ?? null,
    suspend_action_message: (row.suspend_action_message as string | null) ?? null,
  }
  return { config, baseline }
}

// Scalar fields that can be NULL in the DB to mean "use the code default"
type NullableScalar = boolean | number | null

type ScannerConfigPatch = Partial<
  { [K in ScannerConfigDefaultKey]: NullableScalar } &
  Pick<ScannerConfig, 'timezone' | 'suspicious_tlds_custom' | 'not_common_provider_custom' | 'common_tlds_custom' | 'payment_domains_custom' |
    'commercial_domains_custom' | 'known_vps_host_keywords_custom' | 'asn_blocklist_custom' | 'commercial_keyword_lists' | 'custom_keyword_groups' |
    'silence_action_message' | 'freeze_action_message' | 'suspend_action_message'> &
  // Merged into the stored group check by check (see updateScannerConfig).
  { [K in SignalColumn]: Partial<SignalGroups[K]> } &
  // INTEGER NOT NULL columns — must be `boolean` so stored()/applyBool
  // can't write NULL and violate the constraint.
  { public_scanner_profile: boolean; ephemeral_token_mode: boolean }
>

// Signal groups merge into what's stored, check by check, so a save stores
// only the checks it names. Any check never saved keeps reading through to
// the baseline, which is what lets a signal added later be told apart from
// one an admin switched off.
export function updateScannerConfig(instanceId: string, patch: ScannerConfigPatch): void {
  ensureScannerConfigRow(instanceId)
  const entries = Object.entries(patch)
  if (!entries.length) return
  const signalKeys = entries.map(([k]) => k).filter((k) => k in SIGNAL_GROUP_DEFAULTS)
  const storedGroups = signalKeys.length > 0
    ? db.prepare(`SELECT ${signalKeys.join(', ')} FROM bot_scanner_config WHERE instance_id = ?`).get(instanceId) as Record<string, unknown>
    : {}
  const fields = entries.map(([k]) => `${k} = ?`).join(', ')
  const values = entries.map(([k, v]) => {
    if (v === null) return null
    if (k in SIGNAL_GROUP_DEFAULTS) {
      return JSON.stringify({ ...(safeJsonParse<Record<string, unknown>>(storedGroups[k], isPlainObject, k) ?? {}), ...(v as object) })
    }
    if (typeof v === 'boolean') return v ? 1 : 0
    if (typeof v === 'object') return JSON.stringify(v)
    return v
  })
  db.prepare(`UPDATE bot_scanner_config SET ${fields} WHERE instance_id = ?`).run(...values, instanceId)
  // Keep write-intent flags in sync automatically; cheap when the patch
  // doesn't touch the relevant columns (skipped entirely).
  if (patchAffectsWriteIntent(patch as Record<string, unknown>)) {
    recomputeScannerWriteIntent(instanceId)
  }
}

// The per-scope write requirements of currently-enabled features (admin:write
// for the bot scanner, write:statuses for onboarding). `ephemeral_token_mode`
// lets /auth/callback suppress auto-elevate, since ephemeral scanning uses a
// BYO token, not the stored session.
export function getScannerUserIntent(instanceId: string): {
  scanner_needs_admin_write: boolean
  scanner_needs_write_statuses: boolean
  ephemeral_token_mode: boolean
} {
  const row = db
    .prepare('SELECT scanner_needs_admin_write, scanner_needs_write_statuses, ephemeral_token_mode FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as {
      scanner_needs_admin_write: number
      scanner_needs_write_statuses: number
      ephemeral_token_mode: number
    } | undefined
  return {
    scanner_needs_admin_write: Boolean(row?.scanner_needs_admin_write),
    scanner_needs_write_statuses: Boolean(row?.scanner_needs_write_statuses),
    ephemeral_token_mode: Boolean(row?.ephemeral_token_mode),
  }
}

// True when onboarding's master toggle is on AND at least one post is
// enabled. Onboarding lives in its own tables, so this is queried
// directly rather than through the ScannerConfig patch mechanism.
function hasEnabledOnboardingPosts(instanceId: string): boolean {
  return db.prepare(`
    SELECT 1 FROM onboarding_posts op
    JOIN onboarding_config oc ON oc.instance_id = op.instance_id
    WHERE op.instance_id = ? AND op.enabled = 1 AND op.is_draft = 0 AND oc.enabled = 1
    LIMIT 1
  `).get(instanceId) !== undefined
}

// Recomputes the two write-intent flags. Reads via
// getOrCreateScannerConfig so NULL columns resolve to code defaults — a
// raw read would miss a default-true flag like silence_enabled. Called
// from updateScannerConfig and directly from onboarding-posts routes on a
// post's `enabled` change (invisible to the patch-based trigger).
export function recomputeScannerWriteIntent(instanceId: string): void {
  const c = getOrCreateScannerConfig(instanceId)
  const needsAdminWrite = Boolean(c.silence_enabled || c.freeze_enabled || c.suspend_enabled || c.reject_enabled || c.approve_enabled)
  const needsWriteStatuses = hasEnabledOnboardingPosts(instanceId)
  db.prepare('UPDATE bot_scanner_config SET scanner_needs_admin_write = ?, scanner_needs_write_statuses = ? WHERE instance_id = ?')
    .run(needsAdminWrite ? 1 : 0, needsWriteStatuses ? 1 : 0, instanceId)
}

// Columns whose change requires recomputing write-intent flags.
const WRITE_INTENT_COLUMNS = new Set([
  'silence_enabled', 'freeze_enabled', 'suspend_enabled', 'reject_enabled', 'approve_enabled',
])
export function patchAffectsWriteIntent(patch: Record<string, unknown>): boolean {
  for (const k of Object.keys(patch)) {
    if (WRITE_INTENT_COLUMNS.has(k)) return true
  }
  return false
}

// The instance's Ephemeral mode: every sign-out deletes the token, nothing
// runs unattended, and admins trigger tools through the API. Stored on the
// scanner's row for history; it applies to every tool on the instance.
export function isEphemeralInstance(instanceId: string): boolean {
  return Boolean(db.prepare('SELECT ephemeral_token_mode FROM bot_scanner_config WHERE instance_id = ?').pluck().get(instanceId))
}

export function getScannerEnabled(instanceId: string): boolean {
  const row = db
    .prepare('SELECT enabled FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as { enabled: number } | undefined
  return Boolean(row?.enabled)
}

export function getAllEnabledScannerInstanceIds(): string[] {
  const rows = db
    .prepare('SELECT instance_id FROM bot_scanner_config WHERE enabled = 1')
    .all() as { instance_id: string }[]
  return rows.map((r) => r.instance_id)
}

export interface ScannerScheduleEntry {
  instance_id: string
  last_run_at: number | null
  interval_minutes: number
}

// Lightweight scheduling-only snapshot for the Scanner Health dashboard —
// skips getOrCreateScannerConfig's full JSON-signal normalization since only
// the scheduling fields matter here, across potentially hundreds of rows.
// interval_enabled defaults true (unlike enabled, which defaults false), so
// NULL must be treated as "on" here rather than filtered out. Clamped to
// each instance's plan floor, same as scanner.ts's startScanner and
// scanner-state.ts's buildScannerStatePayload — otherwise a downgraded
// instance still running a stale sub-floor interval_minutes would show up
// here as scanning far more often than it actually does.
export function getScannerScheduleSnapshot(): ScannerScheduleEntry[] {
  const rows = db.prepare(
    `SELECT instance_id, last_run_at, interval_minutes FROM bot_scanner_config
     WHERE enabled = 1 AND (interval_enabled IS NULL OR interval_enabled = 1)`
  ).all() as Array<{ instance_id: string; last_run_at: number | null; interval_minutes: number | null }>
  return rows.map((r) => ({
    instance_id: r.instance_id,
    last_run_at: r.last_run_at,
    interval_minutes: Math.max(r.interval_minutes ?? D.interval_minutes, getScannerEntitlements(r.instance_id).scanIntervalFloorMinutes),
  }))
}
