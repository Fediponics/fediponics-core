import * as Sentry from '@sentry/node'
import { recordScannerAction, getActionedAccountIds, deleteSignupQueueEntriesForAccount } from './db/index.js'
import { mastodonFetch, mastodonRequest, RateLimitError, isOutsideScopesError, isDuplicateEmailError, isRecordNotFoundError, isNotPermittedError, isAccountWithoutUserError, isServerError } from './scanner-mastodon.js'
import { scoreAccount, type ScoringOptions } from './scanner-scoring.js'
import type { DryRunEntry, DomainDnsResult, IpReputationResult, IpqsEmailResult } from './scanner-types.js'
import type { ScannerConfig } from './db/scanner-config.js'
import type { ScannerAction, ScannerActionTrigger, ScoredSignal } from '../shared/scanner-action-types.js'
import { DEFAULT_ACTION_MESSAGES, interpolateActionMessage } from '../shared/scanner-defaults.js'
import { SCAN_CONCURRENCY } from './scanner-constants.js'
import type { InviteRequestBatch } from './scanner-scoring-account.js'
import type { EmailBatch } from './scanner-scoring-email.js'
import type { SubnetBatch } from './scanner-scoring-ip.js'
import type { AccountScoreContribution, ScoreBatchResult } from './scanner-hooks.js'

export type AdminAccount = Parameters<typeof scoreAccount>[0] & { suspended: boolean; domain: string | null }
// The silence/freeze/suspend steps; reject is separate (pending accounts only).
export type LadderAction = Extract<ScannerAction, 'silenced' | 'frozen' | 'suspended'>
export type Action = LadderAction | 'rejected' | 'approved' | 'none'
// Moderation actions against the account (everything but an approve).
export const isNegativeAction = (a: Action): a is LadderAction | 'rejected' => a !== 'none' && a !== 'approved'
export type AccountStatus = {
  suspended: boolean; silenced: boolean; disabled: boolean; approved: boolean; confirmed: boolean
}
type DecisionState = { suspended: boolean; silenced: boolean; disabled: boolean; approved: boolean }

export const ACTION_TYPE: Record<LadderAction, string> = {
  suspended: 'suspend',
  frozen: 'disable',
  silenced: 'silence',
}

export function buildActionMessage(
  action: LadderAction,
  config: ScannerConfig,
  account: { username: string },
): string {
  const override =
    action === 'silenced' ? config.silence_action_message :
    action === 'frozen' ? config.freeze_action_message :
    config.suspend_action_message
  const template = override ?? DEFAULT_ACTION_MESSAGES[action]
  return interpolateActionMessage(template, { username: account.username })
}

// Combines a base scorer's unfloored net_score with an optional cross-instance
// (or other hook-supplied) contribution, then applies the single 0-100 cap.
// Shared by runScan's per-account loop (scanner.ts) and scoreAccountForPreview
// below so the two scan paths can't drift apart on this formula again — they
// already had, once, before this helper existed.
export function combineScore(
  baseRawScore: number,
  contrib: AccountScoreContribution | undefined | null,
): { score: number; raw_score: number } {
  const raw_score = Math.max(0, contrib ? baseRawScore + contrib.score : baseRawScore)
  return { score: Math.min(100, raw_score), raw_score }
}

export function approveHoldsFor(
  accountId: string, serviceErrors: string[] | undefined, contrib: ScoreBatchResult | null, restricted = false,
): ApproveHolds {
  const hookMissed = contrib?.unscored?.has(accountId) === true
  return { lookupsFailed: (serviceErrors?.length ?? 0) > 0 || hookMissed, restricted }
}

// The status after an approve that landed (Mastodon's approve also re-enables).
export function statusAfterAction(status: AccountStatus, action: Action, landed: boolean): AccountStatus {
  return landed && action === 'approved' ? { ...status, approved: true, disabled: false } : status
}

// Whether an action would have fired on the account's own score, without
// the scoring hook's contribution.
export function actionedWithoutHook(
  baseRawScore: number,
  config: ScannerConfig,
  account: DecisionState
): boolean {
  return isNegativeAction(decideAction(combineScore(baseRawScore, null).score, config, account))
}

export const APPROVE_SKIPPED_REASON = 'Not auto-approved — a lookup failed, so the score may be missing signals'
export const APPROVE_RESTRICTED_REASON = 'Not auto-approved — the account is limited or frozen, and approving it would lift that'

