// ─── Audience: per-instance scanner functionality for the *Mastodon*
// admins/moderators who are this app's customers. Do NOT add
// `requireAppAdminOrOwner` here — that's for cross-tenant app-admin
// actions only.
import { Router, Request, Response } from 'express'
import { isSessionLive, getOrCreateScannerConfig, updateScannerConfig, getScannerEnabled, getInstanceSetting, setInstanceSetting, clearScanAlerts, getScannerActionLog, getScannerActionsForAccount, getScannerToken, getScannerPreferredTokenId, setScannerPreferredToken, isUsableToken, clearOrphanTokensForInstance } from './db/index.js'
import { startScanner, disableScanner, runScan, runScanByHandles, runScanForAccountId, getScannerState, clearScannerError, buildScannerStatePayload, withTokenFate, willDeleteTokenOnLogout, broadcastState, noScannerAccountMessage } from './scanner.js'
import { registerSseClient, startSseHeartbeat } from './scanner-sse.js'
import { getSessionIdFromRequest } from './auth.js'
import { ACTION_MESSAGE_MAX_LENGTH } from '../shared/scanner-defaults.js'
import { changedChecks, type EmailSignalsConfig } from '../shared/scanner-signal-configs.js'
import { SCANNER_CONFIG_DEFAULTS as D, MAX_ACCOUNT_AGE_DAYS_LIMIT } from './db/scanner-config-defaults.js'
import { tokenHasScope } from '../shared/scope.js'
import {
  stored, applyBool, applyIntInRange, isValidTimezone, validatePendingThresholds, mergeFlatSignalGroups, keepStoredStopForumSpamOptions,
  CUSTOM_LIST_FIELDS, applyStringArray, NESTED_SIGNAL_GROUPS, resolveNestedSignalGroup,
  validateAndNormalizeThresholds, isValidCommercialKeywordLists, isValidCustomKeywordGroups,
  applyBuiltInCommercialKeywordListChanges, buildPreviewConfig,
} from './scanner-config-patch.js'
import type { AnyPatch, ConfigPatch } from './scanner-config-patch.js'
import type { ScannerConfig } from './db/scanner-config.js'
import { getScannerEntitlements, applyCustomListEntitlement, getEntitledScoringConfig, effectiveIntervalMinutes, type ScannerEntitlements } from './entitlements-hooks.js'
import type { Token } from './db/sessions.js'
import { nowUnix } from './db/time.js'
import { reportSettingDiff } from './setting-change-hooks.js'
import { isDryRunScanRequest, isNarrowed, parseDryRunTarget } from './scanner-dry-run.js'
import { rememberDryRun } from './dry-run-scores.js'
import { instanceHost } from '../shared/dry-run-filter.js'
import statsRouter from './scanner-stats-routes.js'
import keysRouter from './scanner-keys-routes.js'

const router = Router()

// The settings that decide whether registrant data goes to a third party,
// with unset values resolved to their defaults (see setting-change-hooks.ts),
// plus whether automatic scanning is on at all.
function thirdPartySettings(config: ScannerConfig, instanceUrl: string): Record<string, string | null> {
  return {
    'scanner.enabled': String(config.enabled),
    'stop_forum_spam.enabled': String(config.email_signals.stopForumSpam.enabled),
    'stop_forum_spam.hash_email': String(config.email_signals.stopForumSpam.hashEmail),
    'stop_forum_spam.region': getInstanceSetting(instanceUrl, 'sfs_region') === 'eu' ? 'eu' : 'global',
    'gravatar.enabled': String(config.email_signals.gravatar.enabled),
    'tor_exit.enabled': String(config.ip_signals.torExit.enabled),
    'ip_reputation.vendor': getInstanceSetting(instanceUrl, 'ip_reputation_vendor') === 'abuseipdb' ? 'abuseipdb' : 'ipqs',
    'ipqs.enabled': String(getInstanceSetting(instanceUrl, 'ipqs_enabled') !== '0'),
    'abuseipdb.enabled': String(getInstanceSetting(instanceUrl, 'abuseipdb_enabled') !== '0'),
  }
}

