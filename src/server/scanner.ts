import * as Sentry from '@sentry/node'
import { getOrCreateScannerConfig, getScannerToken, getScannerPreferredTokenId, chosenState, chosenAccountProblem, tokenUsername, getInstanceById, saveScanResult, setScannerLastRunWarnings, recordScanRun, recordScannerAction, getLatestScannerActionsByAccount, getLatestActionsByAccount, getLatestScannerActionId, touchScannerLastRunAt, commitScanSnapshot, upsertAccountScanResult, getInstanceActiveUsersUpdatedAt, setInstanceActiveUsers, updateScannerConfig, enableRejectIfUnsaved, getStoredAccountStatuses, getStoredAccountScanResults, getAccountsActionedAfter, type UpsertAccountScanResultOptions } from './db/index.js'
import { nowUnix } from './db/time.js'
import { mastodonFetch, resolveAdminAccountByUsername, RateLimitError, getRateLimitForToken, isInstanceUnavailableError } from './scanner-mastodon.js'
import { scoreAccount } from './scanner-scoring.js'
import { ipBucket, addToSubnetBatch, copySubnetBatch, type SubnetBatch } from './scanner-scoring-ip.js'
import { addToEmailBatch, copyEmailBatch, emptyEmailBatch } from './scanner-scoring-email.js'
import { buildInviteRequestBatch, withInviteRequest } from './scanner-scoring-account.js'
import { registrationModeOf, type RegistrationMode, type InstanceRegistrationInfo } from '../shared/registration-mode.js'
import { getScannerScoringHook } from './scanner-hooks.js'
import { buildScoringOptions, getActiveIpReputationConfig, getSfsRegion } from './scanner-scoring-options.js'
import { getScannerEntitlements, getEntitledScoringConfig, effectiveIntervalMinutes } from './entitlements-hooks.js'
import type { ScannerConfig } from './db/scanner-config.js'
import type { DryRunEntry, ScanRunResult } from './scanner-types.js'
import { getState, broadcastState, isScannerGloballyDisabled, setRunError, recordRecentRun } from './scanner-state.js'
import { approveHeldReason, approveHoldsFor, restrictedWhilePending, frozenByModerator, isNegativeAction, statusAfterAction } from './scanner-run-helpers.js'
import { type AdminAccount, type Action, type LadderAction, type AccountStatus, buildPreviewEntry, applyAccountAction, decideAction, skipForAssignedRole, actionedWithoutHook, resolveActionedInviterIds, reversalActionToRecord, mapWithConcurrency, scoreAccountForPreview, combineScore } from './scanner-run-helpers.js'
import { wasReversed, retractReversals } from './scanner-reversals.js'
import { accountsListingPath, isNarrowed, signupWindow, type DryRunFilter, type DryRunScope } from './scanner-dry-run.js'
import { INTERACTIVE_RESERVE, SCAN_CONCURRENCY, SCANNER_MASTODON_TIMEOUT_MS, STARTUP_JITTER_WINDOW_MS, MAX_CONCURRENT_INTERVAL_SCANS } from './scanner-constants.js'
import { fetchActiveMonth } from './mastodon-instance.js'
import { DEFAULT_ACTIVITY_SIGNALS } from '../shared/scanner-signal-configs.js'
import type { ScannerAction, ScannerActionTrigger } from '../shared/scanner-action-types.js'
import type { RecentScanRun } from '../shared/scanner-run-history.js'

export type { DryRunEntry, ScanRunResult } from './scanner-types.js'
export { getScannerState, clearScannerError, buildScannerStatePayload, isScannerGloballyDisabled, willDeleteTokenOnLogout, withTokenFate, broadcastState } from './scanner-state.js'

export { registrationModeOf } from '../shared/registration-mode.js'

export interface InstanceInfo extends InstanceRegistrationInfo {
  languages?: string[]
}

// ── Setup shared by every scan entry point ──────────────────────────────────

export const NO_SCANNER_ACCOUNT = 'The bot scanner has no account to run as. Choose one in its settings, or switch it on to use yours.'

// Why there's no token to scan with: none chosen, or the chosen one is signed out or unusable.
export function noScannerAccountMessage(instanceId: string): string {
  const chosen = getScannerPreferredTokenId(instanceId)
  return chosenAccountProblem('The bot scanner', chosenState(chosen, false), tokenUsername(instanceId, chosen)) ?? NO_SCANNER_ACCOUNT
}

function accessTokenFor(instanceId: string, options: RunScanOptions): string | null {
  return options.tokenOverride?.access_token ?? getScannerToken(instanceId)?.access_token ?? null
}

// Language and registration-mode signals from /api/v1/instance. Best-effort,
// since they only feed a few signals, but a 429 is rethrown so the run stops.
async function fetchInstanceSignals(
  instanceUrl: string, accessToken: string,
): Promise<{ instanceLanguage: string | null; registrationMode: RegistrationMode }> {
  try {
    const { data } = await mastodonFetch(instanceUrl, accessToken, '/api/v1/instance')
    const info = data as InstanceInfo
    return { instanceLanguage: info.languages?.[0] ?? null, registrationMode: registrationModeOf(info) }
  } catch (err) {
    if (err instanceof RateLimitError) throw err
    return { instanceLanguage: null, registrationMode: 'unknown' }
  }
}

export const PENDING_RULES_OFF_WARNING =
  'Approve and reject for accounts awaiting approval were turned off: your instance now lets anyone sign up without approval. ' +
  'Turn approvals back on in Mastodon to use them again.'

// Open sign-ups have (almost) no approval queue and the settings page hides
// approve/reject, so they're switched off rather than left on unseen. Closed
// sign-ups keep them: invitees can still need approval. A dry run previews
// without saving; 'unknown' (lookup failed) changes nothing.
export function applyPendingRulesForMode(
  instanceId: string, config: ScannerConfig, mode: RegistrationMode, save: boolean,
): { config: ScannerConfig; warning: string | null } {
  if (mode !== 'open' || !(config.reject_enabled || config.approve_enabled)) return { config, warning: null }
  if (save) {
    updateScannerConfig(instanceId, { reject_enabled: false, approve_enabled: false })
    broadcastState(instanceId)
  }
  return { config: { ...config, reject_enabled: false, approve_enabled: false }, warning: save ? PENDING_RULES_OFF_WARNING : null }
}

// On an instance's first activation: sign-ups that need approval start with
// reject on (unless already saved). Best-effort; never throws.
export async function applyApprovalModeDefaults(instanceId: string, instanceUrl: string, accessToken: string): Promise<void> {
  try {
    const { registrationMode } = await fetchInstanceSignals(instanceUrl, accessToken)
    if (registrationMode === 'approval' && enableRejectIfUnsaved(instanceId)) broadcastState(instanceId)
  } catch (err) {
    console.warn(`[scanner:${instanceId}] approval-mode default check failed:`, err)
  }
}

function scoringOptionsFor(instanceId: string, instanceUrl: string, config: ScannerConfig) {
  const { apiKey, vendor } = getActiveIpReputationConfig(instanceUrl)
  return buildScoringOptions(getEntitledScoringConfig(instanceId, config), apiKey, vendor, getSfsRegion(instanceUrl))
}

// How many accounts in this batch share each IP bucket, subnet, display name, inbox and email domain, plus every username.
function batchFrequencies(accounts: AdminAccount[]) {
  const freq = {
    seenIps: new Map<string, number>(), seenDisplayNames: new Map<string, number>(), batchUsernames: [] as string[],
    emailBatch: emptyEmailBatch(), seenSubnets: new Map() as SubnetBatch,
  }
  for (const a of accounts) addFrequencies(freq, a)
  return freq
}

