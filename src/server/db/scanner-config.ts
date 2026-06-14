import * as Sentry from '@sentry/node'
import db from './client.js'
import { encrypt, decrypt } from '../encryption.js'
import type { CommercialKeywordListConfig, CustomKeywordGroupConfig, FraudBand, CountryEntry } from '../../shared/scanner-defaults.js'
import { DEFAULT_EMAIL_FRAUD_BANDS, DEFAULT_IP_FRAUD_BANDS, isFraudBandArray, isCountryEntryArray } from '../../shared/scanner-defaults.js'
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../../shared/scanner-signal-configs.js'
import { DEFAULT_USERNAME_SIGNALS, DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_POST_SIGNALS, DEFAULT_IP_SIGNALS } from '../../shared/scanner-signal-configs.js'
import { SCANNER_CONFIG_DEFAULTS as D, type ScannerConfigDefaultKey } from './scanner-config-defaults.js'

export interface ScannerConfig {
  enabled: boolean
  interval_minutes: number
  silence_threshold: number
  silence_enabled: boolean
  freeze_threshold: number
  freeze_enabled: boolean
  suspend_threshold: number
  suspend_enabled: boolean
  max_account_age_days: number
  last_run_at: number | null
  timezone: string | null
  suspicious_tlds_enabled: boolean
  suspicious_tlds_score: number
  suspicious_tlds_custom: string[] | null
  not_common_provider_custom: string[] | null
  common_tlds_enabled: boolean
  common_tlds_score: number
  common_tlds_custom: string[] | null
  subdomain_enabled: boolean
  subdomain_score: number
  night_signup_enabled: boolean
  night_signup_score: number
  language_check_enabled: boolean
  language_check_score: number
  homoglyph_matching_enabled: boolean
  no_avatar_enabled: boolean
  no_avatar_score: number
  empty_bio_enabled: boolean
  empty_bio_score: number
  no_header_enabled: boolean
  no_header_score: number
  no_posts_enabled: boolean
  no_posts_score: number
  payment_domains_enabled: boolean
  payment_domains_score: number
  payment_domains_custom: string[] | null
  commercial_domains_enabled: boolean
  commercial_domains_score: number
  commercial_domains_custom: string[] | null
  commercial_keyword_lists: CommercialKeywordListConfig[] | null
  custom_keyword_groups: CustomKeywordGroupConfig[] | null
  interval_enabled: boolean
  webhook_secret: string | null
  ipqs_email_honeypot_enabled: boolean
  ipqs_email_honeypot_score: number
  ipqs_email_spam_trap_enabled: boolean
  ipqs_email_spam_trap_score: number
  ipqs_email_disposable_enabled: boolean
  ipqs_email_disposable_score: number
  ipqs_email_fraud_enabled: boolean
  ipqs_email_fraud_bands: FraudBand[]
  ipqs_email_recent_abuse_enabled: boolean
  ipqs_email_recent_abuse_score: number
  ipqs_email_leaked_enabled: boolean
  ipqs_email_leaked_score: number
  ipqs_ip_bot_enabled: boolean
  ipqs_ip_bot_score: number
  ipqs_ip_fraud_enabled: boolean
  ipqs_ip_fraud_bands: FraudBand[]
  ipqs_ip_proxy_enabled: boolean
  ipqs_ip_proxy_score: number
  ipqs_ip_vpn_enabled: boolean
  ipqs_ip_vpn_score: number
  ipqs_ip_recent_abuse_enabled: boolean
  ipqs_ip_recent_abuse_score: number
  ipqs_ip_country_enabled: boolean
  ipqs_ip_country_entries: CountryEntry[] | null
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
  welcome_post_enabled: boolean
  welcome_post_template: string | null
  welcome_post_visibility: 'public' | 'unlisted' | 'private' | 'direct'
  welcome_post_min_interaction_seconds: number
  welcome_post_too_fast_reply_enabled: boolean
  welcome_post_too_fast_reply_score: number
  welcome_post_too_fast_fav_enabled: boolean
  welcome_post_too_fast_fav_score: number
  welcome_post_too_fast_boost_enabled: boolean
  welcome_post_too_fast_boost_score: number
  notification_watermark: string | null
  public_scanner_profile: boolean
  ephemeral_token_mode: boolean
  silence_action_message: string | null
  freeze_action_message: string | null
  suspend_action_message: string | null
  invite_chain_enabled: boolean
  invite_chain_score: number
}