router.use(statsRouter)
router.use(keysRouter)

// With no account chosen yet, the scanner runs as whoever switches it on or
// runs a scan. True if that made the session's token the scanner's account.
function adoptScannerAccount(req: Request): boolean {
  const { instance, token } = req.session!
  if (getScannerPreferredTokenId(instance.id) !== null || !isUsableToken(instance.id, token.id)) return false
  setScannerPreferredToken(instance.id, token.id)
  broadcastState(instance.id)
  return true
}

// GET /api/scanner/status
router.get('/status', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const enabled = getScannerEnabled(instanceId)
  const { isScanning } = getScannerState(instanceId)
  res.json({ enabled, is_scanning: isScanning })
})

// GET /api/scanner/stream — SSE stream; pushes config payloads on state change
router.get('/stream', (req: Request, res: Response) => {
  // instanceId comes from the authenticated session (not request input), and
  // it flows into a JSON-encoded SSE data frame below, not HTML — there's no
  // injection sink here. This rule reports two separate matches for the same
  // false positive (the taint source here, and the res.write sink below), so
  // both need their own suppression.
  const instanceId = req.session!.instance.id // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders()

  res.write(`data: ${JSON.stringify(withTokenFate(buildScannerStatePayload(instanceId), instanceId, req.session!.token.id))}\n\n`) // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss

  const cleanup = registerSseClient(instanceId, res, req.session!.token.id)
  const sessionId = getSessionIdFromRequest(req)
  const stopHeartbeat = startSseHeartbeat(res, async () => sessionId != null && await isSessionLive(sessionId))

  req.on('close', () => { stopHeartbeat(); cleanup() })
})

// GET /api/scanner/config
router.get('/config', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json(withTokenFate(buildScannerStatePayload(instanceId), instanceId, req.session!.token.id))
})

// POST /api/scanner/clear-orphan-tokens — removes every stored token for the
// caller's instance whose owning session has expired (or never existed). The
// caller's own current token is always preserved.
router.post('/clear-orphan-tokens', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const myTokenId = req.session!.token.id
  const removed = clearOrphanTokensForInstance(instanceId, myTokenId)
  broadcastState(instanceId)
  res.json({ ok: true, removed })
})

type Body = Record<string, unknown>
interface RouteError { status: number; body: Record<string, unknown> }

function applyKeywordListFields(patch: ConfigPatch, body: Body, prevConfig: ScannerConfig, entitlements: ScannerEntitlements): void {
  // Custom lists/keyword groups are a plan entitlement — silently drop
  // these fields when ungated, same convention as an out-of-range value.
  // Not the primary enforcement (scanner.ts strips stale saved values at
  // scoring time regardless), just avoids a "saved but silently ignored"
  // UX while gated.
  if (entitlements.customListsEnabled) {
    for (const key of CUSTOM_LIST_FIELDS) applyStringArray(patch, body, key)

    if ('custom_keyword_groups' in body) {
      const v = (body.custom_keyword_groups ?? null) as unknown
      if (isValidCustomKeywordGroups(v)) patch.custom_keyword_groups = v
    }
  }

  // commercial_keyword_lists is not all-or-nothing: built-in lists (en/vi/ru)
  // can still be toggled/scored without custom-list access. When ungated,
  // the client only ever saw the restricted GET view, so its submission
  // can't be trusted as the new source of truth; merge only the editable
  // bits onto what's stored instead of overwriting real custom content.
  if ('commercial_keyword_lists' in body) {
    const v = (body.commercial_keyword_lists ?? null) as unknown
    if (isValidCommercialKeywordLists(v)) {
      patch.commercial_keyword_lists = entitlements.customListsEnabled
        ? v
        : applyBuiltInCommercialKeywordListChanges(prevConfig.commercial_keyword_lists, v)
    }
  }
}