// Reasons to leave an approve to a moderator. lookupsFailed: a failed lookup
// scores as clean. restricted: Mastodon's approve would undo a freeze.
export type ApproveHolds = { lookupsFailed?: boolean; restricted?: boolean }

// With reject or approve on, an account awaiting approval is rejected,
// approved or left for a moderator; silence/freeze/suspend wait until it's
// approved.
export function decideAction(
  score: number,
  config: ScannerConfig,
  account: DecisionState,
  holds: ApproveHolds = {},
): Action {
  if ((config.reject_enabled || config.approve_enabled) && !account.approved) {
    // A reject would delete a suspended account and free its username and email.
    if (account.suspended) return 'none'
    if (config.reject_enabled && score >= config.reject_threshold) return 'rejected'
    if (config.approve_enabled && score <= config.approve_threshold && !holds.lookupsFailed && !holds.restricted) return 'approved'
    return 'none'
  }
  return decideLadderAction(score, config, account)
}

// Why an approve was held back, or null when it wasn't.
export function approveHeldReason(score: number, config: ScannerConfig, account: DecisionState, holds: ApproveHolds): string | null {
  if (decideAction(score, config, account) !== 'approved') return null
  return holds.restricted ? APPROVE_RESTRICTED_REASON : holds.lookupsFailed ? APPROVE_SKIPPED_REASON : null
}

// What we've seen of an account before: its latest logged action, and its
// status at the last scan that stored it.
export type AccountHistory = { latestLogged?: ScannerAction; previousStatus?: { disabled: boolean } }

// Whether a disabled account was frozen. Mastodon also disables pending
// accounts when it postpones confirmation emails, but those can't be confirmed
// yet; an unconfirmed one counts only once logged frozen or seen turning disabled.
export function frozenByModerator(
  account: { disabled: boolean; approved: boolean; confirmed: boolean },
  history: AccountHistory = {},
): boolean {
  return account.disabled && (account.approved || account.confirmed
    || history.latestLogged === 'frozen' || history.previousStatus?.disabled === false)
}

// A limited or frozen pending account is left to a moderator: approving would lift it.
export function restrictedWhilePending(
  account: { silenced: boolean; disabled: boolean; approved: boolean; confirmed: boolean },
  history: AccountHistory = {},
): boolean {
  return account.silenced || frozenByModerator(account, history)
}

function decideLadderAction(
  score: number,
  config: ScannerConfig,
  account: { suspended: boolean; silenced: boolean; disabled: boolean }
): LadderAction | 'none' {
  if (config.suspend_enabled && !account.suspended && score >= config.suspend_threshold) return 'suspended'
  if (config.freeze_enabled && !account.disabled && score >= config.freeze_threshold) return 'frozen'
  if (config.silence_enabled && !account.silenced && !account.disabled && score >= config.silence_threshold) return 'silenced'
  return 'none'
}

const EVERYONE_ROLE_ID = '-99'

// Roles are assigned by hand (and Mastodon refuses actions on ones that
// outrank the token's), so never auto-action an account holding one.
export function skipForAssignedRole(
  action: Action,
  account: { role?: { id: string; name: string } | null },
  reasons: string[],
): Action {
  const role = account.role
  if (action === 'none' || !role || role.id === EVERYONE_ROLE_ID) return action
  reasons.push(`Action skipped — account holds ${role.name ? `the "${role.name}"` : 'an assigned'} role on this instance`)
  return 'none'
}

// Like Promise.all(items.map(fn)) but with at most `limit` in flight, so
// a full scan doesn't burst hundreds of concurrent requests. Order is
// preserved; the first rejection stops new tasks and propagates.
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  let failed = false
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed) {
      const i = next++
      if (i >= items.length) return
      try {
        results[i] = await fn(items[i])
      } catch (err) {
        failed = true
        throw err
      }
    }
  })
  await Promise.all(workers)
  return results
}

// When a scanner action was manually reversed, decides which reversal
// record to write. Only fires while the scanner's own
// action is still the latest log entry — otherwise it's already
// recorded/superseded, and writing again would let this guard and the
// state-detection guard alternate spurious rows on every scan.
export function reversalActionToRecord(
  prevAction: LadderAction,
  latestLoggedAction: ScannerAction | undefined,
): 'unsuspended' | 'unsilenced' | 'unfrozen' | null {
  const reversalAction =
    prevAction === 'suspended' ? 'unsuspended' as const :
    prevAction === 'silenced' ? 'unsilenced' as const : 'unfrozen' as const
  return latestLoggedAction === prevAction ? reversalAction : null
}

