// ─── Audience for this router ────────────────────────────────────────────────
// Every route here is per-instance scanner functionality and is for the
// *Mastodon* admins/moderators who are this app's customers (i.e. anyone whose
// OAuth callback granted them admin:read+admin:write on their instance — the
// auth callback gates that). Do NOT add `requireAppAdminOrOwner` to routes
// that operate on a single instance's own scanner config, runs, IPQS key, or
// webhook — that helper is for cross-tenant app-admin actions only.
//
// The one exception is `GET /feedback`, which lists feedback across ALL
// instances and so requires the app-admin role.
// ────────────────────────────────────────────────────────────────────────────
import { Router, Request, Response } from 'express'
import { getOrCreateScannerConfig, updateScannerConfig, getScannerEnabled, getInstanceSetting, setInstanceSetting, getLabeledTestAccounts, getTestAccounts, clearScanAlerts, saveFeedback, getFeedback, getScannerActionLog, getScannerActionsForAccount, getTokensForInstance, setScannerPreferredToken, getScannerPreferredTokenId, getLatestTokenForInstance, getScannerStats, getScannerStatsHistory, getScannerStatsByDay, getScannerStatsByMonth, areEnabledThresholdsOrdered, normalizeThresholds, clearOrphanTokensForInstance, getAccountScanResults, getAccountScanResult, deleteAccountScanResult } from './db/index.js'
import { requireAppAdminOrOwner } from './auth-roles.js'
import type { DryRunEntry } from './scanner-types.js'
import { startScanner, stopScanner, runScan, runScanByHandles, getScannerState, clearScannerError, buildScannerStatePayload } from './scanner.js'
import { registerSseClient, broadcastConfig } from './scanner-sse.js'
import { scoreAccount } from './scanner-scoring.js'
import { ipBucket } from './scanner-scoring-ip.js'
import { buildScoringOptions, DEFAULT_THRESHOLDS, DEFAULT_SCORING_OPTIONS, predictedAction, getActiveIpReputationConfig } from './scanner-scoring-options.js'
import type { CommercialKeywordListConfig, CustomKeywordGroupConfig } from '../shared/scanner-defaults.js'
import { isFraudBandArray, isCountryEntryArray, DEFAULT_EMAIL_FRAUD_BANDS, DEFAULT_IP_FRAUD_BANDS, ACTION_MESSAGE_MAX_LENGTH } from '../shared/scanner-defaults.js'
import type { ScannerConfig } from './db/scanner-config.js'
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../shared/scanner-signal-configs.js'
import type { TestSuiteResult, TestSuiteAccountResult, TestSuiteMetrics } from './scanner-types.js'
import { SCANNER_CONFIG_DEFAULTS as D } from './db/scanner-config-defaults.js'
import { tokenHasScope } from '../shared/scope.js'

// Returns null when value equals the code default so the DB stores NULL
// and future default changes propagate to users who haven't customised the setting.
function stored<T extends boolean | number>(value: T, defaultValue: T): T | null {
  return value === defaultValue ? null : value
}

// Mutator helpers for the very common patterns below: only write to `patch`
// when the body field is the right type (and in range, for numbers). Keeps
// patch fields typed via cast at the helper boundary — every place we call
// these, the underlying patch column accepts boolean | number | null.
type AnyPatch = Record<string, boolean | number | null>
function applyBool(patch: AnyPatch, value: unknown, key: string, defaultValue: boolean): void {
  if (typeof value === 'boolean') patch[key] = stored(value, defaultValue)
}
function applyIntInRange(patch: AnyPatch, value: unknown, key: string, min: number, max: number, defaultValue: number): void {
  if (typeof value === 'number' && value >= min && value <= max) patch[key] = stored(value, defaultValue)
}

function isValidTimezone(tz: string): boolean {
  try { Intl.DateTimeFormat(undefined, { timeZone: tz }); return true } catch { return false }
}

function isValidSignalConfig(val: unknown): boolean {
  return (
    typeof val === 'object' && val !== null &&
    Object.values(val as object).every(
      (v) => typeof v === 'object' && v !== null &&
        typeof (v as Record<string, unknown>).enabled === 'boolean' &&
        typeof (v as Record<string, unknown>).score === 'number'
    )
  )
}

// All scanner signals that follow the `<base>_enabled` (bool) + `<base>_score` (1–100) shape.
const SCORE_FIELDS: ReadonlyArray<readonly [string, boolean, number]> = [
  ['suspicious_tlds', D.suspicious_tlds_enabled, D.suspicious_tlds_score],
  ['common_tlds', D.common_tlds_enabled, D.common_tlds_score],
  ['subdomain', D.subdomain_enabled, D.subdomain_score],
  ['night_signup', D.night_signup_enabled, D.night_signup_score],
  ['language_check', D.language_check_enabled, D.language_check_score],
  ['no_avatar', D.no_avatar_enabled, D.no_avatar_score],
  ['empty_bio', D.empty_bio_enabled, D.empty_bio_score],
  ['no_header', D.no_header_enabled, D.no_header_score],
  ['no_posts', D.no_posts_enabled, D.no_posts_score],
  ['payment_domains', D.payment_domains_enabled, D.payment_domains_score],
  ['commercial_domains', D.commercial_domains_enabled, D.commercial_domains_score],
  ['ipqs_email_honeypot', D.ipqs_email_honeypot_enabled, D.ipqs_email_honeypot_score],
  ['ipqs_email_spam_trap', D.ipqs_email_spam_trap_enabled, D.ipqs_email_spam_trap_score],
  ['ipqs_email_disposable', D.ipqs_email_disposable_enabled, D.ipqs_email_disposable_score],
  ['ipqs_email_recent_abuse', D.ipqs_email_recent_abuse_enabled, D.ipqs_email_recent_abuse_score],
  ['ipqs_email_leaked', D.ipqs_email_leaked_enabled, D.ipqs_email_leaked_score],
  ['ipqs_ip_bot', D.ipqs_ip_bot_enabled, D.ipqs_ip_bot_score],
  ['ipqs_ip_proxy', D.ipqs_ip_proxy_enabled, D.ipqs_ip_proxy_score],
  ['ipqs_ip_vpn', D.ipqs_ip_vpn_enabled, D.ipqs_ip_vpn_score],
  ['ipqs_ip_recent_abuse', D.ipqs_ip_recent_abuse_enabled, D.ipqs_ip_recent_abuse_score],
]