function applySignalGroupChanges(patch: ConfigPatch, body: Body, prevConfig: ScannerConfig, entitlements: ScannerEntitlements): void {
  // Each signal group is resolved in full, the same way as /preview, but only
  // the checks this save changed are stored (see updateScannerConfig).
  const resolved: Record<string, object> = { ...mergeFlatSignalGroups(prevConfig, body) }
  if (resolved.email_signals) {
    resolved.email_signals = keepStoredStopForumSpamOptions(resolved.email_signals as EmailSignalsConfig, prevConfig.email_signals)
  }
  for (const entry of NESTED_SIGNAL_GROUPS) {
    if (entry.key in body) resolved[entry.key] = resolveNestedSignalGroup(entry, prevConfig[entry.key], body[entry.key])
  }
  // misc_signals.mxCustomProviders is a custom-list entitlement (an
  // admin-authored scored host list), same category as CUSTOM_LIST_FIELDS
  // above, but it rides inside the generic NESTED_SIGNAL_GROUPS merge, so
  // it needs its own guard when ungated — otherwise it'd save fine even
  // though the client visually locks this exact control. Left as stored,
  // so an upgrade brings the entries back.
  if (!entitlements.customListsEnabled && resolved.misc_signals) {
    resolved.misc_signals = { ...resolved.misc_signals, mxCustomProviders: prevConfig.misc_signals.mxCustomProviders }
  }
  for (const [key, next] of Object.entries(resolved)) {
    const changes = changedChecks(prevConfig[key as keyof ScannerConfig] as object, next)
    if (changes) (patch as Record<string, unknown>)[key] = changes
  }
}

// Refuses a save that turns on auto-actions when the account the scanner runs as can't take them.
function autoActionScopeError(
  body: Body,
  prevConfig: ScannerConfig,
  instanceId: string,
  callerToken: Token,
  { willBeEnabled, willBeEphemeral, adoptsCaller }: { willBeEnabled: boolean; willBeEphemeral: boolean; adoptsCaller: boolean },
): RouteError | null {
  // Auto-actions need admin:write, but only once the scanner can run
  // unattended (willBeEnabled) and isn't in ephemeral/BYO mode. Computed
  // against effective (merged with prevConfig) values, not just this
  // request's body — otherwise enabling an auto-action and enabling the
  // scanner in two separate requests would dodge the check, since neither
  // request alone would show both conditions true.
  const effectiveSilenceEnabled = typeof body.silence_enabled === 'boolean' ? body.silence_enabled : prevConfig.silence_enabled
  const effectiveFreezeEnabled = typeof body.freeze_enabled === 'boolean' ? body.freeze_enabled : prevConfig.freeze_enabled
  const effectiveSuspendEnabled = typeof body.suspend_enabled === 'boolean' ? body.suspend_enabled : prevConfig.suspend_enabled
  const effectiveRejectEnabled = typeof body.reject_enabled === 'boolean' ? body.reject_enabled : prevConfig.reject_enabled
  const effectiveApproveEnabled = typeof body.approve_enabled === 'boolean' ? body.approve_enabled : prevConfig.approve_enabled
  const enablingAutoAction = effectiveSilenceEnabled === true || effectiveFreezeEnabled === true
    || effectiveSuspendEnabled === true || effectiveRejectEnabled === true || effectiveApproveEnabled === true
  if (!(enablingAutoAction && !willBeEphemeral && willBeEnabled)) return null
  const scannerToken = adoptsCaller ? callerToken : getScannerToken(instanceId)
  if (!scannerToken) {
    // A chosen account that's signed out, or unusable, says so rather than "choose one".
    return {
      status: 409,
      body: {
        error: getScannerPreferredTokenId(instanceId) !== null
          ? noScannerAccountMessage(instanceId)
          : 'The bot scanner has no account it can run as. Choose one before turning on auto-actions.',
      },
    }
  }
  if (!tokenHasScope(scannerToken.scope, 'admin:write')) {
    const tokenLabel = adoptsCaller
      ? `Your token (@${scannerToken.username ?? 'unknown'})`
      : `The bot scanner's account (@${scannerToken.username ?? 'unknown'})`
    return {
      status: 403,
      body: {
        error: 'elevation_required',
        needed: 'admin:write',
        detail: `${tokenLabel} needs write access to take auto-actions on accounts.`,
        code: 'missing_admin_write_scope',
      },
    }
  }
  return null
}