export function buildPreviewEntry(
  account: AdminAccount,
  score: number,
  raw_score: number,
  reasons: string[],
  action: Action,
  accountStatus: AccountStatus,
  ipCountryCode: string | null = null,
  dns: DomainDnsResult | null = null,
  ipReputation: IpReputationResult | null = null,
  emailReputation: IpqsEmailResult | null = null,
): DryRunEntry {
  return {
    account_id: account.id,
    username: account.username,
    email: account.email,
    score,
    raw_score,
    reasons,
    predicted_action: action,
    account_status: accountStatus,
    created_at: account.created_at,
    domain: account.domain,
    ip: account.ip,
    ip_country_code: ipCountryCode,
    ips: account.ips,
    invite_request: account.invite_request,
    display_name: account.account.display_name,
    bio: account.account.note,
    avatar: account.account.avatar,
    header: account.account.header,
    bot: account.account.bot,
    profile_fields: account.account.fields,
    followers_count: account.account.followers_count,
    following_count: account.account.following_count,
    statuses_count: account.account.statuses_count,
    last_status_at: account.account.last_status_at,
    dns,
    ip_reputation: ipReputation,
    email_reputation: emailReputation,
  }
}

// Scores a single account and builds its preview entry — the part of the
// per-account pipeline shared by runScan, runScanByHandles, and
// runScanForAccountId (scanner.ts). Batch-level concerns (looking accounts
// up, building seenIps/seenDisplayNames/inviteBatch across the batch,
// computing crossInstanceContrib) stay in the caller since they differ
// between a bulk scan and a single-account lookup; this only covers the part
// that's identical either way, so scoring logic can't drift between callers.
export async function scoreAccountForPreview(params: {
  account: AdminAccount
  instanceLanguage: string | null
  instanceUrl: string
  accessToken: string
  config: ScannerConfig
  scoringOptions: ScoringOptions
  seenIps: Map<string, number>
  seenDisplayNames: Map<string, number>
  inviteBatch: InviteRequestBatch
  batchUsernames?: readonly string[]
  emailBatch?: EmailBatch
  seenSubnets?: SubnetBatch
  crossInstanceContrib: ScoreBatchResult | null
  history?: AccountHistory
}): Promise<{
  previewEntry: DryRunEntry
  ipqs_api_calls: number
  ipqs_cache_hits: number
  service_errors?: string[]
  // Raw scoring ingredients (score/reasons/signals) — not present on
  // previewEntry — so callers that need to actually apply an action (e.g. a
  // webhook-triggered scan) can pass them straight to
  // applyAccountAction/recordScannerAction without re-deriving them.
  score: number
  raw_score: number
  // Score before the scoring hook's contribution was added.
  base_raw_score: number
  reasons: string[]
  signals: ScoredSignal[]
  accountStatus: AccountStatus
  ipCountryCode: string | null
  dns: DomainDnsResult | null
}> {
  const {
    account, instanceLanguage, instanceUrl, accessToken, config, scoringOptions,
    seenIps, seenDisplayNames, inviteBatch, batchUsernames, emailBatch, seenSubnets, crossInstanceContrib,
  } = params

  const {
    raw_score: baseRawScore, net_score: baseNetScore, reasons, signals, ipqs_api_calls, ipqs_cache_hits,
    service_errors, ip_country_code, dns, ip_reputation, email_reputation,
  } = await scoreAccount(
    account, instanceLanguage, instanceUrl, accessToken, config.timezone,
    seenIps, seenDisplayNames, scoringOptions, inviteBatch, batchUsernames, emailBatch, seenSubnets,
  )

  const contrib = crossInstanceContrib?.get(account.id)
  const { score, raw_score } = combineScore(baseNetScore, contrib)
  if (contrib) { reasons.push(...contrib.reasons); signals.push(...contrib.signals) }

  // Pass suspended:false so an already-suspended account still gets a
  // 'suspended' prediction in this preview-only path (it's an admin-tool
  // query, not a scan).
  const decisionState = { suspended: false, silenced: account.silenced, disabled: account.disabled, approved: account.approved }
  const holds = approveHoldsFor(account.id, service_errors, crossInstanceContrib, restrictedWhilePending(account, params.history))
  const held = approveHeldReason(score, config, decisionState, holds)
  if (held) reasons.push(held)
  const action = skipForAssignedRole(decideAction(score, config, decisionState, holds), account, reasons)

  const accountStatus: AccountStatus = {
    suspended: account.suspended,
    silenced: account.silenced,
    disabled: account.disabled,
    approved: account.approved,
    confirmed: account.confirmed,
  }

  return {
    ipqs_api_calls,
    ipqs_cache_hits,
    service_errors,
    previewEntry: buildPreviewEntry(account, score, raw_score, reasons, action, accountStatus, ip_country_code, dns, ip_reputation, email_reputation),
    score,
    raw_score,
    base_raw_score: baseRawScore,
    reasons,
    signals,
    accountStatus,
    ipCountryCode: ip_country_code,
    dns,
  }
}