const CUSTOM_LIST_FIELDS = [
  'suspicious_tlds_custom', 'common_tlds_custom',
  'payment_domains_custom', 'commercial_domains_custom',
  'not_common_provider_custom',
] as const

type ConfigPatch = Parameters<typeof updateScannerConfig>[1]

// `null`/`undefined` clears the override; arrays of strings overwrite it.
function applyStringArray(patch: ConfigPatch, body: Record<string, unknown>, key: string): void {
  if (!(key in body)) return
  const v = body[key]
  if (v === null || v === undefined) {
    ;(patch as Record<string, unknown>)[key] = null
  } else if (Array.isArray(v) && v.every((t) => typeof t === 'string')) {
    ;(patch as Record<string, unknown>)[key] = v
  }
}

function applyFraudBands(patch: ConfigPatch, body: Record<string, unknown>, key: string): void {
  if (!(key in body)) return
  if (isFraudBandArray(body[key])) {
    ;(patch as Record<string, unknown>)[key] = body[key].length > 0 ? body[key] : null
  }
}

// Validates the (silence, freeze, suspend) triple against prevConfig and returns
// the clamped/normalized values. Disabled thresholds get clamped so the stored
// value stays ordered with the enabled neighbors — re-enabling later won't
// trigger a load-time repair.
function validateAndNormalizeThresholds(
  body: Record<string, unknown>,
  prevConfig: ReturnType<typeof getOrCreateScannerConfig>
): { error: string } | { normalized: { silence: number; freeze: number; suspend: number } } {
  const inRange = (n: unknown): n is number => typeof n === 'number' && n >= 1 && n <= 100
  const effSilence = inRange(body.silence_threshold) ? body.silence_threshold : prevConfig.silence_threshold
  const effFreeze = inRange(body.freeze_threshold) ? body.freeze_threshold : prevConfig.freeze_threshold
  const effSuspend = inRange(body.suspend_threshold) ? body.suspend_threshold : prevConfig.suspend_threshold
  const effSilenceOn = typeof body.silence_enabled === 'boolean' ? body.silence_enabled : prevConfig.silence_enabled
  const effFreezeOn = typeof body.freeze_enabled === 'boolean' ? body.freeze_enabled : prevConfig.freeze_enabled
  const effSuspendOn = typeof body.suspend_enabled === 'boolean' ? body.suspend_enabled : prevConfig.suspend_enabled
  if (!areEnabledThresholdsOrdered(effSilence, effSilenceOn, effFreeze, effFreezeOn, effSuspend, effSuspendOn)) {
    return { error: 'enabled thresholds must be in strict order: silence < freeze < suspend' }
  }
  return { normalized: normalizeThresholds(effSilence, effSilenceOn, effFreeze, effFreezeOn, effSuspend, effSuspendOn) }
}

// Standalone boolean fields with no paired score. Applied to the preview config
// when present in the body. welcome_post_enabled is safe to honour here because
// dryRun=true suppresses the actual welcome-post POST inside runScan.
const PREVIEW_STANDALONE_BOOLS = [
  'homoglyph_matching_enabled',
  'ipqs_email_fraud_enabled',
  'ipqs_ip_fraud_enabled',
  'ipqs_ip_country_enabled',
  'welcome_post_enabled',
] as const

// enabled/score pairs not covered by SCORE_FIELDS (those are scanner signals;
// these belong to the welcome-post interaction scorer).
const PREVIEW_WELCOME_SCORE_BASES = [
  'welcome_post_too_fast_reply',
  'welcome_post_too_fast_fav',
  'welcome_post_too_fast_boost',
] as const

const PREVIEW_SIGNAL_FIELDS = [
  'username_signals', 'email_signals', 'account_signals',
  'activity_signals', 'post_signals', 'ip_signals',
] as const

function isValidCommercialKeywordLists(v: unknown): v is CommercialKeywordListConfig[] | null {
  if (v === null) return true
  return Array.isArray(v) && v.every((l) =>
    typeof l === 'object' && l !== null &&
    typeof l.code === 'string' && typeof l.label === 'string' &&
    typeof l.enabled === 'boolean' && typeof l.score === 'number' &&
    (l.custom === null || (Array.isArray(l.custom) && l.custom.every((w: unknown) => typeof w === 'string')))
  )
}

function isValidCustomKeywordGroups(v: unknown): v is CustomKeywordGroupConfig[] | null {
  if (v === null) return true
  return Array.isArray(v) && v.every((g) =>
    typeof g === 'object' && g !== null &&
    typeof g.id === 'string' && typeof g.label === 'string' &&
    typeof g.enabled === 'boolean' && typeof g.score === 'number' &&
    Array.isArray(g.words) && g.words.every((w: unknown) => typeof w === 'string')
  )
}