function addFrequencies(
  { seenIps, seenDisplayNames, batchUsernames, emailBatch, seenSubnets }: ReturnType<typeof batchFrequencies>, a: AdminAccount,
): void {
  const ips = a.ips?.length ? a.ips.map((e) => e.ip) : (a.ip ? [a.ip] : [])
  for (const bucket of new Set(ips.map(ipBucket))) seenIps.set(bucket, (seenIps.get(bucket) ?? 0) + 1)
  addToSubnetBatch(seenSubnets, a.id, ips)
  const dn = a.account.display_name.trim().toLowerCase()
  if (dn) seenDisplayNames.set(dn, (seenDisplayNames.get(dn) ?? 0) + 1)
  batchUsernames.push(a.username)
  addToEmailBatch(emailBatch, a.email)
}

// Fills in which of the batch's inviters the scanner has already actioned.
async function resolveInviteChain(
  scoringOptions: ReturnType<typeof scoringOptionsFor>, instanceId: string,
  accounts: AdminAccount[], instanceUrl: string, accessToken: string,
): Promise<void> {
  if (!scoringOptions.inviteChain?.enabled) return
  const inviterIds = [...new Set(accounts.map((a) => a.invited_by_account?.id).filter((id): id is string => id != null))]
  scoringOptions.inviteChain.actionedInviterIds = await resolveActionedInviterIds(instanceId, inviterIds, instanceUrl, accessToken)
}

// Consecutive real runs a scope error must repeat on before disabling —
// one 403 could be a fluke (e.g. a token-rotation race).
const SCOPE_ERROR_STREAK_THRESHOLD = 2

const SCOPE_ERROR_DISABLED_MESSAGE = 'Automated moderation actions failed — the connected token no longer has admin:write permission on Mastodon. The scanner has been turned off to stop it from repeatedly failing; re-authorize with admin access in Settings → Mastodon permissions, then turn the scanner back on.'
const SCOPE_ERROR_PENDING_MESSAGE = 'Automated moderation actions failed — the connected token appears to lack admin:write permission on Mastodon. If this happens again on the next run, the scanner will be turned off automatically; re-authorize with admin access in Settings → Mastodon permissions to fix it now.'
const SCOPE_ERROR_EXTERNAL_TOKEN_MESSAGE = 'This request’s token lacks admin:write permission on Mastodon, so the action could not be applied. Use a token with admin:write, or grant it via Settings → Mastodon permissions.'

// Call once per real run with whether it hit a scope error (403 "outside
// authorized scopes" — the token lost admin:write). Folds the outcome into
// the instance's streak and disables the scanner once it hits
// SCOPE_ERROR_STREAK_THRESHOLD. Returns the warning to surface, or null.
//
// Skipped for options.tokenOverride runs: that's a one-off caller-supplied
// token (BYO-token POST /run API), not the instance's own — it shouldn't
// affect, or be affected by, the instance's scanner streak.
function recordScopeErrorOutcome(instanceId: string, scopeErrorSeen: boolean, usedTokenOverride: boolean): string | null {
  if (usedTokenOverride) return scopeErrorSeen ? SCOPE_ERROR_EXTERNAL_TOKEN_MESSAGE : null

  const state = getState(instanceId)
  if (!scopeErrorSeen) {
    state.scopeErrorStreak = 0
    return null
  }

  state.scopeErrorStreak++
  if (state.scopeErrorStreak < SCOPE_ERROR_STREAK_THRESHOLD) {
    console.warn(`[scanner:${instanceId}] Scope error ${state.scopeErrorStreak}/${SCOPE_ERROR_STREAK_THRESHOLD} — will disable if this repeats`)
    return SCOPE_ERROR_PENDING_MESSAGE
  }

  disableScanner(instanceId)
  state.scopeErrorStreak = 0
  setRunError(state, SCOPE_ERROR_DISABLED_MESSAGE)
  console.warn(`[scanner:${instanceId}] Disabling scanner — token lacks admin:write scope (confirmed on ${SCOPE_ERROR_STREAK_THRESHOLD} consecutive runs)`)
  return SCOPE_ERROR_DISABLED_MESSAGE
}

// stopScanner is required too — flipping the DB flag alone wouldn't stop an
// already-running interval timer. Also used by scanner-routes.ts's POST
// /config to keep that pairing in one place.
export function disableScanner(instanceId: string): void {
  updateScannerConfig(instanceId, { enabled: false })
  stopScanner(instanceId)
}

// The monthly-active-users figure on the admin instances page is fetched
// lazily at login and never refreshed after that. Piggyback on scans (which
// run periodically) to keep it current, re-fetching only once the cached
// value is a day old so frequent preview/dry runs don't hammer the
// instance. Best-effort and fire-and-forget: reads the *public*
// /api/v2/instance, so it costs no rate-limit budget and never blocks or
// fails the scan.
export const ACTIVE_USERS_MAX_AGE_SECONDS = 24 * 60 * 60

// Awaitable so tests can assert on the outcome; call sites fire it and forget.
export async function maybeRefreshActiveUsers(instanceId: string, instanceUrl: string): Promise<void> {
  const updatedAt = getInstanceActiveUsersUpdatedAt(instanceId)
  if (updatedAt != null && nowUnix() - updatedAt < ACTIVE_USERS_MAX_AGE_SECONDS) return
  try {
    setInstanceActiveUsers(instanceId, await fetchActiveMonth(instanceUrl, { timeoutMs: SCANNER_MASTODON_TIMEOUT_MS }))
  } catch (err) {
    console.error(`[scanner:${instanceId}] active_users refresh failed:`, err)
  }
}

export interface RunScanOptions {
  // When supplied, bypasses the stored-token lookup and uses this token for all
  // Mastodon calls in this run. Caller is responsible for having verified the
  // token (admin scope, valid against the instance) before passing it through.
  tokenOverride?: { access_token: string; scope: string }
  // When supplied, uses this config instead of loading from the DB. Allows the
  // preview endpoint to score against unsaved form state without a DB write.
  configOverride?: ScannerConfig
  // What kicked off this run, recorded on any source:'scanner' action log entries.
  trigger?: ScannerActionTrigger
  // Dry runs only: which accounts to score. Ignored on real runs.
  scope?: DryRunScope
  filter?: DryRunFilter
}

const REINSTATED_REASON = 'Action skipped — account was manually reinstated by an admin'

const RATE_LIMITED_ERROR = 'Mastodon returned 429 (rate limited). Try again after the window resets.'

// Pauses the scheduled scanner; every scan of an instance shares its token.
function noteRateLimited(instanceId: string, err: RateLimitError): void {
  getState(instanceId).rateLimitedUntil = err.resetAt
  broadcastState(instanceId)
  console.warn(`[scanner:${instanceId}] Rate limited until ${err.resetAt.toISOString()}`)
}

// The scanner won't act again on an account an admin reinstated.
function reinstatedPreview(entry: DryRunEntry): DryRunEntry {
  return entry.predicted_action === 'none' || entry.predicted_action === 'approved'
    ? entry
    : { ...entry, predicted_action: 'none', reasons: [...entry.reasons, REINSTATED_REASON] }
}

// Logs an admin's reinstatement once: the record written here is what stops a repeat.
async function recordReinstatement(
  instanceId: string, account: AdminAccount, prevAction: LadderAction, latestLogged: ScannerAction | undefined,
): Promise<void> {
  const reversalAction = reversalActionToRecord(prevAction, latestLogged)
  if (!reversalAction) return
  await recordScannerAction({
    instanceId, accountId: account.id, action: reversalAction,
    source: 'admin', username: account.username, score: null,
    notify: false,
  })
}