export function clearScanAlerts(instanceId: number): void {
  db.prepare('UPDATE bot_scanner_config SET last_run_ipqs_error = NULL, last_run_service_errors = NULL WHERE instance_id = ?').run(instanceId)
}

export function saveScanResult(instanceId: number, result: {
  checked: number; actioned: number; ipqs_api_calls: number
  ipqs_cache_hits: number; ipqs_error?: string; service_errors?: string[]
}): void {
  db.prepare(
    `UPDATE bot_scanner_config SET last_run_checked = ?, last_run_actioned = ?,
     last_run_ipqs_api_calls = ?, last_run_ipqs_cache_hits = ?,
     last_run_ipqs_error = ?, last_run_service_errors = ? WHERE instance_id = ?`
  ).run(
    result.checked, result.actioned, result.ipqs_api_calls, result.ipqs_cache_hits,
    result.ipqs_error ?? null, result.service_errors ? JSON.stringify(result.service_errors) : null, instanceId,
  )
}

export function recordScanRun(instanceId: number, stats: {
  checked: number
  actioned: number
  silenced: number
  frozen: number
  suspended: number
  ipqs_api_calls: number
  ipqs_cache_hits: number
}, timezone: string | null): void {
  const date = timezone
    ? new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date())
    : new Date().toISOString().slice(0, 10)
  db.prepare(`
    INSERT INTO scanner_daily_stats
      (instance_id, date, runs, accounts_checked, accounts_actioned, accounts_silenced, accounts_frozen, accounts_suspended, ipqs_api_calls, ipqs_cache_hits)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (instance_id, date) DO UPDATE SET
      runs               = runs               + 1,
      accounts_checked   = accounts_checked   + excluded.accounts_checked,
      accounts_actioned  = accounts_actioned  + excluded.accounts_actioned,
      accounts_silenced  = accounts_silenced  + excluded.accounts_silenced,
      accounts_frozen    = accounts_frozen    + excluded.accounts_frozen,
      accounts_suspended = accounts_suspended + excluded.accounts_suspended,
      ipqs_api_calls     = ipqs_api_calls     + excluded.ipqs_api_calls,
      ipqs_cache_hits    = ipqs_cache_hits    + excluded.ipqs_cache_hits
  `).run(instanceId, date, stats.checked, stats.actioned, stats.silenced, stats.frozen, stats.suspended, stats.ipqs_api_calls, stats.ipqs_cache_hits)
}

function safeJsonParse<T>(raw: unknown, validate: (v: unknown) => v is T, field: string): T | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw as string)
  } catch (e) {
    Sentry.captureException(e)
    return null
  }
  if (!validate(parsed)) {
    Sentry.captureException(new Error(`safeJsonParse: shape mismatch for field "${field}", value ${JSON.stringify(parsed).slice(0, 200)}`))
    return null
  }
  return parsed
}

// NULL means "use the code default" — that's the normal NULL case and isn't
// an error. Any other non-integer value indicates corruption (e.g. a TEXT
// landed in a numeric column via a past bug); flag those to Sentry so the
// silent fallback to default doesn't hide ongoing write-path bugs.
function safeInt(val: unknown, field: string): number | null {
  if (val === null || val === undefined) return null
  if (typeof val === 'number' && Number.isInteger(val)) return val
  Sentry.captureException(new Error(`safeInt: non-integer value for field "${field}", value ${JSON.stringify(val).slice(0, 200)}`))
  return null
}