const ACTION_STATUS_FIELD = {
  suspended: 'suspended',
  frozen: 'disabled',
  silenced: 'silenced',
  approved: 'approved',
} as const satisfies Record<LadderAction | 'approved', keyof AccountStatus>

// Whether the account is now in the state `action` sets, having not been
// before; for a reject, whether the account is gone. A lookup failure other
// than a rate limit counts as "no" so the original error is reported.
async function actionLanded(
  instance_url: string,
  access_token: string,
  accountId: string,
  action: Exclude<Action, 'none'>,
  before: AccountStatus,
): Promise<boolean> {
  const field = action === 'rejected' ? null : ACTION_STATUS_FIELD[action]
  if (field && before[field]) return false
  try {
    const { data } = await mastodonFetch(instance_url, access_token, `/api/v1/admin/accounts/${accountId}`)
    return field != null && (data as Partial<AccountStatus>)[field] === true
  } catch (err) {
    if (err instanceof RateLimitError) throw err
    return field == null && isRecordNotFoundError(err)
  }
}

// Whether the account is gone or has lost its user row (email reads null),
// confirming a bare 403 came from a deletion in progress.
async function accountUserGone(instance_url: string, access_token: string, accountId: string): Promise<boolean> {
  try {
    const { data } = await mastodonFetch(instance_url, access_token, `/api/v1/admin/accounts/${accountId}`)
    // An explicit null only: a body missing the key isn't proof of a deletion.
    return typeof data === 'object' && data !== null && 'email' in data && data.email === null
  } catch (err) {
    if (err instanceof RateLimitError) throw err
    return isRecordNotFoundError(err)
  }
}

// Mastodon rolls back concurrent suspends of accounts sharing an email, so
// action requests go one at a time per instance.
const actionQueues = new Map<string, Promise<void>>()
function runActionSerially<T>(instanceId: string, fn: () => Promise<T>): Promise<T> {
  const run = (actionQueues.get(instanceId) ?? Promise.resolve()).then(fn)
  const tail = run.then(() => {}, () => {})
  actionQueues.set(instanceId, tail)
  void tail.then(() => {
    if (actionQueues.get(instanceId) === tail) actionQueues.delete(instanceId)
  })
  return run
}