// Suspended accounts aren't scored, so a moderator's suspension or unsuspension
// in Mastodon is logged here, and a stored row is kept for a suspended account.
// `listed` is the run's local accounts in the age window. An account with a log
// row after `listedAfterId` shows a stale state in the listing, so it waits a scan.
// `prevRunAt` is when the previous run took its listing. Returns the stored
// rows to keep and the accounts whose unsuspension it logged.
async function moderatorSuspensions(
  instanceId: string, listed: AdminAccount[], scanRunId: number, listedAfterId: number, prevRunAt: number | null,
): Promise<{ upserts: UpsertAccountScanResultOptions[]; unsuspended: string[] }> {
  const ids = listed.map((a) => a.id)
  const unsuspended: string[] = []
  if (!ids.length) return { upserts: [], unsuspended }
  const [latest, stored, stale] = await Promise.all([
    getLatestActionsByAccount(instanceId, ids),
    getStoredAccountScanResults(instanceId, ids),
    getAccountsActionedAfter(instanceId, listedAfterId, ids, { anyAction: true }),
  ])
  const upserts: UpsertAccountScanResultOptions[] = []
  for (const account of listed) {
    const last = latest.get(account.id)
    const prev = stored.get(account.id)
    const isStale = stale.has(account.id)
    if (!account.suspended) {
      // A moderator lifted a suspension a moderator logged: the scanner's own are handled by recordReinstatement.
      if (!isStale && last?.action === 'suspended' && last.source === 'admin') {
        await recordScannerAction({
          instanceId, accountId: account.id, action: 'unsuspended',
          source: 'admin', username: account.username, score: null, notify: false,
        })
        unsuspended.push(account.id)
      }
      continue
    }
    const accountStatus: AccountStatus = {
      suspended: account.suspended, silenced: account.silenced, disabled: account.disabled,
      approved: account.approved, confirmed: account.confirmed,
    }
    // Only a suspension known to be new: one in place before tracking began has no
    // date to log. An older log row isn't proof, since suspensions went unlogged before.
    const seenBefore = prev?.account_status.suspended === false ||
      (prevRunAt != null && new Date(account.account.created_at).getTime() > prevRunAt * 1000)
    if (!isStale && seenBefore && last?.action !== 'suspended') {
      await recordScannerAction({
        instanceId, accountId: account.id, action: 'suspended',
        source: 'admin', username: account.username, score: null,
        beforeState: accountStatus, notify: false,
      })
    }
    if (!prev) continue
    upserts.push({
      instanceId, accountId: account.id, scanRunId, username: account.username,
      score: prev.score, rawScore: prev.raw_score, reasons: prev.reasons,
      predictedAction: isStale ? prev.predicted_action : 'suspended',
      didAction: isStale ? prev.did_action : prev.predicted_action === 'suspended' && prev.did_action,
      accountStatus: isStale ? prev.account_status : accountStatus,
      ipCountryCode: prev.scan_ip_country, inviteRequest: prev.invite_request, dns: prev.dns,
      ipReputation: prev.ip_reputation, emailReputation: prev.email_reputation, scannedAt: prev.scanned_at,
    })
  }
  return { upserts, unsuspended }
}

// Mastodon requests a scan of `toScore` may make, plus the interactive reserve.
function scanRequestBudget(
  toScore: AdminAccount[],
  { firstFollowEnabled, inviteChainEnabled, dryRun, realRunListingBudget }:
    { firstFollowEnabled: boolean; inviteChainEnabled: boolean; dryRun: boolean; realRunListingBudget: number },
): number {
  // Reserve 100 requests for the interactive session. The scoring pass makes
  // up to 2 Mastodon requests per account (statuses + first-following) —
  // counted below by mirroring scoreAccount's fetch conditions — and a real
  // run may add 1 action POST per account.
  const scoringFetches = toScore.reduce((n, a) =>
    n +
    (a.account.statuses_count > 0 ? 1 : 0) +
    (firstFollowEnabled && a.account.following_count > 0 ? 1 : 0), 0)
  const inviteChainBudget = inviteChainEnabled ? toScore.length : 0
  const actionBudget = dryRun ? 0 : toScore.length
  return scoringFetches + actionBudget + INTERACTIVE_RESERVE + inviteChainBudget + realRunListingBudget
}

type RealRunSignals = ReturnType<typeof batchFrequencies> & { inviteBatch: ReturnType<typeof buildInviteRequestBatch> }

// An account a real run wouldn't list is scored as if it had joined that batch.
function batchSignalsFor(realRunSignals: RealRunSignals, realRunIds: Set<string>, a: AdminAccount): RealRunSignals {
  if (realRunIds.has(a.id)) return realRunSignals
  const freq = {
    seenIps: new Map(realRunSignals.seenIps),
    seenDisplayNames: new Map(realRunSignals.seenDisplayNames),
    batchUsernames: [...realRunSignals.batchUsernames],
    emailBatch: copyEmailBatch(realRunSignals.emailBatch),
    seenSubnets: copySubnetBatch(realRunSignals.seenSubnets),
  }
  addFrequencies(freq, a)
  return { ...freq, inviteBatch: withInviteRequest(realRunSignals.inviteBatch, a) }
}

interface ScannedAccountOutcome {
  ipqs_api_calls: number
  ipqs_cache_hits: number
  service_errors?: string[]
  scopeError: boolean
  didAction: boolean
  action: Action
  previewEntry: DryRunEntry
}

function tallyScanResults(scanResults: ScannedAccountOutcome[]) {
  let actioned = 0, silenced = 0, frozen = 0, suspended = 0, rejected = 0, approved = 0
  let ipqsApiCalls = 0
  let ipqsCacheHits = 0
  const allServiceErrors = new Set<string>()
  const preview: DryRunEntry[] = []
  let scopeErrorSeen = false
  for (const r of scanResults) {
    ipqsApiCalls += r.ipqs_api_calls
    ipqsCacheHits += r.ipqs_cache_hits
    r.service_errors?.forEach((e) => allServiceErrors.add(e))
    if (r.scopeError) scopeErrorSeen = true
    if (r.didAction && r.action === 'approved') approved++
    else if (r.didAction) {
      actioned++
      if (r.action === 'silenced') silenced++
      else if (r.action === 'frozen') frozen++
      else if (r.action === 'suspended') suspended++
      else if (r.action === 'rejected') rejected++
    }
    preview.push(r.previewEntry)
  }
  const serviceErrors = allServiceErrors.size > 0 ? [...allServiceErrors] : undefined
  return { actioned, silenced, frozen, suspended, rejected, approved, ipqsApiCalls, ipqsCacheHits, serviceErrors, preview, scopeErrorSeen }
}

// Logs or reports a failed full scan, and returns the message shown for it.
function scanErrorMessage(instanceId: string, err: unknown): string {
  if (err instanceof RateLimitError) {
    noteRateLimited(instanceId, err)
    return `Mastodon returned 429 (rate limited). Scanner paused — resumes after window reset.`
  }
  if (err instanceof Error && err.name === 'TimeoutError') {
    console.warn(`[scanner:${instanceId}] ${err.message}`)
    return `${err.message}. Will retry on next run.`
  }
  if (isInstanceUnavailableError(err)) {
    console.warn(`[scanner:${instanceId}] ${(err as Error).message}`)
    return `${(err as Error).message} (instance unavailable). Will retry on next run.`
  }
  console.error(`[scanner:${instanceId}] Scan error:`, err)
  Sentry.withScope(scope => {
    scope.setTag('instanceId', String(instanceId))
    Sentry.captureException(err)
  })
  return err instanceof Error ? err.message : 'Unknown error'
}