// Applies body fields to a copy of baseConfig for use by the preview endpoint.
// Similar to the POST /config validation, but assigns values directly (no stored()
// null-for-default conversion) so unsaved values equal to the code default are
// still honoured — and no DB write happens.
//
// IMPORTANT: any new scoring-relevant field added to POST /config below must
// also be applied here, otherwise the "Dry run (unsaved changes)" toggle will
// silently ignore the user's edit for that field.
function buildPreviewConfig(
  body: Record<string, unknown>,
  baseConfig: ScannerConfig,
): ScannerConfig | { error: string } {
  const t = validateAndNormalizeThresholds(body, baseConfig)
  if ('error' in t) return t

  const c = { ...baseConfig }
  const target = c as Record<string, unknown>
  const setBool = (key: string): void => {
    if (typeof body[key] === 'boolean') target[key] = body[key]
  }
  const setScore = (key: string): void => {
    const v = body[key]
    if (typeof v === 'number' && v >= 1 && v <= 100) target[key] = v
  }

  c.silence_threshold = t.normalized.silence
  c.freeze_threshold = t.normalized.freeze
  c.suspend_threshold = t.normalized.suspend
  setBool('silence_enabled'); setBool('freeze_enabled'); setBool('suspend_enabled')

  if (typeof body.max_account_age_days === 'number' && body.max_account_age_days >= 1 && body.max_account_age_days <= 365)
    c.max_account_age_days = body.max_account_age_days

  if ('timezone' in body) {
    const tz = (body.timezone ?? null) as string | null
    if (tz === null || isValidTimezone(tz)) c.timezone = tz
  }

  for (const [base] of SCORE_FIELDS) { setBool(`${base}_enabled`); setScore(`${base}_score`) }
  for (const base of PREVIEW_WELCOME_SCORE_BASES) { setBool(`${base}_enabled`); setScore(`${base}_score`) }
  for (const key of PREVIEW_STANDALONE_BOOLS) setBool(key)

  for (const key of CUSTOM_LIST_FIELDS) {
    if (!(key in body)) continue
    const v = body[key]
    if (v === null || v === undefined) target[key] = null
    else if (Array.isArray(v) && v.every((s) => typeof s === 'string')) target[key] = v
  }

  if ('ipqs_email_fraud_bands' in body && isFraudBandArray(body.ipqs_email_fraud_bands))
    c.ipqs_email_fraud_bands = body.ipqs_email_fraud_bands.length > 0 ? body.ipqs_email_fraud_bands : DEFAULT_EMAIL_FRAUD_BANDS
  if ('ipqs_ip_fraud_bands' in body && isFraudBandArray(body.ipqs_ip_fraud_bands))
    c.ipqs_ip_fraud_bands = body.ipqs_ip_fraud_bands.length > 0 ? body.ipqs_ip_fraud_bands : DEFAULT_IP_FRAUD_BANDS

  if ('ipqs_ip_country_entries' in body) {
    const entries = body.ipqs_ip_country_entries
    if (entries === null || entries === undefined) c.ipqs_ip_country_entries = null
    else if (isCountryEntryArray(entries)) {
      const deduped = [...new Map(entries.map((e) => [e.code, e])).values()]
      c.ipqs_ip_country_entries = deduped.length > 0 ? deduped : null
    }
  }

  if ('commercial_keyword_lists' in body) {
    const v = (body.commercial_keyword_lists ?? null) as unknown
    if (isValidCommercialKeywordLists(v)) c.commercial_keyword_lists = v
  }
  if ('custom_keyword_groups' in body) {
    const v = (body.custom_keyword_groups ?? null) as unknown
    if (isValidCustomKeywordGroups(v)) c.custom_keyword_groups = v
  }

  for (const key of PREVIEW_SIGNAL_FIELDS) {
    if (key in body && isValidSignalConfig(body[key])) target[key] = body[key]
  }

  return c
}

const router = Router()

// GET /api/scanner/stats
router.get('/stats', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json(getScannerStats(instanceId))
})

// GET /api/scanner/stats/history?groupBy=month|year
router.get('/stats/history', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const groupBy = req.query.groupBy === 'year' ? 'year' : 'month'
  res.json(getScannerStatsHistory(instanceId, groupBy))
})

// GET /api/scanner/stats/monthly?year=2026
router.get('/stats/monthly', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const year = parseInt(String(req.query.year ?? new Date().getFullYear()), 10)
  if (isNaN(year)) { res.status(400).json({ error: 'Invalid year' }); return }
  res.json(getScannerStatsByMonth(instanceId, year))
})

// GET /api/scanner/stats/daily?year=2026&month=5
router.get('/stats/daily', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const now = new Date()
  const year = parseInt(String(req.query.year ?? now.getFullYear()), 10)
  const month = parseInt(String(req.query.month ?? now.getMonth() + 1), 10)
  if (isNaN(year) || isNaN(month) || month < 1 || month > 12) {
    res.status(400).json({ error: 'Invalid year or month' })
    return
  }
  res.json(getScannerStatsByDay(instanceId, year, month))
})

// GET /api/scanner/scan-results — latest stored per-account results. The
// scanner overwrites these on every successful full run, so this returns the
// snapshot from the most recent completed scan only.
router.get('/scan-results', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json(getAccountScanResults(instanceId))
})

// GET /api/scanner/scan-results/:accountId — single account's latest result,
// or null if the account wasn't in the most recent scan. Used by the account
// detail page to surface scoring reasons.
router.get('/scan-results/:accountId', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const accountId = String(req.params.accountId)
  res.json(getAccountScanResult(instanceId, accountId))
})

// DELETE /api/scanner/scan-results/:accountId — drop a single row. Used after
// a Reject from the panel so the deleted Mastodon account doesn't reappear
// on the next page reload (the next scan would prune it anyway).
router.delete('/scan-results/:accountId', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const accountId = String(req.params.accountId)
  const removed = deleteAccountScanResult(instanceId, accountId)
  res.json({ ok: true, removed })
})

// GET /api/scanner/status
router.get('/status', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const enabled = getScannerEnabled(instanceId)
  const { isScanning } = getScannerState(instanceId)
  res.json({ enabled, is_scanning: isScanning })
})

// GET /api/scanner/stream — SSE stream; pushes config payloads on state change
router.get('/stream', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders()

  res.write(`data: ${JSON.stringify(buildScannerStatePayload(instanceId))}\n\n`)

  const cleanup = registerSseClient(instanceId, res)
  const heartbeat = setInterval(() => { try { res.write(': keepalive\n\n') } catch { /* ignore */ } }, 25_000)

  req.on('close', () => { clearInterval(heartbeat); cleanup() })
})

// GET /api/scanner/config
router.get('/config', (req: Request, res: Response) => {
  res.json(buildScannerStatePayload(req.session!.instance.id))
})

// POST /api/scanner/clear-orphan-tokens — removes every stored token for the
// caller's instance whose owning session has expired (or never existed). The
// caller's own current token is always preserved.
router.post('/clear-orphan-tokens', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const myTokenId = req.session!.token.id
  const removed = clearOrphanTokensForInstance(instanceId, myTokenId)
  broadcastConfig(instanceId, buildScannerStatePayload(instanceId))
  res.json({ ok: true, removed })
})