export async function applyAccountAction(
  instanceId: string,
  instance_url: string,
  access_token: string,
  account: AdminAccount,
  action: Exclude<Action, 'none'>,
  score: number,
  raw_score: number,
  reasons: string[],
  signals: ScoredSignal[],
  accountStatus: AccountStatus,
  config: ScannerConfig,
  ipCountry: string | null,
  dns: DomainDnsResult | null,
  trigger?: ScannerActionTrigger,
  ipReputation: IpReputationResult | null = null,
  emailReputation: IpqsEmailResult | null = null,
): Promise<{ didAction: boolean; scopeError: boolean }> {
  const rejecting = action === 'rejected'
  const approving = action === 'approved'
  const type = rejecting ? 'reject' : approving ? 'approve' : ACTION_TYPE[action]
  const request = rejecting || approving
    ? () => mastodonRequest(instance_url, access_token, `/api/v1/admin/accounts/${account.id}/${type}`, 'POST', {})
    : () => mastodonRequest(instance_url, access_token, `/api/v1/admin/accounts/${account.id}/action`, 'POST', { type, text: buildActionMessage(action, config, account) })
  const done = (didAction: boolean, scopeError = false) => ({ didAction, scopeError })
  const recordApplied = async () => {
    // An account we just actioned must never be onboarded — drop it from
    // the queue here, saving the onboarding tick a per-account fetch. An
    // approved one is exactly who onboarding is for.
    if (!approving) deleteSignupQueueEntriesForAccount(instanceId, account.id)
    await recordScannerAction({
      instanceId,
      accountId: account.id,
      action,
      source: 'scanner',
      trigger,
      username: account.username,
      score,
      reasons,
      signals,
      rawScore: raw_score,
      ipCountry,
      beforeState: accountStatus,
      thresholds: {
        silence: config.silence_threshold, freeze: config.freeze_threshold, suspend: config.suspend_threshold,
        ...(rejecting ? { reject: config.reject_threshold } : {}),
        ...(approving ? { approve: config.approve_threshold } : {}),
      },
      dns,
      ipReputation,
      emailReputation,
    })
  }
  try {
    await runActionSerially(instanceId, request)
    await recordApplied()
    return done(true)
  } catch (err) {
    if (err instanceof RateLimitError) throw err
    if (err instanceof Error && err.name === 'TimeoutError') {
      console.warn(`[scanner:${instanceId}] Mastodon action POST timed out for ${account.username}`)
      return done(false)
    }
    // A 403 "outside authorized scopes" means the token lacks admin:write
    // — token-wide, not per-account, so don't spam Sentry; the caller
    // surfaces one warning.
    if (isOutsideScopesError(err)) {
      console.warn(`[scanner:${instanceId}] Account action skipped — token lacks admin:write scope`)
      return done(false, true)
    }
    // A pre-existing duplicate email on the instance, not a bug on our end
    // or anything a retry fixes — skip it without Sentry noise.
    if (isDuplicateEmailError(err)) {
      console.warn(`[scanner:${instanceId}] Account action skipped for ${account.username} — instance reports a duplicate email on this account`)
      return done(false)
    }
    // The account is already gone by the time we act on it — actioned or
    // deleted directly on the instance in the window since our lookup.
    // Not a bug on our end or anything a retry fixes.
    if (isRecordNotFoundError(err)) {
      console.warn(`[scanner:${instanceId}] Account action skipped for ${account.username} — account no longer exists on the instance`)
      return done(false)
    }
    if ((approving || rejecting) && isAccountWithoutUserError(err) && await accountUserGone(instance_url, access_token, account.id)) {
      console.warn(`[scanner:${instanceId}] ${type} skipped for ${account.username} — account is already being deleted on the instance`)
      return done(false)
    }
    if (isNotPermittedError(err)) {
      // Mastodon refuses to approve or reject an approved account: a moderator
      // got there first, and the account.approved rescan (or the next scan) takes over.
      if (approving || rejecting) {
        console.warn(`[scanner:${instanceId}] ${type} skipped for ${account.username} — no longer awaiting approval on the instance`)
        return done(false)
      }
      // The target's role outranks the token owner's (a role assigned since
      // our listing fetch). Not a bug on our end or anything a retry fixes.
      console.warn(`[scanner:${instanceId}] Account action skipped for ${account.username} — the instance refused it (account's role outranks the token's)`)
      return done(false)
    }
    // Mastodon commits the action before its follow-up jobs, so a 5xx can
    // still mean it landed — check, or the next scan credits it to a moderator.
    if (isServerError(err) && await actionLanded(instance_url, access_token, account.id, action, accountStatus)) {
      console.warn(`[scanner:${instanceId}] Mastodon returned an error actioning ${account.username}, but the ${type} was applied — recording it`)
      await recordApplied()
      return done(true)
    }
    console.error(`[scanner:${instanceId}] Failed to action account ${account.username}:`, err)
    Sentry.withScope(scope => {
      scope.setTag('instanceId', String(instanceId))
      scope.setTag('accountId', account.id)
      scope.setTag('action', type)
      Sentry.captureException(err)
    })
    return done(false)
  }
}

// Resolves inviter IDs currently negatively actioned: DB records first
// (fast), then live Mastodon state for any not already confirmed —
// catching inviters re-silenced directly on Mastodon after their last DB
// record.
export async function resolveActionedInviterIds(
  instanceId: string,
  inviterIds: string[],
  instance_url: string,
  access_token: string,
): Promise<Set<string>> {
  if (inviterIds.length === 0) return new Set()
  const dbActioned = await getActionedAccountIds(instanceId, inviterIds)
  const toCheck = inviterIds.filter(id => !dbActioned.has(id))
  const apiActioned = new Set<string>()
  await mapWithConcurrency(toCheck, SCAN_CONCURRENCY, async id => {
    try {
      const { data } = await mastodonFetch(instance_url, access_token, `/api/v1/admin/accounts/${id}`)
      const acct = data as { silenced?: boolean; suspended?: boolean; disabled?: boolean } | null
      if (acct?.silenced || acct?.suspended || acct?.disabled) apiActioned.add(id)
    } catch (err) {
      if (err instanceof RateLimitError) throw err
    }
  })
  return new Set([...dbActioned, ...apiActioned])
}