export async function runScan(instanceId: string, dryRun = false, options: RunScanOptions = {}): Promise<ScanRunResult> {
  const state = getState(instanceId)
  const empty: ScanRunResult = { checked: 0, actioned: 0, dry_run: dryRun, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 }

  if (isScannerGloballyDisabled()) return empty

  // Before the lock: broadcastState creates a config row, which a deleted instance can't have.
  const instance = getInstanceById(instanceId)
  if (!instance) {
    setRunError(state, 'Instance not found')
    return { ...empty, error: 'Instance not found' }
  }

  // Claim the lock synchronously (before any await) so concurrent callers can't both pass the check.
  if (dryRun) {
    if (state.isDryRunning) return empty
    state.isDryRunning = true
  } else {
    if (state.isScanning) return empty
    state.isScanning = true
  }
  broadcastState(instanceId)

  const warnings: string[] = []
  const logRun = (result: ScanRunResult): ScanRunResult => {
    if (!dryRun) {
      recordRecentRun(state, {
        kind: 'recent', trigger: options.trigger ?? null, ok: !result.error,
        checked: result.checked, actioned: result.actioned, error: result.error ?? null,
      })
    }
    return result
  }

  try {
    if (state.rateLimitedUntil) {
      // A targeted scan may have hit the limit, so say why nothing ran.
      // Not logged: repeated skips during the window would push real failures out of the list.
      if (Date.now() < state.rateLimitedUntil.getTime()) return { ...empty, error: RATE_LIMITED_ERROR }
      // Window has reset — clear it so the state payload stops broadcasting a
      // stale timestamp.
      state.rateLimitedUntil = null
    }

    const access_token = accessTokenFor(instanceId, options)
    if (!access_token) {
      const error = noScannerAccountMessage(instanceId)
      setRunError(state, error)
      return logRun({ ...empty, error })
    }

    const { instance_url } = instance

    // Opportunistically keep the admin instances page's active-users count fresh.
    void maybeRefreshActiveUsers(instanceId, instance_url)

    setRunError(state, null)

    let config = options.configOverride ?? getOrCreateScannerConfig(instanceId)
    const scope: DryRunScope = dryRun ? options.scope ?? 'recent' : 'recent'
    const filter: DryRunFilter = dryRun ? options.filter ?? {} : {}

    // Taken before the listing: anything actioned after it, the listing can't show.
    const listedAfterId = await getLatestScannerActionId(instanceId)
    // Stored as last_listed_at, so an account created after it wasn't in this listing.
    const listedAt = nowUnix()
    // The approval queue, and anything asked for by date or match, ignore max age.
    const narrowedListing = scope === 'pending' || isNarrowed(filter)
    const { sinceMs, beforeMs } = signupWindow(filter, config.timezone || 'UTC')
    const listingPath = accountsListingPath(scope, { match: filter.match, beforeMs })
    const realRunListingPath = accountsListingPath('recent')
    const [{ instanceLanguage, registrationMode }, { data: accountsData }] = await Promise.all([
      fetchInstanceSignals(instance_url, access_token),
      mastodonFetch(instance_url, access_token, listingPath),
    ])
    const pendingRules = applyPendingRulesForMode(instanceId, config, registrationMode, !dryRun)
    config = pendingRules.config
    if (pendingRules.warning) warnings.push(pendingRules.warning)

    const accounts = accountsData as AdminAccount[]

    const maxAgeMs = config.max_account_age_days * 24 * 60 * 60 * 1000
    const cutoff = Date.now() - maxAgeMs
    const createdMs = (a: AdminAccount) => new Date(a.account.created_at).getTime()
    // What a real run scores out of its listing.
    const isRealRunCandidate = (a: AdminAccount) => !a.suspended && !a.domain && createdMs(a) >= cutoff
    const toScan = accounts.filter((a) => {
      if (!narrowedListing) return isRealRunCandidate(a)
      if (a.suspended || a.domain) return false
      return (sinceMs == null || createdMs(a) >= sinceMs) && (beforeMs == null || createdMs(a) < beforeMs)
    })

    const toScanIds = toScan.map(a => a.id)
    const prevActionsByAccountId = await getLatestScannerActionsByAccount(instanceId, toScanIds)
    // Batch-wide signals come from realRunBatch, so narrowing never changes a score.
    const toScore = scope === 'unconfirmed' ? toScan.filter((a) => !a.confirmed)
      : scope === 'flagged' ? toScan.filter((a) => prevActionsByAccountId.has(a.id))
      : toScan
    // All sources — used to detect manually-applied states we haven't recorded yet.
    const [allLatestActionsByAccount, storedStatuses] = await Promise.all([
      getLatestActionsByAccount(instanceId, toScanIds),
      getStoredAccountStatuses(instanceId, toScanIds),
    ])

    const scoringOptions = scoringOptionsFor(instanceId, instance_url, config)

    // Narrowed dry runs also fetch the real-run listing, unless it's the same request.
    const realRunListingBudget = narrowedListing && toScore.length > 0 && listingPath !== realRunListingPath ? 1 : 0
    const needed = scanRequestBudget(toScore, {
      firstFollowEnabled: (scoringOptions.activitySignals ?? DEFAULT_ACTIVITY_SIGNALS).firstFollowBskyBridgy.enabled,
      inviteChainEnabled: config.misc_signals.inviteChain.enabled,
      dryRun,
      realRunListingBudget,
    })
    const rl = getRateLimitForToken(access_token)
    if (rl && rl.remaining < needed) {
      state.rateLimitedUntil = new Date(rl.reset)
      const error = `Rate limit budget too low to scan ${toScore.length} accounts (${rl.remaining} of ${rl.limit} remaining, ${needed} needed). Scanner deferred until window reset.`
      setRunError(state, error)
      console.warn(`[scanner:${instanceId}] Deferring — only ${rl.remaining} requests remain, need ${needed}`)
      // Persist the deferral so it survives a restart and shows in the run
      // warnings banner, not just the in-memory lastRunError. Onboarding
      // often shares this token, so name it as a likely cause. Warnings-only
      // update: this cycle never ran, so leave the last real run's summary
      // stats intact rather than zeroing them. Real runs only — dry runs
      // never touch persisted run state. Cleared by the next successful run.
      if (!dryRun) {
        setScannerLastRunWarnings(instanceId, [`Scan deferred this cycle: only ${rl.remaining} of ${rl.limit} API requests remained, ${needed} needed to scan ${toScore.length} accounts. If onboarding shares this token, give one of them a dedicated account to stop them competing. Resumes after the rate-limit window resets.`])
      }
      return logRun({ ...empty, error })
    }

    // A narrowed listing skews batch-wide signals (an IP filter makes every IP shared).
    const realRunListing = !narrowedListing ? null
      : realRunListingBudget ? (await mastodonFetch(instance_url, access_token, realRunListingPath)).data as AdminAccount[]
      : listingPath === realRunListingPath ? accounts
      : null
    const realRunBatch = realRunListing ? realRunListing.filter(isRealRunCandidate) : toScan
    const realRunSignals = { ...batchFrequencies(realRunBatch), inviteBatch: buildInviteRequestBatch(realRunBatch, registrationMode) }
    const realRunIds = new Set(realRunBatch.map((a) => a.id))
    await resolveInviteChain(scoringOptions, instanceId, toScore, instance_url, access_token)

    // Unique id per non-dry run so per-account upserts tag rows with this
    // run, then `pruneAccountScanResults` drops every row at a different id —
    // implementing "store only the latest full scan." 0 for dry runs because
    // we never persist preview rows.
    const scanRunId = dryRun ? 0 : Date.now()

    // Cross-instance (or other deployment-specific) signals: computed once for
    // the whole batch, merged per account below. No-op when no hook is registered
    // (a self-hosted install without FEDIPONICS_API_KEY).
    const crossInstanceContrib = (await getScannerScoringHook()?.scoreBatch({
      instanceId, instanceUrl: instance_url, accounts: toScore,
    })) ?? null

    // Before scoring, so the log rows this run writes don't read as newer than the listing.
    const { upserts: pendingUpserts, unsuspended } = dryRun ? { upserts: [], unsuspended: [] } : await moderatorSuspensions(
      instanceId, accounts.filter((a) => !a.domain && createdMs(a) >= cutoff), scanRunId, listedAfterId,
      // last_run_at covers instances with no real run since last_listed_at was added.
      config.last_listed_at ?? config.last_run_at,
    )
    // So recordReinstatement doesn't log the same unsuspension again.
    for (const id of unsuspended) allLatestActionsByAccount.set(id, { action: 'unsuspended', source: 'admin' })
    const scanResults = await mapWithConcurrency(toScore, SCAN_CONCURRENCY, async (account) => {
      const { seenIps, seenDisplayNames, batchUsernames, emailBatch, seenSubnets, inviteBatch } = batchSignalsFor(realRunSignals, realRunIds, account)
      const {
        net_score: baseNetScore, reasons, signals, ipqs_api_calls, ipqs_cache_hits,
        service_errors, ip_country_code, dns, ip_reputation, email_reputation,
      } = await scoreAccount(
        account, instanceLanguage, instance_url, access_token, config.timezone,
        seenIps, seenDisplayNames, scoringOptions, inviteBatch, batchUsernames, emailBatch, seenSubnets,
      )

      const contrib = crossInstanceContrib?.get(account.id)
      const { score, raw_score } = combineScore(baseNetScore, contrib)
      if (contrib) { reasons.push(...contrib.reasons); signals.push(...contrib.signals) }

      const latestLogged = allLatestActionsByAccount.get(account.id)?.action
      const previousStatus = storedStatuses.get(account.id)
      const history = { latestLogged, previousStatus }
      const holds = approveHoldsFor(account.id, service_errors, crossInstanceContrib, restrictedWhilePending(account, history))
      const held = approveHeldReason(score, config, account, holds)
      if (held) reasons.push(held)
      let action: Action = skipForAssignedRole(decideAction(score, config, account, holds), account, reasons)

      const prevAction = prevActionsByAccountId.get(account.id)
      if (prevAction) {
        if (wasReversed(prevAction, account)) {
          // Only punishments are held back; an approve is still welcome.
          if (isNegativeAction(action)) {
            reasons.push(REINSTATED_REASON)
            action = 'none'
          }
          // Record the reinstatement so it appears in the action log — even
          // when the score has since dropped below the action thresholds.
          if (!dryRun) {
            await recordReinstatement(instanceId, account, prevAction, allLatestActionsByAccount.get(account.id)?.action)
          }
        }
      }

      const accountStatus: AccountStatus = {
        suspended: account.suspended,
        silenced: account.silenced,
        disabled: account.disabled,
        approved: account.approved,
        confirmed: account.confirmed,
      }

      let didAction = false
      let scopeError = false
      if (!dryRun && action !== 'none') {
        const result = await applyAccountAction(
          instanceId, instance_url, access_token, account, action,
          score, raw_score, reasons, signals, accountStatus, config, ip_country_code, dns, options.trigger,
          ip_reputation, email_reputation
        )
        didAction = result.didAction
        scopeError = result.scopeError
      } else if (action !== 'none') {
        didAction = true
      }

      // Detect and record negative states applied by a moderator directly in
      // Mastodon (not by this scanner). Suspended accounts are pre-filtered out
      // of toScan, so only 'silenced' and 'frozen' are reachable here.
      // Guard with !didAction so we never misattribute our own just-applied action.
      // A pending account disabled from sign-up (postponed confirmation emails) isn't frozen.
      const frozen = frozenByModerator(account, history)
      const currentNegativeState: LadderAction | null =
        account.suspended ? 'suspended' :
        frozen ? 'frozen' :
        account.silenced ? 'silenced' : null

      if (!dryRun && currentNegativeState !== null && !didAction) {
        const latestEntry = allLatestActionsByAccount.get(account.id)
        const alreadyRecorded = !!latestEntry && latestEntry.action === currentNegativeState
        if (!alreadyRecorded) {
          await recordScannerAction({
            instanceId, accountId: account.id, action: currentNegativeState,
            source: 'admin', username: account.username, score: null,
            beforeState: accountStatus, notify: false,
          })
        }
      }

      // Stored and shown as it is after our approve, so it no longer looks pending.
      const statusAfter = statusAfterAction(accountStatus, action, didAction && !dryRun)
      if (!dryRun) {
        pendingUpserts.push({
          instanceId,
          accountId: account.id,
          scanRunId,
          username: account.username,
          score,
          rawScore: raw_score,
          reasons,
          // If the account is already in a negative state that the scanner didn't
          // just apply, record that state so the review log treats it as handled.
          predictedAction: (currentNegativeState !== null && !didAction) ? currentNegativeState : action,
          didAction,
          accountStatus: statusAfter,
          ipCountryCode: ip_country_code,
          inviteRequest: account.invite_request?.slice(0, 500) ?? null,
          dns,
          ipReputation: ip_reputation,
          emailReputation: email_reputation,
        })
      }

      return {
        account,
        ipqs_api_calls,
        ipqs_cache_hits,
        service_errors,
        didAction,
        // An approve is never evidence against the account.
        actionedOnOwnScore: isNegativeAction(action) && (!contrib || actionedWithoutHook(baseNetScore, config, account)),
        scopeError,
        action,
        previewEntry: buildPreviewEntry(
          account, score, raw_score, reasons,
          (currentNegativeState !== null && !didAction) ? currentNegativeState : action,
          statusAfter, ip_country_code, dns, ip_reputation, email_reputation
        ),
      }
    })

    // Hand the accounts we actually actioned to the scoring hook so it can persist
    // them as known-bad (e.g. the cross-instance fingerprint pool). Only on real
    // runs, and only accounts actioned on their own score, so the hook's
    // contribution never becomes its own confirmation.
    if (!dryRun) {
      const actionedAccounts = scanResults.filter((r) => r.didAction && r.actionedOnOwnScore).map((r) => r.account)
      if (actionedAccounts.length) {
        await getScannerScoringHook()?.recordActioned?.({
          instanceId, instanceUrl: instance_url, accounts: actionedAccounts,
        })
      }
      await retractReversals(instanceId, instance_url, accounts, listedAfterId)
    }

    const {
      actioned, silenced, frozen, suspended, rejected, approved,
      ipqsApiCalls, ipqsCacheHits, serviceErrors, preview, scopeErrorSeen,
    } = tallyScanResults(scanResults)
    // Dry runs never attempt actions, so skip — a dry run in between two
    // real runs must not reset the streak.
    if (!dryRun) {
      const scopeWarning = recordScopeErrorOutcome(instanceId, scopeErrorSeen, options.tokenOverride != null)
      if (scopeWarning) warnings.push(scopeWarning)
    }

    if (!dryRun) {
      // Atomically commit all results and prune stale rows.
      await commitScanSnapshot(pendingUpserts, instanceId, scanRunId)
      touchScannerLastRunAt(instanceId, listedAt)
      saveScanResult(instanceId, {
        checked: toScan.length, actioned, ipqs_api_calls: ipqsApiCalls,
        ipqs_cache_hits: ipqsCacheHits, service_errors: serviceErrors,
        warnings,
      })
      recordScanRun(instanceId,
        { checked: toScan.length, actioned, silenced, frozen, suspended, rejected, approved, ipqs_api_calls: ipqsApiCalls, ipqs_cache_hits: ipqsCacheHits },
        config.timezone)
      state.lastRunAt = new Date()
      state.lastRunAccountsChecked = toScan.length
    }

    console.log(
      `[scanner:${instanceId}] ${dryRun ? 'DRY RUN' : 'Checked'} ${toScore.length} accounts, ${dryRun ? 'would action' : 'actioned'} ${actioned}`
    )
    return logRun({
      checked: toScore.length, actioned, dry_run: dryRun, preview,
      ipqs_api_calls: ipqsApiCalls, ipqs_cache_hits: ipqsCacheHits, service_errors: serviceErrors,
      warnings: warnings.length > 0 ? warnings : undefined,
    })
  } catch (err) {
    const errorMsg = scanErrorMessage(instanceId, err)
    setRunError(state, errorMsg)
    return logRun({ ...empty, error: errorMsg })
  } finally {
    if (dryRun) state.isDryRunning = false
    else state.isScanning = false
    broadcastState(instanceId)
  }
}