function coerceVisibility(v: unknown): ScannerConfig['welcome_post_visibility'] {
  return v === 'public' || v === 'unlisted' || v === 'private' || v === 'direct' ? v : 'unlisted'
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string')
const isObjectArray = <T>(v: unknown): v is T[] => Array.isArray(v) && v.every((x) => x !== null && typeof x === 'object')
const isPlainObject = <T>(v: unknown): v is T => v !== null && typeof v === 'object' && !Array.isArray(v)

// Thresholds must be strictly ordered (silence < freeze < suspend) so that a
// freeze never fires on an account that would only have been silenced, and
// likewise for suspend vs freeze. The constraint only matters for thresholds
// the user has turned ON — a disabled threshold has no behavioral effect, so
// its stored value can't block a save. (We still normalize the stored value
// of disabled thresholds, so re-enabling later doesn't trigger a repair.)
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
// - Enabled values that violate ordering (e.g. corrupt DB row) are bumped up:
//   keep silence, raise freeze above silence, raise suspend above freeze,
//   preferring the code defaults when they already satisfy the ordering.
// - Disabled values are silently clamped into the gap between their enabled
//   neighbors so a future re-enable doesn't trigger a load-time repair.
// Strict ordering can't always be achieved: if the enabled neighbors leave
// no room (e.g. silence=99 and suspend=100 with freeze OFF), the disabled
// value is left as-is. Save-path validation rejects this pre-state, so it
// only surfaces on the load path for already-corrupt rows (which Sentry-
// alert separately).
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

export function getOrCreateScannerConfig(instanceId: number): ScannerConfig {
  db.prepare('INSERT OR IGNORE INTO bot_scanner_config (instance_id) VALUES (?)').run(instanceId)
  const row = db
    .prepare('SELECT * FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as Record<string, unknown>
  const rawWebhookSecret = row.webhook_secret as string | null
  const rawSilence = safeInt(row.silence_threshold, 'silence_threshold') ?? D.silence_threshold
  const rawFreeze = safeInt(row.freeze_threshold, 'freeze_threshold') ?? D.freeze_threshold
  const rawSuspend = safeInt(row.suspend_threshold, 'suspend_threshold') ?? D.suspend_threshold
  const rawSilenceOn = Boolean(row.silence_enabled ?? D.silence_enabled)
  const rawFreezeOn = Boolean(row.freeze_enabled ?? D.freeze_enabled)
  const rawSuspendOn = Boolean(row.suspend_enabled ?? D.suspend_enabled)
  // Only an out-of-order ENABLED triple indicates real corruption (a save
  // path produced an unsafe action threshold). A disabled threshold's value
  // is normalized silently below.
  const repaired = normalizeThresholds(rawSilence, rawSilenceOn, rawFreeze, rawFreezeOn, rawSuspend, rawSuspendOn)
  if (!areEnabledThresholdsOrdered(rawSilence, rawSilenceOn, rawFreeze, rawFreezeOn, rawSuspend, rawSuspendOn)) {
    Sentry.captureException(new Error(
      `scanner enabled thresholds out of order for instance ${instanceId}: silence=${rawSilence}(${rawSilenceOn}), freeze=${rawFreeze}(${rawFreezeOn}), suspend=${rawSuspend}(${rawSuspendOn})`
    ))
    // Persist the repair so future loads don't re-alert.
    const thresholdPatch: Record<string, number> = {}
    if (repaired.silence !== rawSilence) thresholdPatch.silence_threshold = repaired.silence
    if (repaired.freeze !== rawFreeze) thresholdPatch.freeze_threshold = repaired.freeze
    if (repaired.suspend !== rawSuspend) thresholdPatch.suspend_threshold = repaired.suspend
    if (Object.keys(thresholdPatch).length) {
      const fields = Object.keys(thresholdPatch).map((k) => `${k} = ?`).join(', ')
      db.prepare(`UPDATE bot_scanner_config SET ${fields} WHERE instance_id = ?`).run(...Object.values(thresholdPatch), instanceId)
    }
  }
  return {
    enabled: Boolean(row.enabled ?? D.enabled),
    interval_minutes: safeInt(row.interval_minutes, 'interval_minutes') ?? D.interval_minutes,
    silence_threshold: repaired.silence,
    silence_enabled: rawSilenceOn,
    freeze_threshold: repaired.freeze,
    freeze_enabled: rawFreezeOn,
    suspend_threshold: repaired.suspend,
    suspend_enabled: rawSuspendOn,
    max_account_age_days: safeInt(row.max_account_age_days, 'max_account_age_days') ?? D.max_account_age_days,
    last_run_at: row.last_run_at as number | null,
    timezone: row.timezone as string | null,
    suspicious_tlds_enabled: Boolean(row.suspicious_tlds_enabled ?? D.suspicious_tlds_enabled),
    suspicious_tlds_score: safeInt(row.suspicious_tlds_score, 'suspicious_tlds_score') ?? D.suspicious_tlds_score,
    suspicious_tlds_custom: safeJsonParse<string[]>(row.suspicious_tlds_custom, isStringArray, 'suspicious_tlds_custom'),
    not_common_provider_custom: safeJsonParse<string[]>(row.not_common_provider_custom, isStringArray, 'not_common_provider_custom'),
    common_tlds_enabled: Boolean(row.common_tlds_enabled ?? D.common_tlds_enabled),
    common_tlds_score: safeInt(row.common_tlds_score, 'common_tlds_score') ?? D.common_tlds_score,
    common_tlds_custom: safeJsonParse<string[]>(row.common_tlds_custom, isStringArray, 'common_tlds_custom'),
    subdomain_enabled: Boolean(row.subdomain_enabled ?? D.subdomain_enabled),
    subdomain_score: safeInt(row.subdomain_score, 'subdomain_score') ?? D.subdomain_score,
    night_signup_enabled: Boolean(row.night_signup_enabled ?? D.night_signup_enabled),
    night_signup_score: safeInt(row.night_signup_score, 'night_signup_score') ?? D.night_signup_score,
    language_check_enabled: Boolean(row.language_check_enabled ?? D.language_check_enabled),
    language_check_score: safeInt(row.language_check_score, 'language_check_score') ?? D.language_check_score,
    homoglyph_matching_enabled: Boolean(row.homoglyph_matching_enabled ?? D.homoglyph_matching_enabled),
    no_avatar_enabled: Boolean(row.no_avatar_enabled ?? D.no_avatar_enabled),
    no_avatar_score: safeInt(row.no_avatar_score, 'no_avatar_score') ?? D.no_avatar_score,
    empty_bio_enabled: Boolean(row.empty_bio_enabled ?? D.empty_bio_enabled),
    empty_bio_score: safeInt(row.empty_bio_score, 'empty_bio_score') ?? D.empty_bio_score,
    no_header_enabled: Boolean(row.no_header_enabled ?? D.no_header_enabled),
    no_header_score: safeInt(row.no_header_score, 'no_header_score') ?? D.no_header_score,
    no_posts_enabled: Boolean(row.no_posts_enabled ?? D.no_posts_enabled),
    no_posts_score: safeInt(row.no_posts_score, 'no_posts_score') ?? D.no_posts_score,
    payment_domains_enabled: Boolean(row.payment_domains_enabled ?? D.payment_domains_enabled),
    payment_domains_score: safeInt(row.payment_domains_score, 'payment_domains_score') ?? D.payment_domains_score,
    payment_domains_custom: safeJsonParse<string[]>(row.payment_domains_custom, isStringArray, 'payment_domains_custom'),
    commercial_domains_enabled: Boolean(row.commercial_domains_enabled ?? D.commercial_domains_enabled),
    commercial_domains_score: safeInt(row.commercial_domains_score, 'commercial_domains_score') ?? D.commercial_domains_score,
    commercial_domains_custom: safeJsonParse<string[]>(row.commercial_domains_custom, isStringArray, 'commercial_domains_custom'),
    commercial_keyword_lists: safeJsonParse<CommercialKeywordListConfig[]>(row.commercial_keyword_lists, isObjectArray, 'commercial_keyword_lists'),
    custom_keyword_groups: safeJsonParse<CustomKeywordGroupConfig[]>(row.custom_keyword_groups, isObjectArray, 'custom_keyword_groups'),
    interval_enabled: Boolean(row.interval_enabled ?? D.interval_enabled),
    webhook_secret: rawWebhookSecret ? decrypt(rawWebhookSecret) : null,
    ipqs_email_honeypot_enabled: Boolean(row.ipqs_email_honeypot_enabled ?? D.ipqs_email_honeypot_enabled),
    ipqs_email_honeypot_score: safeInt(row.ipqs_email_honeypot_score, 'ipqs_email_honeypot_score') ?? D.ipqs_email_honeypot_score,
    ipqs_email_spam_trap_enabled: Boolean(row.ipqs_email_spam_trap_enabled ?? D.ipqs_email_spam_trap_enabled),
    ipqs_email_spam_trap_score: safeInt(row.ipqs_email_spam_trap_score, 'ipqs_email_spam_trap_score') ?? D.ipqs_email_spam_trap_score,
    ipqs_email_disposable_enabled: Boolean(row.ipqs_email_disposable_enabled ?? D.ipqs_email_disposable_enabled),
    ipqs_email_disposable_score: safeInt(row.ipqs_email_disposable_score, 'ipqs_email_disposable_score') ?? D.ipqs_email_disposable_score,
    ipqs_email_fraud_enabled: Boolean(row.ipqs_email_fraud_enabled ?? D.ipqs_email_fraud_enabled),
    ipqs_email_fraud_bands: safeJsonParse<FraudBand[]>(row.ipqs_email_fraud_bands, isFraudBandArray, 'ipqs_email_fraud_bands') ?? DEFAULT_EMAIL_FRAUD_BANDS,
    ipqs_email_recent_abuse_enabled: Boolean(row.ipqs_email_recent_abuse_enabled ?? D.ipqs_email_recent_abuse_enabled),
    ipqs_email_recent_abuse_score: safeInt(row.ipqs_email_recent_abuse_score, 'ipqs_email_recent_abuse_score') ?? D.ipqs_email_recent_abuse_score,
    ipqs_email_leaked_enabled: Boolean(row.ipqs_email_leaked_enabled ?? D.ipqs_email_leaked_enabled),
    ipqs_email_leaked_score: safeInt(row.ipqs_email_leaked_score, 'ipqs_email_leaked_score') ?? D.ipqs_email_leaked_score,
    ipqs_ip_bot_enabled: Boolean(row.ipqs_ip_bot_enabled ?? D.ipqs_ip_bot_enabled),
    ipqs_ip_bot_score: safeInt(row.ipqs_ip_bot_score, 'ipqs_ip_bot_score') ?? D.ipqs_ip_bot_score,
    ipqs_ip_fraud_enabled: Boolean(row.ipqs_ip_fraud_enabled ?? D.ipqs_ip_fraud_enabled),
    ipqs_ip_fraud_bands: safeJsonParse<FraudBand[]>(row.ipqs_ip_fraud_bands, isFraudBandArray, 'ipqs_ip_fraud_bands') ?? DEFAULT_IP_FRAUD_BANDS,
    ipqs_ip_proxy_enabled: Boolean(row.ipqs_ip_proxy_enabled ?? D.ipqs_ip_proxy_enabled),
    ipqs_ip_proxy_score: safeInt(row.ipqs_ip_proxy_score, 'ipqs_ip_proxy_score') ?? D.ipqs_ip_proxy_score,
    ipqs_ip_vpn_enabled: Boolean(row.ipqs_ip_vpn_enabled ?? D.ipqs_ip_vpn_enabled),
    ipqs_ip_vpn_score: safeInt(row.ipqs_ip_vpn_score, 'ipqs_ip_vpn_score') ?? D.ipqs_ip_vpn_score,
    ipqs_ip_recent_abuse_enabled: Boolean(row.ipqs_ip_recent_abuse_enabled ?? D.ipqs_ip_recent_abuse_enabled),
    ipqs_ip_recent_abuse_score: safeInt(row.ipqs_ip_recent_abuse_score, 'ipqs_ip_recent_abuse_score') ?? D.ipqs_ip_recent_abuse_score,
    ipqs_ip_country_enabled: Boolean(row.ipqs_ip_country_enabled ?? D.ipqs_ip_country_enabled),
    ipqs_ip_country_entries: safeJsonParse<CountryEntry[]>(row.ipqs_ip_country_entries, isCountryEntryArray, 'ipqs_ip_country_entries'),
    username_signals: { ...DEFAULT_USERNAME_SIGNALS, ...(safeJsonParse<Partial<UsernameSignalsConfig>>(row.username_signals, isPlainObject, 'username_signals') ?? {}) },
    email_signals: { ...DEFAULT_EMAIL_SIGNALS, ...(safeJsonParse<Partial<EmailSignalsConfig>>(row.email_signals, isPlainObject, 'email_signals') ?? {}) },
    account_signals: { ...DEFAULT_ACCOUNT_SIGNALS, ...(safeJsonParse<Partial<AccountSignalsConfig>>(row.account_signals, isPlainObject, 'account_signals') ?? {}) },
    activity_signals: { ...DEFAULT_ACTIVITY_SIGNALS, ...(safeJsonParse<Partial<ActivitySignalsConfig>>(row.activity_signals, isPlainObject, 'activity_signals') ?? {}) },
    post_signals: { ...DEFAULT_POST_SIGNALS, ...(safeJsonParse<Partial<PostSignalsConfig>>(row.post_signals, isPlainObject, 'post_signals') ?? {}) },
    ip_signals: { ...DEFAULT_IP_SIGNALS, ...(safeJsonParse<Partial<IpSignalsConfig>>(row.ip_signals, isPlainObject, 'ip_signals') ?? {}) },
    last_run_checked: row.last_run_checked as number | null ?? null,
    last_run_actioned: row.last_run_actioned as number | null ?? null,
    last_run_ipqs_api_calls: row.last_run_ipqs_api_calls as number | null ?? null,
    last_run_ipqs_cache_hits: row.last_run_ipqs_cache_hits as number | null ?? null,
    last_run_ipqs_error: row.last_run_ipqs_error as string | null ?? null,
    last_run_service_errors: safeJsonParse<string[]>(row.last_run_service_errors, isStringArray, 'last_run_service_errors'),
    welcome_post_enabled: Boolean(row.welcome_post_enabled ?? D.welcome_post_enabled),
    welcome_post_template: row.welcome_post_template as string | null ?? null,
    welcome_post_visibility: coerceVisibility(row.welcome_post_visibility),
    welcome_post_min_interaction_seconds: safeInt(row.welcome_post_min_interaction_seconds, 'welcome_post_min_interaction_seconds') ?? D.welcome_post_min_interaction_seconds,
    welcome_post_too_fast_reply_enabled: Boolean(row.welcome_post_too_fast_reply_enabled ?? D.welcome_post_too_fast_reply_enabled),
    welcome_post_too_fast_reply_score: safeInt(row.welcome_post_too_fast_reply_score, 'welcome_post_too_fast_reply_score') ?? D.welcome_post_too_fast_reply_score,
    welcome_post_too_fast_fav_enabled: Boolean(row.welcome_post_too_fast_fav_enabled ?? D.welcome_post_too_fast_fav_enabled),
    welcome_post_too_fast_fav_score: safeInt(row.welcome_post_too_fast_fav_score, 'welcome_post_too_fast_fav_score') ?? D.welcome_post_too_fast_fav_score,
    welcome_post_too_fast_boost_enabled: Boolean(row.welcome_post_too_fast_boost_enabled ?? D.welcome_post_too_fast_boost_enabled),
    welcome_post_too_fast_boost_score: safeInt(row.welcome_post_too_fast_boost_score, 'welcome_post_too_fast_boost_score') ?? D.welcome_post_too_fast_boost_score,
    notification_watermark: row.notification_watermark as string | null ?? null,
    public_scanner_profile: Boolean(row.public_scanner_profile),
    ephemeral_token_mode: Boolean(row.ephemeral_token_mode ?? D.ephemeral_token_mode),
    silence_action_message: (row.silence_action_message as string | null) ?? null,
    freeze_action_message: (row.freeze_action_message as string | null) ?? null,
    suspend_action_message: (row.suspend_action_message as string | null) ?? null,
    invite_chain_enabled: Boolean(row.invite_chain_enabled ?? D.invite_chain_enabled),
    invite_chain_score: safeInt(row.invite_chain_score, 'invite_chain_score') ?? D.invite_chain_score,
  }
}

export function setNotificationWatermark(instanceId: number, notificationId: string): void {
  db.prepare('INSERT OR IGNORE INTO bot_scanner_config (instance_id) VALUES (?)').run(instanceId)
  db.prepare('UPDATE bot_scanner_config SET notification_watermark = ? WHERE instance_id = ?').run(notificationId, instanceId)
}

// Scalar fields that can be NULL in the DB to mean "use the code default"
type NullableScalar = boolean | number | null

type ScannerConfigPatch = Partial<
  { [K in ScannerConfigDefaultKey]: NullableScalar } &
  Pick<ScannerConfig, 'timezone' | 'suspicious_tlds_custom' | 'not_common_provider_custom' | 'common_tlds_custom' | 'payment_domains_custom' |
    'commercial_domains_custom' | 'commercial_keyword_lists' | 'custom_keyword_groups' | 'webhook_secret' |
    'username_signals' | 'email_signals' | 'account_signals' | 'activity_signals' | 'post_signals' | 'ip_signals' |
    'welcome_post_template' | 'silence_action_message' | 'freeze_action_message' | 'suspend_action_message'> &
  { welcome_post_visibility: ScannerConfig['welcome_post_visibility'] | null } &
  { ipqs_email_fraud_bands: FraudBand[] | null; ipqs_ip_fraud_bands: FraudBand[] | null; ipqs_ip_country_entries: CountryEntry[] | null } &
  // Boolean columns stored as INTEGER NOT NULL — must be `boolean` (no null)
  // so the stored()/applyBool path can't write NULL and violate the constraint.
  { public_scanner_profile: boolean; ephemeral_token_mode: boolean }
>

export function updateScannerConfig(instanceId: number, patch: ScannerConfigPatch): void {
  db.prepare('INSERT OR IGNORE INTO bot_scanner_config (instance_id) VALUES (?)').run(instanceId)
  const entries = Object.entries(patch)
  if (!entries.length) return
  const fields = entries.map(([k]) => `${k} = ?`).join(', ')
  const values = entries.map(([k, v]) => {
    if (v === null) return null
    if (k === 'webhook_secret' && typeof v === 'string') return encrypt(v)
    if (typeof v === 'boolean') return v ? 1 : 0
    if (typeof v === 'object') return JSON.stringify(v)
    return v
  })
  db.prepare(`UPDATE bot_scanner_config SET ${fields} WHERE instance_id = ?`).run(...values, instanceId)
  // Keep the write-intent flags in sync without callers having to remember
  // to call recomputeScannerWriteIntent themselves. Cheap when the patch
  // doesn't touch the relevant columns (skipped entirely).
  if (patchAffectsWriteIntent(patch as Record<string, unknown>)) {
    recomputeScannerWriteIntent(instanceId)
  }
}

// Read the scanner's anointed user (the handle we'll match against in
// /auth/callback to decide whether to auto-elevate) and the per-scope write
// requirements derived from currently-enabled scanner features.
//
// `ephemeral_token_mode` is included so /auth/callback can suppress
// auto-elevate when the scanner doesn't actually use the stored OAuth token
// (ephemeral mode deletes the token at logout and expects scans to be
// triggered externally with a BYO admin token, so widening the session's
// scope serves no purpose and contradicts ephemeral's intent).
export function getScannerUserIntent(instanceId: number): {
  scanner_user_handle: string | null
  scanner_needs_admin_write: boolean
  scanner_needs_write_statuses: boolean
  ephemeral_token_mode: boolean
} {
  const row = db
    .prepare('SELECT scanner_user_handle, scanner_needs_admin_write, scanner_needs_write_statuses, ephemeral_token_mode FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as {
      scanner_user_handle: string | null
      scanner_needs_admin_write: number
      scanner_needs_write_statuses: number
      ephemeral_token_mode: number
    } | undefined
  return {
    scanner_user_handle: row?.scanner_user_handle ?? null,
    scanner_needs_admin_write: Boolean(row?.scanner_needs_admin_write),
    scanner_needs_write_statuses: Boolean(row?.scanner_needs_write_statuses),
    ephemeral_token_mode: Boolean(row?.ephemeral_token_mode),
  }
}

// Recomputes the two write-intent flags from currently-enabled features.
// Reads via getOrCreateScannerConfig so NULL columns resolve to their code
// defaults — `stored()` writes NULL when a value matches the default, so a
// raw column read would miss any default-true flag (e.g. silence_enabled).
// Called from updateScannerConfig whenever a relevant column is in the
// patch, so the auto-elevate signal stays in sync with intent without
// callers having to remember.
export function recomputeScannerWriteIntent(instanceId: number): void {
  const c = getOrCreateScannerConfig(instanceId)
  const needsAdminWrite = Boolean(c.silence_enabled || c.freeze_enabled || c.suspend_enabled)
  const needsWriteStatuses = Boolean(c.welcome_post_enabled)
  db.prepare('UPDATE bot_scanner_config SET scanner_needs_admin_write = ?, scanner_needs_write_statuses = ? WHERE instance_id = ?')
    .run(needsAdminWrite ? 1 : 0, needsWriteStatuses ? 1 : 0, instanceId)
}

// Set of scanner config column names whose change requires recomputing the
// write-intent flags. updateScannerConfig invokes recomputeScannerWriteIntent
// whenever the patch touches any of these.
const WRITE_INTENT_COLUMNS = new Set([
  'silence_enabled', 'freeze_enabled', 'suspend_enabled', 'welcome_post_enabled',
])
export function patchAffectsWriteIntent(patch: Record<string, unknown>): boolean {
  for (const k of Object.keys(patch)) {
    if (WRITE_INTENT_COLUMNS.has(k)) return true
  }
  return false
}

export function getScannerEnabled(instanceId: number): boolean {
  const row = db
    .prepare('SELECT enabled FROM bot_scanner_config WHERE instance_id = ?')
    .get(instanceId) as { enabled: number } | undefined
  return Boolean(row?.enabled)
}

export function getAllEnabledScannerInstanceIds(): number[] {
  const rows = db
    .prepare('SELECT instance_id FROM bot_scanner_config WHERE enabled = 1')
    .all() as { instance_id: number }[]
  return rows.map((r) => r.instance_id)
}