// POST /api/scanner/config — Mastodon admin/moderator only (per-instance).
// When adding new scoring-relevant fields here, also add them to
// buildPreviewConfig() above so /preview honours unsaved edits.
router.post('/config', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const body = req.body as Record<string, unknown>
  const prevConfig = getOrCreateScannerConfig(instanceId)

  // Thresholds must stay strictly ordered: silence < freeze < suspend, so a
  // freeze never fires on an account that would only warrant a silence (and
  // likewise for suspend vs. freeze). The constraint only applies to ENABLED
  // thresholds — a disabled threshold's stored value can't block a save.
  const t = validateAndNormalizeThresholds(body, prevConfig)
  if ('error' in t) { res.status(400).json({ error: t.error }); return }
  const { silence, freeze, suspend } = t.normalized

  const patch: ConfigPatch = {}
  const wpPatch = patch as AnyPatch

  applyBool(wpPatch, body.enabled, 'enabled', D.enabled)
  applyBool(wpPatch, body.interval_enabled, 'interval_enabled', D.interval_enabled)
  applyIntInRange(wpPatch, body.interval_minutes, 'interval_minutes', 1, 10080, D.interval_minutes)

  // Threshold values come from the normalized triple, not the raw body — a
  // disabled threshold may have been silently clamped to fit its neighbors.
  // Only write when the normalized value differs from what's already stored.
  if (silence !== prevConfig.silence_threshold) patch.silence_threshold = stored(silence, D.silence_threshold)
  applyBool(wpPatch, body.silence_enabled, 'silence_enabled', D.silence_enabled)
  if (freeze !== prevConfig.freeze_threshold) patch.freeze_threshold = stored(freeze, D.freeze_threshold)
  applyBool(wpPatch, body.freeze_enabled, 'freeze_enabled', D.freeze_enabled)
  if (suspend !== prevConfig.suspend_threshold) patch.suspend_threshold = stored(suspend, D.suspend_threshold)
  applyBool(wpPatch, body.suspend_enabled, 'suspend_enabled', D.suspend_enabled)

  applyIntInRange(wpPatch, body.max_account_age_days, 'max_account_age_days', 1, 365, D.max_account_age_days)
  if ('timezone' in body) {
    const tz = (body.timezone ?? null) as string | null
    if (tz === null || isValidTimezone(tz)) patch.timezone = tz
  }

  // Standard enabled/score pairs — most scanner signals follow this shape.
  for (const [base, eDef, sDef] of SCORE_FIELDS) {
    applyBool(wpPatch, body[`${base}_enabled`], `${base}_enabled`, eDef)
    applyIntInRange(wpPatch, body[`${base}_score`], `${base}_score`, 1, 100, sDef)
  }
  applyBool(wpPatch, body.ipqs_email_fraud_enabled, 'ipqs_email_fraud_enabled', D.ipqs_email_fraud_enabled)
  applyBool(wpPatch, body.ipqs_ip_fraud_enabled, 'ipqs_ip_fraud_enabled', D.ipqs_ip_fraud_enabled)
  applyBool(wpPatch, body.ipqs_ip_country_enabled, 'ipqs_ip_country_enabled', D.ipqs_ip_country_enabled)

  for (const key of CUSTOM_LIST_FIELDS) applyStringArray(patch, body, key)
  applyFraudBands(patch, body, 'ipqs_email_fraud_bands')
  applyFraudBands(patch, body, 'ipqs_ip_fraud_bands')
  if ('ipqs_ip_country_entries' in body) {
    const entries = body.ipqs_ip_country_entries
    if (entries === null || entries === undefined) {
      patch.ipqs_ip_country_entries = null
    } else if (isCountryEntryArray(entries)) {
      const deduped = [...new Map(entries.map((e) => [e.code, e])).values()]
      patch.ipqs_ip_country_entries = deduped.length > 0 ? deduped : null
    }
  }

  if ('commercial_keyword_lists' in body) {
    const v = (body.commercial_keyword_lists ?? null) as unknown
    if (isValidCommercialKeywordLists(v)) patch.commercial_keyword_lists = v
  }
  if ('custom_keyword_groups' in body) {
    const v = (body.custom_keyword_groups ?? null) as unknown
    if (isValidCustomKeywordGroups(v)) patch.custom_keyword_groups = v
  }

  if ('username_signals' in body && isValidSignalConfig(body.username_signals)) patch.username_signals = body.username_signals as UsernameSignalsConfig
  if ('email_signals' in body && isValidSignalConfig(body.email_signals)) patch.email_signals = body.email_signals as EmailSignalsConfig
  if ('account_signals' in body && isValidSignalConfig(body.account_signals)) patch.account_signals = body.account_signals as AccountSignalsConfig
  if ('activity_signals' in body && isValidSignalConfig(body.activity_signals)) patch.activity_signals = body.activity_signals as ActivitySignalsConfig
  if ('post_signals' in body && isValidSignalConfig(body.post_signals)) patch.post_signals = body.post_signals as PostSignalsConfig
  if ('ip_signals' in body && isValidSignalConfig(body.ip_signals)) patch.ip_signals = body.ip_signals as IpSignalsConfig

  // Scope guard: posting statuses requires write:statuses, and auto-actions
  // require admin:write. Both are checked against the scanner's chosen token.
  const enablingAutoAction = body.silence_enabled === true || body.freeze_enabled === true || body.suspend_enabled === true
  if (body.welcome_post_enabled === true || enablingAutoAction) {
    const scannerToken = getLatestTokenForInstance(instanceId)
    const needsWriteStatuses = body.welcome_post_enabled === true && !tokenHasScope(scannerToken?.scope, 'write:statuses')
    const needsAdminWrite = enablingAutoAction && !tokenHasScope(scannerToken?.scope, 'admin:write')
    if (needsWriteStatuses || needsAdminWrite) {
      const preferredId = getScannerPreferredTokenId(instanceId)
      const isPreferred = scannerToken != null && preferredId === scannerToken.id
      const tokenLabel = isPreferred
        ? `The bot scanner token (@${scannerToken.username ?? 'unknown'})`
        : `Your token (@${scannerToken?.username ?? 'unknown'})`
      const needed = needsAdminWrite ? 'admin:write' : 'write:statuses'
      const purpose = needsAdminWrite ? 'take auto-actions on accounts' : 'post welcome statuses'
      res.status(403).json({
        error: 'elevation_required',
        needed,
        detail: `${tokenLabel} needs write access to ${purpose}.`,
        code: needsAdminWrite ? 'missing_admin_write_scope' : 'missing_write_statuses_scope',
      })
      return
    }
  }

  applyBool(wpPatch, body.welcome_post_enabled, 'welcome_post_enabled', D.welcome_post_enabled)
  if ('welcome_post_template' in body) {
    // Empty or whitespace-only normalized to null so scanner falls back to
    // the default template. 480-char cap leaves headroom under Mastodon's
    // 500-char status limit for @username expansion.
    const trimmed = typeof body.welcome_post_template === 'string' ? body.welcome_post_template.trim() : ''
    if (trimmed.length > 480) {
      res.status(400).json({ error: 'Welcome post template must be 480 characters or fewer.' })
      return
    }
    patch.welcome_post_template = trimmed.length > 0 ? trimmed : null
  }
  const vis = body.welcome_post_visibility
  if (vis === 'public' || vis === 'unlisted' || vis === 'private' || vis === 'direct') {
    // Mirror the stored() pattern for strings: NULL == "use the code default"
    // (defined as 'unlisted' in getOrCreateScannerConfig).
    patch.welcome_post_visibility = vis === 'unlisted' ? null : vis
  }
  applyIntInRange(wpPatch, body.welcome_post_min_interaction_seconds, 'welcome_post_min_interaction_seconds', 1, 3600, D.welcome_post_min_interaction_seconds)
  applyBool(wpPatch, body.welcome_post_too_fast_reply_enabled, 'welcome_post_too_fast_reply_enabled', D.welcome_post_too_fast_reply_enabled)
  applyIntInRange(wpPatch, body.welcome_post_too_fast_reply_score, 'welcome_post_too_fast_reply_score', 1, 100, D.welcome_post_too_fast_reply_score)
  applyBool(wpPatch, body.welcome_post_too_fast_fav_enabled, 'welcome_post_too_fast_fav_enabled', D.welcome_post_too_fast_fav_enabled)
  applyIntInRange(wpPatch, body.welcome_post_too_fast_fav_score, 'welcome_post_too_fast_fav_score', 1, 100, D.welcome_post_too_fast_fav_score)
  applyBool(wpPatch, body.welcome_post_too_fast_boost_enabled, 'welcome_post_too_fast_boost_enabled', D.welcome_post_too_fast_boost_enabled)
  applyIntInRange(wpPatch, body.welcome_post_too_fast_boost_score, 'welcome_post_too_fast_boost_score', 1, 100, D.welcome_post_too_fast_boost_score)

  for (const key of ['silence_action_message', 'freeze_action_message', 'suspend_action_message'] as const) {
    if (!(key in body)) continue
    const raw = body[key]
    if (raw !== null && typeof raw !== 'string') {
      res.status(400).json({ error: `${key} must be a string or null` })
      return
    }
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (trimmed.length > ACTION_MESSAGE_MAX_LENGTH) {
      res.status(400).json({ error: `${key} must be ${ACTION_MESSAGE_MAX_LENGTH} characters or fewer.` })
      return
    }
    patch[key] = trimmed.length > 0 ? trimmed : null
  }

  if (typeof body.public_scanner_profile === 'boolean') patch.public_scanner_profile = body.public_scanner_profile

  // IP-reputation vendor + per-vendor enabled flags live in instance_settings,
  // not the scanner_config row, but they're staged through the same Save
  // settings flow so behavior is consistent with the rest of the tab.
  // Vendor is the one field here that 400s on garbage rather than silently
  // ignoring — it used to live on a dedicated endpoint with that contract,
  // and a typo silently dropping the setting is worse UX than a hard error.
  const instanceUrl = req.session!.instance.instance_url
  if (body.ip_reputation_vendor !== undefined) {
    if (body.ip_reputation_vendor !== 'ipqs' && body.ip_reputation_vendor !== 'abuseipdb') {
      res.status(400).json({ error: 'ip_reputation_vendor must be "ipqs" or "abuseipdb"' }); return
    }
    setInstanceSetting(instanceUrl, 'ip_reputation_vendor', body.ip_reputation_vendor)
  }
  if (typeof body.ipqs_enabled === 'boolean') {
    setInstanceSetting(instanceUrl, 'ipqs_enabled', body.ipqs_enabled ? '1' : '0')
  }
  if (typeof body.abuseipdb_enabled === 'boolean') {
    setInstanceSetting(instanceUrl, 'abuseipdb_enabled', body.abuseipdb_enabled ? '1' : '0')
  }

  // The column is INTEGER NOT NULL DEFAULT 0 (matching public_scanner_profile),
  // so we can't go through applyBool/stored() — those return NULL when the
  // value equals the default, and a NULL write violates the constraint.
  if (typeof body.ephemeral_token_mode === 'boolean') patch.ephemeral_token_mode = body.ephemeral_token_mode

  // Invariant: ephemeral mode is incompatible with both the master scanner
  // enable AND scheduled interval polling.
  //   - interval_enabled: the scheduler has no token to use after logout, so
  //     it would just spam lastRunError.
  //   - enabled: with interval_enabled forced off and no stored token for the
  //     webhook handler to use either, "Automatic scanning = on" doesn't
  //     drive any real scans. Leaving it on is just a misleading UI state.
  //     The BYO API (/bot-scanner/run) is the supported trigger in ephemeral
  //     mode and ignores the enabled flag.
  // The UI already mirrors both forces client-side; these server-side guards
  // protect against direct API edits.
  const finalEphemeral = patch.ephemeral_token_mode ?? prevConfig.ephemeral_token_mode
  if (finalEphemeral) {
    patch.interval_enabled = stored(false, D.interval_enabled)
    patch.enabled = stored(false, D.enabled)
  }

  // updateScannerConfig recomputes the scanner write-intent flags
  // automatically when the patch touches welcome_post_enabled or any
  // auto-action toggle — no explicit recompute call needed here.
  updateScannerConfig(instanceId, patch)
  const config = getOrCreateScannerConfig(instanceId)

  // If we just turned ephemeral mode on, clear any stored tokens from prior
  // sessions in the same transaction-of-intent — otherwise the user would see
  // the orphan-token warning instantly on save, which is misleading (the
  // tokens predate the mode change). Preserve the caller's current token.
  if (config.ephemeral_token_mode && !prevConfig.ephemeral_token_mode) {
    clearOrphanTokensForInstance(instanceId, req.session!.token.id)
  }

  const schedulerChanged =
    config.enabled !== prevConfig.enabled ||
    config.interval_minutes !== prevConfig.interval_minutes ||
    config.interval_enabled !== prevConfig.interval_enabled

  if (schedulerChanged) {
    if (config.enabled) startScanner(instanceId)
    else stopScanner(instanceId)
  }

  broadcastConfig(instanceId, buildScannerStatePayload(instanceId))
  res.json({ ok: true, config })
})