// Dry-run-only scan for a single account looked up by id (works for local and
// remote accounts, unlike runScanByHandles's local=true username search).
// Used by the account detail page's on-demand "Dry Run" button.
export async function runScanForAccountId(instanceId: string, accountId: string, options: RunScanOptions = {}): Promise<ScanRunResult> {
  const empty: ScanRunResult = { checked: 0, actioned: 0, dry_run: true, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 }

  if (isScannerGloballyDisabled()) {
    return { ...empty, service_errors: ['Bot scanning is currently disabled by the app administrator.'] }
  }

  const instance = getInstanceById(instanceId)
  if (!instance) return { ...empty, service_errors: ['Instance not found'] }

  const access_token = accessTokenFor(instanceId, options)
  if (!access_token) return { ...empty, service_errors: [noScannerAccountMessage(instanceId)] }

  const { instance_url } = instance
  let config = options.configOverride ?? getOrCreateScannerConfig(instanceId)

  try {
    const [{ instanceLanguage, registrationMode }, accountLookup] = await Promise.all([
      fetchInstanceSignals(instance_url, access_token),
      mastodonFetch(instance_url, access_token, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}`)
        .then((r) => ({ ok: true as const, account: r.data as AdminAccount }))
        .catch((err) => {
          if (err instanceof RateLimitError) throw err
          return { ok: false as const, error: err }
        }),
    ])

    if (!accountLookup.ok) {
      return { ...empty, service_errors: [`Account lookup failed: ${accountLookup.error instanceof Error ? accountLookup.error.message : 'unknown error'}`] }
    }
    const account = accountLookup.account
    // Preview only: the next real scan is what turns pending rules off.
    config = applyPendingRulesForMode(instanceId, config, registrationMode, false).config

    const scoringOptions = scoringOptionsFor(instanceId, instance_url, config)
    const inviteBatch = buildInviteRequestBatch([account], registrationMode)
    await resolveInviteChain(scoringOptions, instanceId, [account], instance_url, access_token)

    // Admin-tool preview: surface cross-instance reasons. scoreBatch is read-only,
    // and we never call recordActioned here, so nothing is persisted.
    const crossInstanceContrib = (await getScannerScoringHook()?.scoreBatch({
      instanceId, instanceUrl: instance_url, accounts: [account],
    })) ?? null

    const [prevActions, latestActions, storedStatuses] = await Promise.all([
      getLatestScannerActionsByAccount(instanceId, [account.id]),
      getLatestActionsByAccount(instanceId, [account.id]),
      getStoredAccountStatuses(instanceId, [account.id]),
    ])
    const prevAction = prevActions.get(account.id)
    const scored = await scoreAccountForPreview({
      account,
      instanceLanguage,
      instanceUrl: instance_url,
      accessToken: access_token,
      config,
      scoringOptions,
      // Empty on purpose: signals that depend on seeing other accounts in the
      // same batch (shared IP/display-name frequency, duplicate invite text)
      // can't fire for a single-account lookup — see the warning below.
      seenIps: new Map(),
      seenDisplayNames: new Map(),
      inviteBatch,
      crossInstanceContrib,
      history: { latestLogged: latestActions.get(account.id)?.action, previousStatus: storedStatuses.get(account.id) },
    })
    const { ipqs_api_calls, ipqs_cache_hits, service_errors } = scored
    const previewEntry = prevAction && wasReversed(prevAction, account) ? reinstatedPreview(scored.previewEntry) : scored.previewEntry

    return {
      checked: 1,
      actioned: isNegativeAction(previewEntry.predicted_action) ? 1 : 0,
      dry_run: true,
      preview: [previewEntry],
      ipqs_api_calls,
      ipqs_cache_hits,
      service_errors,
      warnings: [
        'Single-account check: signals that compare against other recent accounts (shared IP/subnet/display name/inbox/email domain, similar usernames, shared username templates, numbered username series, duplicate invite requests) are not included. A full scan may score this account higher.',
      ],
    }
  } catch (err) {
    if (err instanceof RateLimitError) {
      noteRateLimited(instanceId, err)
      return { ...empty, error: RATE_LIMITED_ERROR }
    }
    const errorMsg = err instanceof Error ? err.message : 'Unknown error'
    console.error(`[scanner:${instanceId}] Account scan error:`, err)
    Sentry.withScope(scope => {
      scope.setTag('instanceId', String(instanceId))
      Sentry.captureException(err)
    })
    return { ...empty, error: errorMsg }
  }
}

// dryRun defaults to true to preserve existing preview-only callers (POST
// /api/scanner/run-handles, /preview's handle variant). Pass false for a
// real scan (e.g. webhook-triggered) so matches actually get
// silenced/frozen/suspended and persisted, like a full runScan().
//
// Real runs share runScan's per-instance isScanning lock: Mastodon's
// admin action endpoint isn't idempotent, so a racing scan could
// double-apply an action under two different triggers. An account this
// call skips while a scan is in flight still gets caught by that scan —
// no coverage lost.
export async function runScanByHandles(instanceId: string, handles: string[], dryRun = true, options: RunScanOptions = {}): Promise<ScanRunResult> {
  if (dryRun) return runScanByHandlesUnlocked(instanceId, handles, dryRun, options)

  const state = getState(instanceId)
  if (state.isScanning) {
    return { checked: 0, actioned: 0, dry_run: false, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 }
  }
  state.isScanning = true
  broadcastState(instanceId)
  const trigger = options.trigger ?? null
  // Like runScan: a global switch-off is a quiet no-op, not a failed run.
  const record = (run: Omit<RecentScanRun, 'at' | 'kind' | 'trigger'>) => {
    if (!isScannerGloballyDisabled()) recordRecentRun(state, { kind: 'handles', trigger, ...run })
  }
  try {
    const result = await runScanByHandlesUnlocked(instanceId, handles, dryRun, options)
    // Early-outs (no token, no valid handles) report through service_errors with nothing checked.
    const error = result.error ?? (result.checked === 0 ? result.service_errors?.[0] ?? null : null)
    // Only hard errors raise the alert; a handle that wasn't found is not a scanner fault.
    if (result.error) setRunError(state, result.error)
    record({ ok: !error, checked: result.checked, actioned: result.actioned, error })
    return result
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    setRunError(state, error)
    record({ ok: false, checked: 0, actioned: 0, error })
    throw err
  } finally {
    state.isScanning = false
    broadcastState(instanceId)
  }
}

async function runScanByHandlesUnlocked(instanceId: string, handles: string[], dryRun: boolean, options: RunScanOptions): Promise<ScanRunResult> {
  const empty: ScanRunResult = { checked: 0, actioned: 0, dry_run: dryRun, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 }

  if (isScannerGloballyDisabled()) {
    return { ...empty, service_errors: ['Bot scanning is currently disabled by the app administrator.'] }
  }

  const instance = getInstanceById(instanceId)
  if (!instance) return { ...empty, service_errors: ['Instance not found'] }

  const access_token = accessTokenFor(instanceId, options)
  if (!access_token) return { ...empty, service_errors: [noScannerAccountMessage(instanceId)] }

  const { instance_url } = instance

  const cleaned = Array.from(new Set(
    handles
      .map((h) => h.trim().replace(/^@/, '').split('@')[0])
      .filter((h) => h.length > 0 && /^[A-Za-z0-9_]+$/.test(h))
  )).slice(0, 20)

  if (cleaned.length === 0) return { ...empty, service_errors: ['No valid handles supplied'] }

  const savedConfig = options.configOverride ?? getOrCreateScannerConfig(instanceId)

  try {
    const { instanceLanguage, registrationMode } = await fetchInstanceSignals(instance_url, access_token)
    const pendingRules = applyPendingRulesForMode(instanceId, savedConfig, registrationMode, !dryRun)
    const config = pendingRules.config

    const lookups = await mapWithConcurrency(cleaned, SCAN_CONCURRENCY, async (username) => {
      try {
        const match = await resolveAdminAccountByUsername(instance_url, access_token, username)
        if (!match) return { username, error: 'Not found' as const, account: null }
        return { username, error: null, account: match }
      } catch (err) {
        if (err instanceof RateLimitError) throw err
        return { username, error: err instanceof Error ? err.message : 'Lookup failed', account: null }
      }
    })

    const errors = lookups.filter((l) => l.account === null).map((l) => `@${l.username}: ${l.error}`)
    // Username lookup ignores case, so @Bob and @bob can return one account: score it once, and say so.
    const firstHandle = new Map<string, string>()
    const found = lookups
      .filter((l): l is { username: string; error: null; account: NonNullable<typeof l.account> } => l.account !== null)
      .filter((l) => {
        const first = firstHandle.get(l.account.id)
        if (first === undefined) { firstHandle.set(l.account.id, l.username); return true }
        errors.push(`@${l.username}: same account as @${first}`)
        return false
      })

    const foundAccounts = found.map((f) => f.account)
    const { seenIps, seenDisplayNames, batchUsernames, emailBatch, seenSubnets } = batchFrequencies(foundAccounts)
    const inviteBatch = buildInviteRequestBatch(foundAccounts, registrationMode)
    const scoringOptions = scoringOptionsFor(instanceId, instance_url, config)
    await resolveInviteChain(scoringOptions, instanceId, foundAccounts, instance_url, access_token)

    // scoreBatch is read-only; recordActioned (which persists actioned accounts
    // into the cross-instance fingerprint pool) is only called below for a real run.
    const crossInstanceContrib = (await getScannerScoringHook()?.scoreBatch({
      instanceId, instanceUrl: instance_url, accounts: found.map((f) => f.account),
    })) ?? null

    const foundIds = foundAccounts.map((a) => a.id)
    const [prevActionsByAccountId, allLatestActionsByAccount, storedStatuses] = await Promise.all([
      getLatestScannerActionsByAccount(instanceId, foundIds),
      getLatestActionsByAccount(instanceId, foundIds),
      getStoredAccountStatuses(instanceId, foundIds),
    ])
    const historyOf = (account: AdminAccount) =>
      ({ latestLogged: allLatestActionsByAccount.get(account.id)?.action, previousStatus: storedStatuses.get(account.id) })

    const scored = await mapWithConcurrency(found, SCAN_CONCURRENCY, ({ account }) =>
      scoreAccountForPreview({
        account,
        instanceLanguage,
        instanceUrl: instance_url,
        accessToken: access_token,
        config,
        scoringOptions,
        seenIps,
        seenDisplayNames,
        batchUsernames,
        emailBatch,
        seenSubnets,
        inviteBatch,
        crossInstanceContrib,
        history: historyOf(account),
      })
    )

    let ipqsApiCalls = 0
    let ipqsCacheHits = 0
    let actioned = 0, silenced = 0, frozen = 0, suspended = 0, rejected = 0, approved = 0
    let scopeErrorSeen = false
    const allServiceErrors = new Set<string>(errors)
    const warnings: string[] = pendingRules.warning ? [pendingRules.warning] : []
    const preview: import('./scanner-types.js').DryRunEntry[] = []
    // Actioned on their own score; only these go to the scoring hook.
    const actionedAccounts: AdminAccount[] = []
    // Unique per real run so account_scan_results rows are tagged consistently
    // with runScan's convention — not used for pruning here since a targeted
    // handle scan never owns the full instance snapshot (see upsertAccountScanResult
    // call below, which upserts without pruning other accounts' rows).
    const scanRunId = dryRun ? 0 : Date.now()

    for (let i = 0; i < scored.length; i++) {
      const r = scored[i]
      const account = found[i].account
      ipqsApiCalls += r.ipqs_api_calls
      ipqsCacheHits += r.ipqs_cache_hits
      r.service_errors?.forEach((e) => allServiceErrors.add(e))
      // As in runScan: never re-apply an action an admin has since reversed.
      const prevAction = prevActionsByAccountId.get(account.id)
      const reinstated = prevAction && wasReversed(prevAction, account) ? prevAction : null

      if (dryRun) {
        const entry = reinstated ? reinstatedPreview(r.previewEntry) : r.previewEntry
        if (isNegativeAction(entry.predicted_action)) actioned++
        preview.push(entry)
        continue
      }

      // Real run: decide against the account's actual current state (not the
      // forced suspended:false scoreAccountForPreview uses for its prediction)
      // so an already-actioned account isn't re-actioned. scoreAccountForPreview
      // already noted any approve held back.
      const holds = approveHoldsFor(account.id, r.service_errors, crossInstanceContrib, restrictedWhilePending(account, historyOf(account)))
      let action = skipForAssignedRole(decideAction(r.score, config, account, holds), account, r.reasons)
      if (reinstated) {
        if (isNegativeAction(action)) {
          r.reasons.push(REINSTATED_REASON)
          action = 'none'
        }
        await recordReinstatement(instanceId, account, reinstated, allLatestActionsByAccount.get(account.id)?.action)
      }
      let didAction = false
      if (action !== 'none') {
        const result = await applyAccountAction(
          instanceId, instance_url, access_token, account, action,
          r.score, r.raw_score, r.reasons, r.signals, r.accountStatus, config, r.ipCountryCode, r.dns, options.trigger,
          r.previewEntry.ip_reputation, r.previewEntry.email_reputation
        )
        didAction = result.didAction
        if (result.scopeError) scopeErrorSeen = true
      }
      if (didAction && action === 'approved') approved++
      else if (didAction) {
        actioned++
        if (action === 'silenced') silenced++
        else if (action === 'frozen') frozen++
        else if (action === 'suspended') suspended++
        else if (action === 'rejected') rejected++
        if (actionedWithoutHook(r.base_raw_score, config, account)) actionedAccounts.push(account)
      }
      const statusAfter = statusAfterAction(r.accountStatus, action, didAction)

      await upsertAccountScanResult({
        instanceId,
        accountId: account.id,
        scanRunId,
        username: account.username,
        score: r.score,
        rawScore: r.raw_score,
        reasons: r.reasons,
        // Persist the decided action even if applying it failed (e.g. a scope
        // error) — mirrors runScan's convention so a failed enforcement attempt
        // stays visible to the admin instead of looking like a clean account.
        predictedAction: action,
        didAction,
        accountStatus: statusAfter,
        ipCountryCode: r.ipCountryCode,
        inviteRequest: account.invite_request?.slice(0, 500) ?? null,
        dns: r.dns,
        ipReputation: r.previewEntry.ip_reputation,
        emailReputation: r.previewEntry.email_reputation,
      })

      preview.push(buildPreviewEntry(
        account, r.score, r.raw_score, r.reasons, action,
        statusAfter, r.ipCountryCode, r.dns,
        r.previewEntry.ip_reputation, r.previewEntry.email_reputation
      ))
    }

    if (!dryRun) {
      if (actionedAccounts.length) {
        await getScannerScoringHook()?.recordActioned?.({
          instanceId, instanceUrl: instance_url, accounts: actionedAccounts,
        })
      }
      recordScanRun(instanceId,
        { checked: found.length, actioned, silenced, frozen, suspended, rejected, approved, ipqs_api_calls: ipqsApiCalls, ipqs_cache_hits: ipqsCacheHits },
        config.timezone)
      const scopeWarning = recordScopeErrorOutcome(instanceId, scopeErrorSeen, options.tokenOverride != null)
      if (scopeWarning) warnings.push(scopeWarning)
      console.log(`[scanner:${instanceId}] Checked ${found.length} handle(s), actioned ${actioned}`)
    }

    return {
      checked: found.length,
      actioned,
      dry_run: dryRun,
      preview,
      ipqs_api_calls: ipqsApiCalls,
      ipqs_cache_hits: ipqsCacheHits,
      service_errors: allServiceErrors.size > 0 ? [...allServiceErrors] : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
    }
  } catch (err) {
    if (err instanceof RateLimitError) {
      noteRateLimited(instanceId, err)
      return { ...empty, error: RATE_LIMITED_ERROR }
    }
    const errorMsg = err instanceof Error ? err.message : 'Unknown error'
    console.error(`[scanner:${instanceId}] Handle scan error:`, err)
    Sentry.withScope(scope => {
      scope.setTag('instanceId', String(instanceId))
      Sentry.captureException(err)
    })
    return { ...empty, error: errorMsg }
  }
}

// Exported for testing. Returns 0 when the instance has never run (run immediately)
// or when the interval has already elapsed; otherwise returns the ms remaining.
export function computeInitialDelay(lastRunAt: number | null, intervalMs: number, now = Date.now()): number {
  return lastRunAt ? Math.max(0, intervalMs - (now - lastRunAt * 1000)) : 0
}

// Bounds how many interval-triggered scans run at once, process-wide — see
// MAX_CONCURRENT_INTERVAL_SCANS. A simple counting semaphore: release() hands
// the slot straight to the next waiter rather than decrementing-then-letting-
// acquire()-re-increment, so no slot is ever briefly "free" for an unrelated
// caller to grab between a release and its intended handoff.
let activeIntervalScans = 0
const intervalScanWaiters: Array<() => void> = []

async function acquireIntervalScanSlot(): Promise<void> {
  if (activeIntervalScans < MAX_CONCURRENT_INTERVAL_SCANS) {
    activeIntervalScans++
    return
  }
  await new Promise<void>(resolve => intervalScanWaiters.push(resolve))
}

function releaseIntervalScanSlot(): void {
  const next = intervalScanWaiters.shift()
  if (next) next()
  else activeIntervalScans--
}

// For the Scanner Health dashboard — a live read of how saturated the
// interval-scan concurrency gate currently is.
export function getIntervalScanConcurrency(): { active: number; queued: number; max: number } {
  return { active: activeIntervalScans, queued: intervalScanWaiters.length, max: MAX_CONCURRENT_INTERVAL_SCANS }
}

async function runIntervalScan(instanceId: string, options: RunScanOptions): Promise<void> {
  // Paused, not stopped: the timer keeps ticking and the next run goes ahead once allowed.
  if (!getScannerEntitlements(instanceId).scheduledScanningEnabled) return
  await acquireIntervalScanSlot()
  try {
    await runScan(instanceId, false, options)
  } catch (err) {
    console.error(`[scanner:${instanceId}] Interval scan failed:`, err)
  } finally {
    releaseIntervalScanSlot()
  }
}

// FNV-1a 32-bit, normalized to [0, 1). Not for security — just a fast,
// well-distributed way to turn an instance id into a stable position within
// the jitter window. Exported for testing.
export function hashUnitInterval(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) / 0x100000000
}

// Exported for testing. An immediate (0ms) delay means either this instance
// never ran before, or it's overdue — both true for every enabled instance
// right after a restart. Jitter spreads that pile-up across the window
// instead of firing every instance in the same tick; a non-zero delay
// (mid-cycle, not overdue) and jitterFirstRun=false (a single on-demand
// start, e.g. an admin just enabled scanning) both pass the delay through
// unchanged — an immediate first run is the expected, interactive behavior
// there. Deterministic by instanceId (via hash, not Math.random()) so a
// given instance lands in the same relative spot in the window on every
// restart — evenly spread across instances, but stable and predictable
// rather than reshuffled (and potentially re-clustered by chance) every boot.
export function applyStartupJitter(
  remainingMs: number, intervalMs: number, jitterFirstRun: boolean, instanceId: string, hash: (id: string) => number = hashUnitInterval
): number {
  if (remainingMs !== 0 || !jitterFirstRun) return remainingMs
  return Math.floor(hash(instanceId) * Math.min(intervalMs, STARTUP_JITTER_WINDOW_MS))
}

export function startScanner(instanceId: string, opts: { jitterFirstRun?: boolean } = {}): void {
  stopScanner(instanceId)
  const config = getOrCreateScannerConfig(instanceId)
  if (!config.enabled) return

  if (!config.interval_enabled) {
    console.log(`[scanner:${instanceId}] Starting — webhook-only mode`)
    return
  }

  // Correct even against a config saved while on a higher tier — the floor
  // is enforced here regardless of what's stored, not just at save time.
  const intervalMinutes = effectiveIntervalMinutes(config, getScannerEntitlements(instanceId))
  const ms = intervalMinutes * 60 * 1000
  const remainingMs = applyStartupJitter(computeInitialDelay(config.last_run_at, ms), ms, opts.jitterFirstRun ?? false, instanceId)

  const state = getState(instanceId)
  const intervalOptions: RunScanOptions = { trigger: 'interval' }
  if (remainingMs === 0) {
    console.log(`[scanner:${instanceId}] Starting — every ${intervalMinutes} min`)
    void runIntervalScan(instanceId, intervalOptions)
    state.timer = setInterval(() => void runIntervalScan(instanceId, intervalOptions), ms)
  } else {
    console.log(`[scanner:${instanceId}] Starting — every ${intervalMinutes} min, first run in ${Math.round(remainingMs / 1000)}s`)
    state.timer = setTimeout(() => {
      void runIntervalScan(instanceId, intervalOptions)
      state.timer = setInterval(() => void runIntervalScan(instanceId, intervalOptions), ms)
    }, remainingMs)
  }
}

export function stopScanner(instanceId: string): void {
  const state = getState(instanceId)
  if (state.timer !== null) {
    clearInterval(state.timer)
    state.timer = null
    console.log(`[scanner:${instanceId}] Stopped`)
  }
}