// Returns an error message, or null once every action message in the body is in the patch.
function applyActionMessages(patch: ConfigPatch, body: Body): string | null {
  for (const key of ['silence_action_message', 'freeze_action_message', 'suspend_action_message'] as const) {
    if (!(key in body)) continue
    const raw = body[key]
    if (raw !== null && typeof raw !== 'string') {
      return `${key} must be a string or null`
    }
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (trimmed.length > ACTION_MESSAGE_MAX_LENGTH) {
      return `${key} must be ${ACTION_MESSAGE_MAX_LENGTH} characters or fewer.`
    }
    patch[key] = trimmed.length > 0 ? trimmed : null
  }
  return null
}

// IP-reputation vendor + flags live in instance_settings, staged
// through the same Save flow for consistency. Vendor 400s on garbage
// rather than silently ignoring it — a leftover contract from when it
// had its own dedicated endpoint.
const isIpReputationVendor = (v: unknown): v is 'ipqs' | 'abuseipdb' => v === 'ipqs' || v === 'abuseipdb'
const isSfsRegion = (v: unknown): v is 'global' | 'eu' => v === 'global' || v === 'eu'

// Returns an error message and writes nothing, or writes the settings and returns null.
// Both are validated before either is written: a 400 must not leave a
// half-applied, unrecorded change behind.
function saveVendorSettings(instanceUrl: string, body: Body): string | null {
  if (body.ip_reputation_vendor !== undefined && !isIpReputationVendor(body.ip_reputation_vendor)) {
    return 'ip_reputation_vendor must be "ipqs" or "abuseipdb"'
  }
  if (body.sfs_region !== undefined && !isSfsRegion(body.sfs_region)) {
    return 'sfs_region must be "global" or "eu"'
  }
  if (isIpReputationVendor(body.ip_reputation_vendor)) {
    setInstanceSetting(instanceUrl, 'ip_reputation_vendor', body.ip_reputation_vendor)
  }
  if (typeof body.ipqs_enabled === 'boolean') {
    setInstanceSetting(instanceUrl, 'ipqs_enabled', body.ipqs_enabled ? '1' : '0')
  }
  if (typeof body.abuseipdb_enabled === 'boolean') {
    setInstanceSetting(instanceUrl, 'abuseipdb_enabled', body.abuseipdb_enabled ? '1' : '0')
  }
  if (isSfsRegion(body.sfs_region)) {
    setInstanceSetting(instanceUrl, 'sfs_region', body.sfs_region)
  }
  return null
}