// POST /api/scanner/clear-alerts — Mastodon admin/moderator only (per-instance)
router.post('/clear-alerts', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  clearScanAlerts(instanceId)
  clearScannerError(instanceId)
  broadcastConfig(instanceId, buildScannerStatePayload(instanceId))
  res.json({ ok: true })
})

// POST /api/scanner/run  — manual trigger
// POST /api/scanner/run?dry_run=true  — dry run (no changes made)
// POST /api/scanner/run — Mastodon admin/moderator only (per-instance)
const SCAN_RUN_DEBOUNCE_MS = parseInt(process.env.SCAN_RUN_DEBOUNCE_MS || '5000', 10)
router.post('/run', async (req: Request, res: Response) => {
  const dryRun = req.query.dry_run === 'true' || req.body?.dry_run === true
  const instanceId = req.session!.instance.id
  const { isScanning, lastRunAt } = getScannerState(instanceId)
  if (isScanning) {
    res.status(409).json({ error: 'Scan already in progress' })
    return
  }
  if (lastRunAt && Date.now() - lastRunAt.getTime() < SCAN_RUN_DEBOUNCE_MS) {
    res.status(429).json({ error: `Please wait at least ${Math.ceil(SCAN_RUN_DEBOUNCE_MS / 1000)} seconds between manual scans` })
    return
  }
  const result = await runScan(instanceId, dryRun)
  res.json(result)
})

