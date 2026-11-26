import * as Sentry from '@sentry/node'
import { recordScannerAction, getActionedAccountIds, deleteSignupQueueEntriesForAccount } from './db/index.js'
import { mastodonFetch, mastodonRequest, RateLimitError, isOutsideScopesError, isDuplicateEmailError, isRecordNotFoundError, isNotPermittedError, isServerError } from './scanner-mastodon.js'
import { scoreAccount, type ScoringOptions } from './scanner-scoring.js'
import type { DryRunEntry, DomainDnsResult, IpReputationResult, IpqsEmailResult } from './scanner-types.js'
import type { ScannerConfig } from './db/scanner-config.js'
import type { ScannerAction, ScannerActionTrigger, ScoredSignal } from '../shared/scanner-action-types.js'
import { DEFAULT_ACTION_MESSAGES, interpolateActionMessage } from '../shared/scanner-defaults.js'
import { SCAN_CONCURRENCY } from './scanner-constants.js'
import type { InviteRequestBatch } from './scanner-scoring-account.js'
import type { AccountScoreContribution } from './scanner-hooks.js'

export type AdminAccount = Parameters<typeof scoreAccount>[0] & { suspended: boolean; domain: string | null }
export type Action = Extract<ScannerAction, 'silenced' | 'frozen' | 'suspended'> | 'none'
export type AccountStatus = {
  suspended: boolean; silenced: boolean; disabled: boolean; approved: boolean; confirmed: boolean
}

export const ACTION_TYPE: Record<Exclude<Action, 'none'>, string> = {
  suspended: 'suspend',
  frozen: 'disable',
  silenced: 'silence',
}

export function buildActionMessage(
  action: Exclude<Action, 'none'>,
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

// Combines a base scorer's uncapped raw_score with an optional cross-instance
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

// Whether an action would have fired on the account's own score, without
// the scoring hook's contribution.
export function actionedWithoutHook(
  baseRawScore: number,
  config: ScannerConfig,
  account: { suspended: boolean; silenced: boolean; disabled: boolean }
): boolean {
  return decideAction(combineScore(baseRawScore, null).score, config, account) !== 'none'
}

export function decideAction(
  score: number,
  config: ScannerConfig,
  account: { suspended: boolean; silenced: boolean; disabled: boolean }
): Action {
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
  prevAction: Exclude<Action, 'none'>,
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
  crossInstanceContrib: Map<string, AccountScoreContribution> | null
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
  const { account, instanceLanguage, instanceUrl, accessToken, config, scoringOptions, seenIps, seenDisplayNames, inviteBatch, crossInstanceContrib } = params

  const {
    raw_score: baseRawScore, reasons, signals, ipqs_api_calls, ipqs_cache_hits,
    service_errors, ip_country_code, dns, ip_reputation, email_reputation,
  } = await scoreAccount(account, instanceLanguage, instanceUrl, accessToken, config.timezone, seenIps, seenDisplayNames, scoringOptions, inviteBatch)

  const contrib = crossInstanceContrib?.get(account.id)
  const { score, raw_score } = combineScore(baseRawScore, contrib)
  if (contrib) { reasons.push(...contrib.reasons); signals.push(...contrib.signals) }

  // Pass suspended:false so an already-suspended account still gets a
  // 'suspended' prediction in this preview-only path (it's an admin-tool
  // query, not a scan).
  const action = skipForAssignedRole(
    decideAction(score, config, { suspended: false, silenced: account.silenced, disabled: account.disabled }),
    account, reasons,
  )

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
} as const satisfies Record<Exclude<Action, 'none'>, keyof AccountStatus>

// Whether the account is now in the state `action` sets, having not been
// before. A lookup failure other than a rate limit counts as "no" so the
// original error is reported.
async function actionLanded(
  instance_url: string,
  access_token: string,
  accountId: string,
  action: Exclude<Action, 'none'>,
  before: AccountStatus,
): Promise<boolean> {
  const field = ACTION_STATUS_FIELD[action]
  if (before[field]) return false
  try {
    const { data } = await mastodonFetch(instance_url, access_token, `/api/v1/admin/accounts/${accountId}`)
    return (data as Partial<AccountStatus>)[field] === true
  } catch (err) {
    if (err instanceof RateLimitError) throw err
    return false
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
  const type = ACTION_TYPE[action]
  const text = buildActionMessage(action, config, account)
  const recordApplied = async () => {
    // An account we just actioned must never be onboarded — drop it from
    // the queue here, saving the onboarding tick a per-account fetch.
    deleteSignupQueueEntriesForAccount(instanceId, account.id)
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
      thresholds: { silence: config.silence_threshold, freeze: config.freeze_threshold, suspend: config.suspend_threshold },
      dns,
      ipReputation,
      emailReputation,
    })
  }
  try {
    await runActionSerially(instanceId, () => mastodonRequest(instance_url, access_token, `/api/v1/admin/accounts/${account.id}/action`, 'POST', { type, text }))
    await recordApplied()
    return { didAction: true, scopeError: false }
  } catch (err) {
    if (err instanceof RateLimitError) throw err
    if (err instanceof Error && err.name === 'TimeoutError') {
      console.warn(`[scanner:${instanceId}] Mastodon action POST timed out for ${account.username}`)
      return { didAction: false, scopeError: false }
    }
    // A 403 "outside authorized scopes" means the token lacks admin:write
    // — token-wide, not per-account, so don't spam Sentry; the caller
    // surfaces one warning.
    if (isOutsideScopesError(err)) {
      console.warn(`[scanner:${instanceId}] Account action skipped — token lacks admin:write scope`)
      return { didAction: false, scopeError: true }
    }
    // A pre-existing duplicate email on the instance, not a bug on our end
    // or anything a retry fixes — skip it without Sentry noise.
    if (isDuplicateEmailError(err)) {
      console.warn(`[scanner:${instanceId}] Account action skipped for ${account.username} — instance reports a duplicate email on this account`)
      return { didAction: false, scopeError: false }
    }
    // The account is already gone by the time we act on it — actioned or
    // deleted directly on the instance in the window since our lookup.
    // Not a bug on our end or anything a retry fixes.
    if (isRecordNotFoundError(err)) {
      console.warn(`[scanner:${instanceId}] Account action skipped for ${account.username} — account no longer exists on the instance`)
      return { didAction: false, scopeError: false }
    }
    // The target's role outranks the token owner's (a role assigned since
    // our listing fetch). Not a bug on our end or anything a retry fixes.
    if (isNotPermittedError(err)) {
      console.warn(`[scanner:${instanceId}] Account action skipped for ${account.username} — the instance refused it (account's role outranks the token's)`)
      return { didAction: false, scopeError: false }
    }
    // Mastodon commits the action before its follow-up jobs, so a 5xx can
    // still mean it landed — check, or the next scan credits it to a moderator.
    if (isServerError(err) && await actionLanded(instance_url, access_token, account.id, action, accountStatus)) {
      console.warn(`[scanner:${instanceId}] Mastodon returned an error actioning ${account.username}, but the ${type} was applied — recording it`)
      await recordApplied()
      return { didAction: true, scopeError: false }
    }
    console.error(`[scanner:${instanceId}] Failed to action account ${account.username}:`, err)
    Sentry.withScope(scope => {
      scope.setTag('instanceId', String(instanceId))
      scope.setTag('accountId', account.id)
      scope.setTag('action', type)
      Sentry.captureException(err)
    })
    return { didAction: false, scopeError: false }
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