// POST /api/scanner/config — Mastodon admin/moderator only (per-instance).
// When adding new scoring-relevant fields here, also add them to
// buildPreviewConfig() in scanner-config-patch.ts so /preview honours unsaved edits.
router.post('/config', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const body = req.body as Record<string, unknown>
  const prevConfig = getOrCreateScannerConfig(instanceId)
  const prevThirdParty = thirdPartySettings(prevConfig, req.session!.instance.instance_url)

  // Thresholds must stay strictly ordered: silence < freeze < suspend, so a
  // freeze never fires on an account that would only warrant a silence (and
  // likewise for suspend vs. freeze). The constraint only applies to ENABLED
  // thresholds — a disabled threshold's stored value can't block a save.
  const t = validateAndNormalizeThresholds(body, prevConfig)
  if ('error' in t) { res.status(400).json({ error: t.error }); return }
  const { silence, freeze, suspend } = t.normalized

  const entitlements = getScannerEntitlements(instanceId)

  const patch: ConfigPatch = {}
  const wpPatch = patch as AnyPatch

  applyBool(wpPatch, body.enabled, 'enabled', D.enabled)
  applyBool(wpPatch, body.interval_enabled, 'interval_enabled', D.interval_enabled)
  applyIntInRange(wpPatch, body.interval_minutes, 'interval_minutes', entitlements.scanIntervalFloorMinutes, 10080, D.interval_minutes)

  // Threshold values come from the normalized triple, not the raw body — a
  // disabled threshold may have been silently clamped to fit its neighbors.
  // Only write when the normalized value differs from what's already stored.
  if (silence !== prevConfig.silence_threshold) patch.silence_threshold = stored(silence, D.silence_threshold)
  applyBool(wpPatch, body.silence_enabled, 'silence_enabled', D.silence_enabled)
  if (freeze !== prevConfig.freeze_threshold) patch.freeze_threshold = stored(freeze, D.freeze_threshold)
  applyBool(wpPatch, body.freeze_enabled, 'freeze_enabled', D.freeze_enabled)
  if (suspend !== prevConfig.suspend_threshold) patch.suspend_threshold = stored(suspend, D.suspend_threshold)
  applyBool(wpPatch, body.suspend_enabled, 'suspend_enabled', D.suspend_enabled)
  // Reject applies only to pending accounts, so it sits outside the strict order above.
  applyIntInRange(wpPatch, body.reject_threshold, 'reject_threshold', 1, 100, D.reject_threshold)
  // Saved even when it's the default, so enableRejectIfUnsaved respects a chosen "off".
  if (typeof body.reject_enabled === 'boolean') patch.reject_enabled = body.reject_enabled
  applyIntInRange(wpPatch, body.approve_threshold, 'approve_threshold', 0, 99, D.approve_threshold)
  applyBool(wpPatch, body.approve_enabled, 'approve_enabled', D.approve_enabled)
  const pendingError = validatePendingThresholds(body, prevConfig)
  if (pendingError) { res.status(400).json({ error: pendingError }); return }

  applyIntInRange(wpPatch, body.max_account_age_days, 'max_account_age_days', 1, MAX_ACCOUNT_AGE_DAYS_LIMIT, D.max_account_age_days)
  if ('timezone' in body) {
    const tz = (body.timezone ?? null) as string | null
    if (tz === null || isValidTimezone(tz)) patch.timezone = tz
  }

  applyKeywordListFields(patch, body, prevConfig, entitlements)
  applySignalGroupChanges(patch, body, prevConfig, entitlements)

  // Ephemeral mode's scans run via a caller-supplied BYO token (see
  // bot-scanner-routes.ts's tokenOverride), so the session's own token
  // scope doesn't gate anything below. The mode is set instance-wide
  // (token-storage-routes.ts), never here.
  const willBeEphemeral = prevConfig.ephemeral_token_mode

  // `enabled` gates both scheduled and webhook scans (create-app.ts's
  // account.created handler checks the same flag) — the two unattended
  // paths that could run auto-actions without a human present to grant
  // scope. A scan lacking scope already degrades to a skip-and-warn
  // (scanner-run-helpers.ts), so this check is a proactive heads-up, not
  // the only safety net.
  const willBeEnabled = typeof body.enabled === 'boolean' ? body.enabled : prevConfig.enabled

  // Switching it on with no account chosen makes it run as the caller (below).
  const adoptsCaller = willBeEnabled && !prevConfig.enabled && !willBeEphemeral && getScannerPreferredTokenId(instanceId) === null
  const scopeError = autoActionScopeError(body, prevConfig, instanceId, req.session!.token, { willBeEnabled, willBeEphemeral, adoptsCaller })
  if (scopeError) { res.status(scopeError.status).json(scopeError.body); return }

  const messageError = applyActionMessages(patch, body)
  if (messageError) { res.status(400).json({ error: messageError }); return }

  if (typeof body.public_scanner_profile === 'boolean') patch.public_scanner_profile = body.public_scanner_profile

  const instanceUrl = req.session!.instance.instance_url
  const vendorError = saveVendorSettings(instanceUrl, body)
  if (vendorError) { res.status(400).json({ error: vendorError }); return }

  // Ephemeral mode is incompatible with both scheduled interval polling
  // (no token survives logout) and the master enable (no real scans would
  // run). The BYO API is the supported trigger in ephemeral mode. UI
  // mirrors this client-side; these guard direct API edits.
  if (willBeEphemeral) {
    patch.interval_enabled = stored(false, D.interval_enabled)
    patch.enabled = stored(false, D.enabled)
  }

  // updateScannerConfig recomputes write-intent flags automatically when
  // the patch touches an auto-action toggle.
  updateScannerConfig(instanceId, patch)
  if (adoptsCaller) adoptScannerAccount(req)
  const config = getOrCreateScannerConfig(instanceId)
  reportSettingDiff(req.session!, prevThirdParty, thirdPartySettings(config, instanceUrl))

  const schedulerChanged =
    config.enabled !== prevConfig.enabled ||
    config.interval_minutes !== prevConfig.interval_minutes ||
    config.interval_enabled !== prevConfig.interval_enabled

  if (schedulerChanged) {
    if (config.enabled) startScanner(instanceId)
    else disableScanner(instanceId)
  }

  broadcastState(instanceId)
  // Same strip + interval clamp as buildScannerStatePayload, for consistency.
  res.json({
    ok: true,
    config: {
      ...applyCustomListEntitlement(config, entitlements),
      interval_minutes: effectiveIntervalMinutes(config, entitlements),
    },
    token_will_be_deleted_on_logout: willDeleteTokenOnLogout(instanceId, req.session!.token.id),
  })
})