// Per-instance debounce for /preview and /run-handles. The runScan /
// runScanByHandles in-flight lock already blocks concurrent requests, but
// back-to-back sequential calls would still let a user hammer the Mastodon +
// IPQS APIs. Mirrors the 5s guard on POST /run, but tracked separately so
// preview spam can't push out scheduled real runs. Timestamp is set in a
// finally after the scan completes so the 5s gap is measured from completion,
// not from start (a 30s scan + 5s debounce → next allowed at t=35, not t=5).
const lastPreviewAt = new Map<number, number>()
const PREVIEW_DEBOUNCE_MS = parseInt(process.env.PREVIEW_DEBOUNCE_MS || '5000', 10)

function isPreviewDebounced(instanceId: number): boolean {
  // Opportunistic cull while we're here — keeps the map bounded for
  // long-lived processes serving many instances.
  const now = Date.now()
  for (const [id, ts] of lastPreviewAt) {
    if (now - ts >= PREVIEW_DEBOUNCE_MS) lastPreviewAt.delete(id)
  }
  const prev = lastPreviewAt.get(instanceId)
  return prev != null && now - prev < PREVIEW_DEBOUNCE_MS
}

// POST /api/scanner/preview — dry run scored against the request body's config
// instead of the saved DB config. Accepts the same payload shape as POST /config.
// No DB writes — lets the UI preview unsaved settings without saving first.
router.post('/preview', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { isScanning, isDryRunning } = getScannerState(instanceId)
  if (isScanning || isDryRunning) {
    res.status(409).json({ error: 'Scan already in progress' })
    return
  }
  if (isPreviewDebounced(instanceId)) {
    res.status(429).json({ error: `Please wait at least ${Math.ceil(PREVIEW_DEBOUNCE_MS / 1000)} seconds between previews` })
    return
  }

  const body = req.body as Record<string, unknown>
  const baseConfig = getOrCreateScannerConfig(instanceId)
  const previewConfig = buildPreviewConfig(body, baseConfig)
  if ('error' in previewConfig) {
    res.status(400).json({ error: previewConfig.error })
    return
  }

  try {
    const result = await runScan(instanceId, true, { configOverride: previewConfig })
    res.json(result)
  } finally {
    lastPreviewAt.set(instanceId, Date.now())
  }
})

// POST /api/scanner/run-handles — dry-run scan for a specific list of handles.
// Mastodon admin/moderator only (per-instance). Always dry-run.
// Optional body field `config` (same shape as POST /config) scores against
// unsaved settings without saving them.
router.post('/run-handles', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { handles, config: configBody } = req.body as { handles?: unknown; config?: unknown }
  if (!Array.isArray(handles) || !handles.every((h) => typeof h === 'string')) {
    res.status(400).json({ error: 'handles must be an array of strings' })
    return
  }
  if (handles.length === 0) {
    res.status(400).json({ error: 'handles cannot be empty' })
    return
  }
  if (handles.length > 20) {
    res.status(400).json({ error: 'Up to 20 handles per request' })
    return
  }
  let configOverride: ScannerConfig | undefined
  if (configBody !== undefined && configBody !== null) {
    if (typeof configBody !== 'object' || Array.isArray(configBody)) {
      res.status(400).json({ error: 'config must be an object' })
      return
    }
    const baseConfig = getOrCreateScannerConfig(instanceId)
    const built = buildPreviewConfig(configBody as Record<string, unknown>, baseConfig)
    if ('error' in built) { res.status(400).json({ error: built.error }); return }
    configOverride = built
  }
  // Debounce both saved and unsaved handle dry-runs — either path hits the
  // Mastodon admin search endpoint and (when IPQS is on) the IPQS API.
  if (isPreviewDebounced(instanceId)) {
    res.status(429).json({ error: `Please wait at least ${Math.ceil(PREVIEW_DEBOUNCE_MS / 1000)} seconds between previews` })
    return
  }
  try {
    const result = await runScanByHandles(instanceId, handles, { configOverride })
    res.json(result)
  } finally {
    lastPreviewAt.set(instanceId, Date.now())
  }
})

// GET /api/scanner/token — returns current token user and all available tokens
router.get('/token', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const current = getLatestTokenForInstance(instanceId)
  const preferredId = getScannerPreferredTokenId(instanceId)
  const available = getTokensForInstance(instanceId)
  res.json({ current_token_id: current?.id ?? null, preferred_token_id: preferredId, username: current?.username ?? null, available })
})

// POST /api/scanner/token — set preferred token (or null to revert to latest)
router.post('/token', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { token_id } = req.body as { token_id: number | null }
  if (token_id !== null && typeof token_id !== 'number') {
    res.status(400).json({ error: 'token_id must be a number or null' })
    return
  }
  setScannerPreferredToken(instanceId, token_id)
  const current = getLatestTokenForInstance(instanceId)
  const available = getTokensForInstance(instanceId)
  res.json({ current_token_id: current?.id ?? null, preferred_token_id: token_id, username: current?.username ?? null, available })
})