// POST /api/scanner/clear-alerts — Mastodon admin/moderator only (per-instance)
router.post('/clear-alerts', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  clearScanAlerts(instanceId)
  clearScannerError(instanceId)
  broadcastState(instanceId)
  res.json({ ok: true })
})

// POST /api/scanner/run  — manual trigger
// POST /api/scanner/run?dry_run=true  — dry run (no changes made)
// POST /api/scanner/run — Mastodon admin/moderator only (per-instance)
const SCAN_RUN_DEBOUNCE_MS = parseInt(process.env.SCAN_RUN_DEBOUNCE_MS || '5000', 10)
router.post('/run', async (req: Request, res: Response) => {
  const dryRun = isDryRunScanRequest(req.query, req.body)
  const target = parseDryRunTarget(req.query, instanceHost(req.session!.instance.instance_url))
  if ('error' in target) {
    res.status(400).json({ error: target.error })
    return
  }
  const { scope, filter } = target
  if (!dryRun && (scope !== 'recent' || isNarrowed(filter))) {
    res.status(400).json({ error: 'Scope and filters apply to dry runs only' })
    return
  }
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
  adoptScannerAccount(req)
  const result = await runScan(instanceId, dryRun, { trigger: 'manual', scope, filter })
  // Only a dry run's results offer actions (a live run's already happened).
  res.json(dryRun ? { ...result, scores_ref: rememberDryRun(instanceId, result.preview) } : result)
})

// Per-instance debounce for /preview and /run-handles. The in-flight lock
// blocks concurrent requests, but back-to-back sequential ones would
// still hammer Mastodon + IPQS. Mirrors POST /run's 5s guard but tracked
// separately so preview spam can't push out real runs. Timestamp is set
// after the scan completes, so the gap is measured from completion.
const lastPreviewAt = new Map<string, number>()
const PREVIEW_DEBOUNCE_MS = parseInt(process.env.PREVIEW_DEBOUNCE_MS || '5000', 10)

function isPreviewDebounced(instanceId: string): boolean {
  // Opportunistic cull to keep the map bounded for long-lived processes.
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
  const target = parseDryRunTarget(req.query, instanceHost(req.session!.instance.instance_url))
  if ('error' in target) {
    res.status(400).json({ error: target.error })
    return
  }
  const { scope, filter } = target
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
  // buildPreviewConfig has no entitlement awareness, so restrict here too:
  // defense in depth alongside runScan's own strip before scoring.
  const restrictedPreviewConfig = getEntitledScoringConfig(instanceId, previewConfig)

  adoptScannerAccount(req)
  try {
    const result = await runScan(instanceId, true, { configOverride: restrictedPreviewConfig, scope, filter })
    res.json({ ...result, scores_ref: rememberDryRun(instanceId, result.preview) })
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
    // Same restriction as /preview: buildPreviewConfig has no entitlement awareness.
    configOverride = getEntitledScoringConfig(instanceId, built)
  }
  // Debounce both saved and unsaved handle dry-runs — either path hits the
  // Mastodon admin search endpoint and (when IPQS is on) the IPQS API.
  if (isPreviewDebounced(instanceId)) {
    res.status(429).json({ error: `Please wait at least ${Math.ceil(PREVIEW_DEBOUNCE_MS / 1000)} seconds between previews` })
    return
  }
  adoptScannerAccount(req)
  try {
    const result = await runScanByHandles(instanceId, handles, true, { configOverride })
    res.json({ ...result, scores_ref: rememberDryRun(instanceId, result.preview) })
  } finally {
    lastPreviewAt.set(instanceId, Date.now())
  }
})

// POST /api/scanner/run-account/:accountId — dry-run scan for a single account
// looked up by id. Works for remote accounts too, unlike /run-handles (which
// only matches local usernames). Always dry-run; no config override support.
router.post('/run-account/:accountId', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const accountId = Array.isArray(req.params.accountId) ? req.params.accountId[0] : req.params.accountId
  if (!/^[A-Za-z0-9_-]+$/.test(accountId)) {
    res.status(400).json({ error: 'Invalid account id' })
    return
  }
  const { isScanning, isDryRunning } = getScannerState(instanceId)
  if (isScanning || isDryRunning) {
    res.status(409).json({ error: 'Scan already in progress' })
    return
  }
  if (isPreviewDebounced(instanceId)) {
    res.status(429).json({ error: `Please wait at least ${Math.ceil(PREVIEW_DEBOUNCE_MS / 1000)} seconds between previews` })
    return
  }
  adoptScannerAccount(req)
  try {
    const result = await runScanForAccountId(instanceId, accountId)
    res.json({ ...result, scores_ref: rememberDryRun(instanceId, result.preview) })
  } finally {
    lastPreviewAt.set(instanceId, Date.now())
  }
})

// GET /api/scanner/actions — paginated log of actions taken by the scanner
router.get('/actions', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const retentionDays = getScannerEntitlements(instanceId).actionLogRetentionDays
  const sinceTimestamp = retentionDays != null
    ? nowUnix() - retentionDays * 86400
    : undefined

  const accountId = req.query.account_id as string | undefined
  if (accountId) {
    res.json(await getScannerActionsForAccount(instanceId, accountId, sinceTimestamp))
    return
  }
  const limit = Math.min(Math.max(1, parseInt(req.query.limit as string, 10) || 50), 100)
  const offset = Math.max(0, parseInt(req.query.offset as string, 10) || 0)
  res.json(await getScannerActionLog(instanceId, limit, offset, sinceTimestamp))
})

export default router