function maskKey(key: string | null): string | null {
  return key ? `${'•'.repeat(Math.max(0, key.length - 4))}${key.slice(-4)}` : null
}

function getIpqsState(instanceUrl: string) {
  const key = getInstanceSetting(instanceUrl, 'ipqs_api_key')
  return { has_key: key !== null, masked_key: maskKey(key) }
}

// GET /api/scanner/ipqs-key
router.get('/ipqs-key', (req: Request, res: Response) => {
  res.json(getIpqsState(req.session!.instance.instance_url))
})

// POST /api/scanner/ipqs-key — Mastodon admin/moderator only (per-instance).
// Only manages the API key itself. The vendor toggle and the per-vendor
// enabled flag are staged through the main /config Save settings flow.
router.post('/ipqs-key', (req: Request, res: Response) => {
  const instanceUrl = req.session!.instance.instance_url
  const { api_key } = req.body as { api_key?: string | null }
  if (api_key !== undefined) {
    const value = typeof api_key === 'string' && api_key.trim().length > 0 ? api_key.trim() : null
    setInstanceSetting(instanceUrl, 'ipqs_api_key', value)
  }
  res.json({ ok: true, ...getIpqsState(instanceUrl) })
})

function getAbuseIpdbState(instanceUrl: string) {
  const key = getInstanceSetting(instanceUrl, 'abuseipdb_api_key')
  return { has_key: key !== null, masked_key: maskKey(key) }
}

// GET /api/scanner/abuseipdb-key
router.get('/abuseipdb-key', (req: Request, res: Response) => {
  res.json(getAbuseIpdbState(req.session!.instance.instance_url))
})

// POST /api/scanner/abuseipdb-key — Mastodon admin/moderator only (per-instance).
// Only manages the API key itself; see /ipqs-key note above.
router.post('/abuseipdb-key', (req: Request, res: Response) => {
  const instanceUrl = req.session!.instance.instance_url
  const { api_key } = req.body as { api_key?: string | null }
  if (api_key !== undefined) {
    const value = typeof api_key === 'string' && api_key.trim().length > 0 ? api_key.trim() : null
    // AbuseIPDB keys are 80-char lowercase hex; reject obvious paste errors but
    // tolerate format drift by only enforcing a sane length range.
    if (value !== null && (value.length < 40 || value.length > 200)) {
      res.status(400).json({ error: 'AbuseIPDB API key looks malformed (expected ~80 characters)' }); return
    }
    setInstanceSetting(instanceUrl, 'abuseipdb_api_key', value)
  }
  res.json({ ok: true, ...getAbuseIpdbState(instanceUrl) })
})

function getWebhookUrl(instanceId: number): string | null {
  const base = process.env.APP_URL?.replace(/\/$/, '')
  return base ? `${base}/webhooks/${instanceId}` : null
}

// GET /api/scanner/webhook
router.get('/webhook', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const config = getOrCreateScannerConfig(instanceId)
  res.json({
    webhook_active: config.webhook_secret !== null,
    webhook_url: getWebhookUrl(instanceId),
    webhook_base_url_configured: Boolean(process.env.APP_URL),
  })
})

// POST /api/scanner/webhook/secret — save the secret shown by Mastodon's admin UI.
// Mastodon admin/moderator only (per-instance).
router.post('/webhook/secret', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { secret } = req.body as { secret?: string }
  if (!secret || typeof secret !== 'string' || secret.trim().length === 0) {
    res.status(400).json({ error: 'Secret is required' }); return
  }
  updateScannerConfig(instanceId, { webhook_secret: secret.trim() })
  broadcastConfig(instanceId, buildScannerStatePayload(instanceId))
  res.json({ ok: true, webhook_url: getWebhookUrl(instanceId) })
})

// POST /api/scanner/webhook/disable — clear the webhook secret.
// Mastodon admin/moderator only (per-instance).
router.post('/webhook/disable', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  updateScannerConfig(instanceId, { webhook_secret: null })
  broadcastConfig(instanceId, buildScannerStatePayload(instanceId))
  res.json({ ok: true })
})

// GET /api/scanner/test-suite/status
router.get('/test-suite/status', (_req: Request, res: Response) => {
  const all = getTestAccounts()
  const labeled = all.filter(t => t.label !== null).length
  res.json({ available: all.length > 0, total: all.length, labeled })
})

// POST /api/scanner/test-suite/run — score all labeled test accounts and return results.
// Mastodon admin/moderator only (per-instance — uses the caller's scanner config).
router.post('/test-suite/run', async (req: Request, res: Response) => {
  const labeled = getLabeledTestAccounts()
  if (labeled.length === 0) {
    res.status(400).json({ error: 'No labeled accounts in the database. Import test accounts or label some in the Test Accounts admin tab.' })
    return
  }

  const instanceId = req.session!.instance.id
  const instanceUrl = req.session!.instance.instance_url
  const config = getOrCreateScannerConfig(instanceId)
  const { apiKey: ipqsApiKey, vendor: ipVendor } = getActiveIpReputationConfig(instanceUrl)

  const currentOptions = buildScoringOptions(config, ipqsApiKey, ipVendor)

  const seenIps = new Map<string, number>()
  const seenDisplayNames = new Map<string, number>()
  for (const t of labeled) {
    const ips = t.account.ips?.length ? t.account.ips.map((e) => e.ip) : (t.account.ip ? [t.account.ip] : [])
    const buckets = new Set(ips.map(ipBucket))
    for (const bucket of buckets) seenIps.set(bucket, (seenIps.get(bucket) ?? 0) + 1)
    const dn = t.account.account.display_name.trim().toLowerCase()
    if (dn) seenDisplayNames.set(dn, (seenDisplayNames.get(dn) ?? 0) + 1)
  }

  const accountResults: TestSuiteAccountResult[] = await Promise.all(labeled.map(async (t) => {
    const prefetched = t.cached
    const account = t.age_offset_seconds !== null
      ? { ...t.account, created_at: new Date(Date.now() - t.age_offset_seconds * 1000).toISOString() }
      : t.account

    const [defaultResult, currentResult] = await Promise.all([
      scoreAccount(account, null, instanceUrl, '', config.timezone, seenIps, seenDisplayNames, { ...DEFAULT_SCORING_OPTIONS, prefetched }),
      scoreAccount(account, null, instanceUrl, '', config.timezone, seenIps, seenDisplayNames, { ...currentOptions, prefetched }),
    ])

    const default_action = predictedAction(defaultResult.score, DEFAULT_THRESHOLDS)
    const current_action = predictedAction(currentResult.score, config)

    const default_correct = t.label === null ? null
      : t.label === 'flag' ? default_action !== 'none'
      : default_action === 'none'

    const current_correct = t.label === null ? null
      : t.label === 'flag' ? current_action !== 'none'
      : current_action === 'none'

    return {
      account_id: t.account.id,
      username: t.account.username,
      email: t.account.email ?? null,
      label: t.label,
      note: t.note,
      default_score: defaultResult.score,
      default_reasons: defaultResult.reasons,
      default_action,
      current_score: currentResult.score,
      current_reasons: currentResult.reasons,
      current_action,
      default_correct,
      current_correct,
    } satisfies TestSuiteAccountResult
  }))

  function computeMetrics(results: TestSuiteAccountResult[], actionField: 'default_action' | 'current_action'): TestSuiteMetrics {
    let tp = 0, fp = 0, tn = 0, fn = 0
    for (const r of results) {
      if (r.label === null) continue
      const flagged = r[actionField] !== 'none'
      if (r.label === 'flag' && flagged) tp++
      else if (r.label === 'pass' && flagged) fp++
      else if (r.label === 'pass' && !flagged) tn++
      else if (r.label === 'flag' && !flagged) fn++
    }
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0
    const f1 = precision + recall > 0 ? 2 * precision * recall / (precision + recall) : 0
    return { tp, fp, tn, fn, precision: Math.round(precision * 1000) / 1000, recall: Math.round(recall * 1000) / 1000, f1: Math.round(f1 * 1000) / 1000 }
  }

  const result: TestSuiteResult = {
    accounts: accountResults,
    default_metrics: computeMetrics(accountResults, 'default_action'),
    current_metrics: computeMetrics(accountResults, 'current_action'),
  }

  res.json(result)
})

// Strictly normalises a user-submitted feedback entry into a DryRunEntry shape.
// Anything off-schema is dropped — guards downstream rendering against XSS.
function sanitizeFeedbackEntry(input: unknown): DryRunEntry | null {
  if (!input || typeof input !== 'object') return null
  const r = input as Record<string, unknown>
  const str = (v: unknown, max = 2000): string => typeof v === 'string' ? v.slice(0, max) : ''
  const nstr = (v: unknown, max = 2000): string | null => typeof v === 'string' ? v.slice(0, max) : null
  const num = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) ? v : 0
  const bool = (v: unknown): boolean => v === true
  const action = (v: unknown): DryRunEntry['predicted_action'] =>
    v === 'silenced' || v === 'frozen' || v === 'suspended' ? v : 'none'

  const status = (r.account_status ?? {}) as Record<string, unknown>
  const ipsArr = Array.isArray(r.ips) ? r.ips.slice(0, 50) : []
  const fieldsArr = Array.isArray(r.profile_fields) ? r.profile_fields.slice(0, 20) : []
  const reasonsArr = Array.isArray(r.reasons) ? r.reasons.slice(0, 50) : []

  return {
    account_id: str(r.account_id, 64),
    username: str(r.username, 200),
    email: str(r.email, 320),
    score: num(r.score),
    raw_score: num(r.raw_score),
    reasons: reasonsArr.map((x) => str(x, 500)),
    predicted_action: action(r.predicted_action),
    account_status: {
      suspended: bool(status.suspended),
      silenced: bool(status.silenced),
      disabled: bool(status.disabled),
      approved: bool(status.approved),
      confirmed: bool(status.confirmed),
    },
    created_at: str(r.created_at, 64),
    domain: nstr(r.domain, 253),
    ip: nstr(r.ip, 64),
    ip_country_code: typeof r.ip_country_code === 'string' && /^[A-Z]{2}$/.test(r.ip_country_code) ? r.ip_country_code : null,
    ips: ipsArr.map((e) => {
      const o = (e ?? {}) as Record<string, unknown>
      return { ip: str(o.ip, 64), used_at: str(o.used_at, 64) }
    }),
    invite_request: nstr(r.invite_request, 2000),
    display_name: str(r.display_name, 200),
    bio: str(r.bio, 4000),
    avatar: str(r.avatar, 500),
    header: str(r.header, 500),
    bot: bool(r.bot),
    profile_fields: fieldsArr.map((f) => {
      const o = (f ?? {}) as Record<string, unknown>
      return { name: str(o.name, 200), value: str(o.value, 2000), verified_at: nstr(o.verified_at, 64) }
    }),
    followers_count: num(r.followers_count),
    following_count: num(r.following_count),
    statuses_count: num(r.statuses_count),
    last_status_at: nstr(r.last_status_at, 64),
    dns: null,
  }
}

// POST /api/scanner/feedback — submit feedback on a scanned account
router.post('/feedback', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { entry, note } = req.body as { entry?: unknown; note?: unknown }
  const sanitized = sanitizeFeedbackEntry(entry)
  if (!sanitized) {
    res.status(400).json({ error: 'entry is required' }); return
  }
  if (note !== undefined && typeof note !== 'string') {
    res.status(400).json({ error: 'note must be a string' }); return
  }
  saveFeedback(instanceId, sanitized, (note as string)?.slice(0, 2000) ?? '')
  res.json({ ok: true })
})

// GET /api/scanner/feedback — list feedback submissions across ALL instances.
// App-admin/owner only: this is cross-tenant data (we use it to tune the
// scanner globally), not a Mastodon admin's own per-instance scanner state.
router.get('/feedback', (req: Request, res: Response) => {
  if (!requireAppAdminOrOwner(req, res)) return
  res.json(getFeedback())
})

// GET /api/scanner/actions — paginated log of actions taken by the scanner
router.get('/actions', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const accountId = req.query.account_id as string | undefined
  if (accountId) {
    res.json(getScannerActionsForAccount(instanceId, accountId))
    return
  }
  const limit = Math.min(Math.max(1, parseInt(req.query.limit as string, 10) || 50), 100)
  const offset = Math.max(0, parseInt(req.query.offset as string, 10) || 0)
  res.json(getScannerActionLog(instanceId, limit, offset))
})

export default router
