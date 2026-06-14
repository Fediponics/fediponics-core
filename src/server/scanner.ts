import * as Sentry from '@sentry/node'
import db, { getOrCreateScannerConfig, getLatestTokenForInstance, getInstanceById, getInstanceSetting, saveScanResult, recordScanRun, recordScannerAction, getLatestScannerActionsByAccount, getActionedAccountIds, claimWelcomePost, setWelcomePostStatusId, getWelcomePostsToCheck, getWelcomePostsForAccounts, updateWelcomePostCheck, deleteWelcomePostByAccount, deleteOldWelcomePosts, deleteStaleClaimedWelcomePosts, setNotificationWatermark, countActiveWelcomePosts, countOrphanTokensForInstance, upsertAccountScanResult, pruneAccountScanResults } from './db/index.js'
import { getAppSetting } from './db/app-settings.js'
import { mastodonFetch, mastodonRequest, parseLinkNext, RateLimitError, MastodonHttpError, getRateLimitForToken, postWelcomeStatus, fetchStatusReplies, fetchInteractionNotifications } from './scanner-mastodon.js'
import type { InteractionNotification } from './scanner-mastodon.js'
import { scoreAccount } from './scanner-scoring.js'
import { ipBucket } from './scanner-scoring-ip.js'
import { buildScoringOptions, getActiveIpReputationConfig } from './scanner-scoring-options.js'
import type { ScannerConfig } from './db/scanner-config.js'
import type { WelcomePost } from './db/welcome-posts.js'
import type { ScannerAction } from '../shared/scanner-action-types.js'
import { DEFAULT_ACTION_MESSAGES, interpolateActionMessage } from '../shared/scanner-defaults.js'
import type { InstanceScannerState, DryRunEntry, ScanRunResult, DomainDnsResult } from './scanner-types.js'
import { broadcastConfig } from './scanner-sse.js'

export { parseLinkNext }
export type { DryRunEntry, ScanRunResult }

// ─── Per-instance scanner state ───────────────────────────────────────────────

const instanceStates = new Map<number, InstanceScannerState>()

function getState(instanceId: number): InstanceScannerState {
  if (!instanceStates.has(instanceId)) {
    instanceStates.set(instanceId, {
      timer: null,
      lastRunAt: null,
      lastRunAccountsChecked: 0,
      lastRunError: null,
      isScanning: false,
      isDryRunning: false,
      rateLimitedUntil: null,
    })
  }
  return instanceStates.get(instanceId)!
}

export function getScannerState(instanceId: number) {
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

export function clearScannerError(instanceId: number): void {
  const state = instanceStates.get(instanceId)
  if (state) state.lastRunError = null
}

export function buildScannerStatePayload(instanceId: number) {
  const config = getOrCreateScannerConfig(instanceId)
  const state = getState(instanceId)
  const orphan_token_count = config.ephemeral_token_mode ? countOrphanTokensForInstance(instanceId) : 0
  const instance = getInstanceById(instanceId)
  const instanceUrl = instance?.instance_url
  const ip_reputation_vendor = (instanceUrl ? getInstanceSetting(instanceUrl, 'ip_reputation_vendor') : null) === 'abuseipdb' ? 'abuseipdb' : 'ipqs'
  const ipqs_enabled = instanceUrl ? getInstanceSetting(instanceUrl, 'ipqs_enabled') !== '0' : true
  const abuseipdb_enabled = instanceUrl ? getInstanceSetting(instanceUrl, 'abuseipdb_enabled') !== '0' : true
  return {
    ...config,
    is_scanning: state.isScanning,
    is_dry_running: state.isDryRunning,
    last_run_at: state.lastRunAt?.toISOString() ?? (config.last_run_at != null ? new Date(config.last_run_at * 1000).toISOString() : null),
    last_run_accounts_checked: state.lastRunAccountsChecked,
    last_run_error: state.lastRunError,
    rate_limited_until: state.rateLimitedUntil?.toISOString() ?? null,
    orphan_token_count,
    ip_reputation_vendor,
    ipqs_enabled,
    abuseipdb_enabled,
  }
}

function broadcastState(instanceId: number): void {
  broadcastConfig(instanceId, buildScannerStatePayload(instanceId))
}

export function isScannerGloballyDisabled(): boolean {
  return getAppSetting('bot_scanner_disabled') === 'true'
}

// ─── Welcome post interaction checker ────────────────────────────────────────

// Returns the ID of the newest notification seen (to advance the per-instance
// watermark), or null if no notifications were fetched (preserves existing watermark).
async function checkWelcomePostInteractions(
  instanceId: number,
  instanceUrl: string,
  accessToken: string,
  config: ScannerConfig
): Promise<string | null> {
  const posts = getWelcomePostsToCheck(instanceId)
  if (posts.length === 0) return null

  const checkFavBoost = config.welcome_post_too_fast_fav_enabled || config.welcome_post_too_fast_boost_enabled

  // One notifications fetch per instance per scan, forward-paginated from the
  // stored watermark so we monotonically advance and never lose signals on a
  // busy instance (the page cap inside fetchInteractionNotifications just
  // defers the rest to the next scan).
  let notifications: InteractionNotification[] = []
  let newWatermark: string | null = null
  if (checkFavBoost) {
    try {
      const result = await fetchInteractionNotifications(instanceUrl, accessToken, config.notification_watermark)
      notifications = result.notifications
      newWatermark = result.latestId
    } catch (err) {
      if (err instanceof RateLimitError) throw err
      console.error(`[scanner:${instanceId}] fetchInteractionNotifications failed:`, err)
    }
  }

  // Group notifications by status_id for O(1) lookup per post
  const notifsByStatusId = new Map<string, typeof notifications>()
  for (const n of notifications) {
    if (!n.status?.id) continue
    const bucket = notifsByStatusId.get(n.status.id) ?? []
    bucket.push(n)
    notifsByStatusId.set(n.status.id, bucket)
  }

  for (const post of posts) {
    // getWelcomePostsToCheck's SQL guarantees status_id and posted_at are non-null.
    const statusId = post.status_id!
    const postedAt = post.posted_at!
    const updates: Parameters<typeof updateWelcomePostCheck>[1] = {}
    const minSeconds = config.welcome_post_min_interaction_seconds

    if (config.welcome_post_too_fast_reply_enabled && !post.too_fast_reply) {
      try {
        const replies = await fetchStatusReplies(instanceUrl, accessToken, statusId)
        const tooFast = replies.some(
          (r) => r.account.id === post.account_id &&
            new Date(r.created_at).getTime() / 1000 - postedAt < minSeconds
        )
        if (tooFast) updates.too_fast_reply = true
      } catch (err) {
        if (err instanceof RateLimitError) throw err
        console.error(`[scanner:${instanceId}] fetchStatusReplies failed for ${post.account_username}:`, err)
      }
    }

    if (checkFavBoost) {
      for (const notif of notifsByStatusId.get(statusId) ?? []) {
        if (notif.account.id !== post.account_id) continue
        const elapsed = new Date(notif.created_at).getTime() / 1000 - postedAt
        if (elapsed < minSeconds) {
          if (notif.type === 'favourite' && config.welcome_post_too_fast_fav_enabled && !post.too_fast_fav)
            updates.too_fast_fav = true
          if (notif.type === 'reblog' && config.welcome_post_too_fast_boost_enabled && !post.too_fast_boost)
            updates.too_fast_boost = true
        }
      }
    }

    updateWelcomePostCheck(post.id, updates)
  }

  return newWatermark
}

// Phase A: post welcomes for new accounts that don't yet have a welcome_posts row.
// Skips accounts that were just actioned (we shouldn't greet someone we're
// silencing/freezing/suspending) and any account missing approval/confirmation
// or a username (the "@{{username}}" mention can't be built).
async function postWelcomesForNewAccounts(
  instanceId: number,
  instanceUrl: string,
  accessToken: string,
  config: ScannerConfig,
  toScan: Array<{ id: string; username: string; approved: boolean; confirmed: boolean }>,
  actionedIds: Set<string>,
  warnings: string[],
): Promise<void> {
  const template = config.welcome_post_template ?? 'Welcome to the server, @{{username}}!'
  const visibility = config.welcome_post_visibility
  for (const a of toScan) {
    if (actionedIds.has(a.id)) continue
    if (!a.approved || !a.confirmed) continue
    if (!a.username) continue
    const rowId = claimWelcomePost(instanceId, a.id, a.username)
    if (rowId === null) continue
    try {
      const text = template.replace(/\{\{username\}\}/g, a.username)
      const statusId = await postWelcomeStatus(instanceUrl, accessToken, text, visibility)
      setWelcomePostStatusId(rowId, statusId)
    } catch (err) {
      if (err instanceof RateLimitError) throw err
      // Only retract the claim for definite 4xx refusals — those couldn't have
      // created a status. For timeouts, 5xx, or network errors the POST may
      // have actually landed (response just got lost), so we leave the row
      // with status_id NULL and let the short stale-claim sweep handle
      // eventual cleanup. Avoids double-greeting.
      const status = err instanceof MastodonHttpError ? err.status : null
      const isDefiniteRefusal = status !== null && status >= 400 && status < 500
      if (isDefiniteRefusal) deleteWelcomePostByAccount(instanceId, a.id)
      console.error(`[scanner:${instanceId}] Failed to post welcome for ${a.username}:`, err)
      // 403 on a status POST means the token lacks write:statuses. Every
      // remaining welcome will fail the same way — surface a single warning
      // and stop trying. The BYO-token API flow will pass this back to the
      // caller; UI-triggered runs see it in lastRunError-adjacent fields.
      if (status === 403) {
        warnings.push('Welcome posting skipped: token lacks write:statuses scope. Grant write access from Settings → Mastodon permissions to re-enable welcome posts.')
        return
      }
    }
  }
}

// Phase C: housekeeping on the welcome_posts table. Runs regardless of
// welcome_post_enabled so rows from previously-enabled periods don't linger
// (and crashed claims don't dangle indefinitely) after the feature is off.
function sweepWelcomePosts(instanceId: number, config: ScannerConfig): void {
  const now = Math.floor(Date.now() / 1000)
  // Stale-claim sweep: rows >10 min old with no status_id are orphaned (crash
  // or ambiguous post failure long past the 10s request timeout).
  deleteStaleClaimedWelcomePosts(instanceId, now - 600)
  // Long-window sweep: drop rows older than the scanner's age window + 2-day
  // grace so the table doesn't grow unboundedly.
  deleteOldWelcomePosts(instanceId, now - (config.max_account_age_days + 2) * 86400)
}

// ─── Scoring + action helpers ─────────────────────────────────────────────────

type AdminAccount = Parameters<typeof scoreAccount>[0] & { suspended: boolean; domain: string | null }
type Action = Extract<ScannerAction, 'silenced' | 'frozen' | 'suspended'> | 'none'
type AccountStatus = {
  suspended: boolean; silenced: boolean; disabled: boolean; approved: boolean; confirmed: boolean
}

const ACTION_TYPE: Record<Exclude<Action, 'none'>, string> = {
  suspended: 'suspend',
  frozen: 'disable',
  silenced: 'silence',
}

function buildActionMessage(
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

function decideAction(
  score: number,
  config: ScannerConfig,
  account: { suspended: boolean; silenced: boolean; disabled: boolean }
): Action {
  if (config.suspend_enabled && !account.suspended && score >= config.suspend_threshold) return 'suspended'
  if (config.freeze_enabled && !account.disabled && score >= config.freeze_threshold) return 'frozen'
  if (config.silence_enabled && !account.silenced && !account.disabled && score >= config.silence_threshold) return 'silenced'
  return 'none'
}

function applyWelcomePostSignals(
  baseScore: number,
  reasons: string[],
  wp: WelcomePost | undefined,
  config: ScannerConfig
): number {
  if (!wp) return baseScore
  let score = baseScore
  const s = config.welcome_post_min_interaction_seconds
  if (config.welcome_post_too_fast_reply_enabled && wp.too_fast_reply) {
    score += config.welcome_post_too_fast_reply_score
    reasons.push(`Replied to welcome post within ${s}s threshold`)
  }
  if (config.welcome_post_too_fast_fav_enabled && wp.too_fast_fav) {
    score += config.welcome_post_too_fast_fav_score
    reasons.push(`Favourited welcome post within ${s}s threshold`)
  }
  if (config.welcome_post_too_fast_boost_enabled && wp.too_fast_boost) {
    score += config.welcome_post_too_fast_boost_score
    reasons.push(`Boosted welcome post within ${s}s threshold`)
  }
  return score
}

function buildPreviewEntry(
  account: AdminAccount,
  score: number,
  raw_score: number,
  reasons: string[],
  action: Action,
  accountStatus: AccountStatus,
  ipCountryCode: string | null = null,
  dns: DomainDnsResult | null = null,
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
  }
}

async function applyAccountAction(
  instanceId: number,
  instance_url: string,
  access_token: string,
  account: AdminAccount,
  action: Exclude<Action, 'none'>,
  score: number,
  raw_score: number,
  reasons: string[],
  accountStatus: AccountStatus,
  config: ScannerConfig,
  ipCountry: string | null,
  dns: DomainDnsResult | null
): Promise<boolean> {
  const type = ACTION_TYPE[action]
  const text = buildActionMessage(action, config, account)
  try {
    await mastodonRequest(instance_url, access_token, `/api/v1/admin/accounts/${account.id}/action`, 'POST', { type, text })
    recordScannerAction({
      instanceId,
      accountId: account.id,
      action,
      source: 'scanner',
      username: account.username,
      score,
      reasons,
      rawScore: raw_score,
      ipCountry,
      beforeState: accountStatus,
      thresholds: { silence: config.silence_threshold, freeze: config.freeze_threshold, suspend: config.suspend_threshold },
      dns,
    })
    return true
  } catch (err) {
    if (err instanceof RateLimitError) throw err
    if (err instanceof Error && err.name === 'TimeoutError') {
      console.warn(`[scanner:${instanceId}] Mastodon action POST timed out for ${account.username}`)
      return false
    }
    console.error(`[scanner:${instanceId}] Failed to action account ${account.username}:`, err)
    Sentry.withScope(scope => {
      scope.setTag('instanceId', String(instanceId))
      scope.setTag('username', account.username)
      Sentry.captureException(err)
    })
    return false
  }
}

// Resolves the full set of inviter IDs that are currently negatively actioned:
// first from our own DB records (fast, no API), then by checking live Mastodon
// state for any inviter not already confirmed-actioned by the DB. Using
// "not in dbActioned" (rather than "not in any DB record") means we also catch
// inviters whose last DB record is 'none' but who were subsequently re-silenced
// directly on Mastodon.
async function resolveActionedInviterIds(
  instanceId: number,
  inviterIds: string[],
  instance_url: string,
  access_token: string,
): Promise<Set<string>> {
  if (inviterIds.length === 0) return new Set()
  const dbActioned = getActionedAccountIds(instanceId, inviterIds)
  const toCheck = inviterIds.filter(id => !dbActioned.has(id))
  const apiActioned = new Set<string>()
  await Promise.all(toCheck.map(async id => {
    try {
      const { data } = await mastodonFetch(instance_url, access_token, `/api/v1/admin/accounts/${id}`)
      const acct = data as { silenced?: boolean; suspended?: boolean; disabled?: boolean } | null
      if (acct?.silenced || acct?.suspended || acct?.disabled) apiActioned.add(id)
    } catch (err) {
      if (err instanceof RateLimitError) throw err
    }
  }))
  return new Set([...dbActioned, ...apiActioned])
}

// ─── Scanner runner ───────────────────────────────────────────────────────────

export interface RunScanOptions {
  // When supplied, bypasses the stored-token lookup and uses this token for all
  // Mastodon calls in this run. Caller is responsible for having verified the
  // token (admin scope, valid against the instance) before passing it through.
  tokenOverride?: { access_token: string; scope: string }
  // When supplied, uses this config instead of loading from the DB. Allows the
  // preview endpoint to score against unsaved form state without a DB write.
  configOverride?: ScannerConfig
}

export async function runScan(instanceId: number, dryRun = false, options: RunScanOptions = {}): Promise<ScanRunResult> {
  const state = getState(instanceId)
  const empty: ScanRunResult = { checked: 0, actioned: 0, dry_run: dryRun, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 }

  if (isScannerGloballyDisabled()) return empty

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

  try {
    if (state.rateLimitedUntil && Date.now() < state.rateLimitedUntil.getTime()) {
      return empty
    }

    const instance = getInstanceById(instanceId)
    if (!instance) {
      state.lastRunError = 'Instance not found'
      return { ...empty, error: state.lastRunError }
    }

    let access_token: string
    if (options.tokenOverride) {
      access_token = options.tokenOverride.access_token
    } else {
      const token = getLatestTokenForInstance(instanceId)
      if (!token) {
        state.lastRunError = 'No authenticated token for this instance'
        return { ...empty, error: state.lastRunError }
      }
      access_token = token.access_token
    }

    const { instance_url } = instance

    state.lastRunError = null

    const config = options.configOverride ?? getOrCreateScannerConfig(instanceId)
    const { apiKey: ipqsApiKey, vendor: ipVendor } = getActiveIpReputationConfig(instance_url)

    const [instanceInfo, { data: accountsData }] = await Promise.all([
      mastodonFetch(instance_url, access_token, '/api/v1/instance').then((r) => r.data as { languages?: string[] }),
      mastodonFetch(instance_url, access_token, '/api/v1/admin/accounts?local=true&order=new&limit=80'),
    ])
    const instanceLanguage: string | null = instanceInfo.languages?.[0] ?? null

    const accounts = accountsData as AdminAccount[]

    const maxAgeMs = config.max_account_age_days * 24 * 60 * 60 * 1000
    const cutoff = Date.now() - maxAgeMs
    const toScan = accounts.filter((a) => {
      if (a.suspended || a.domain) return false
      const createdAt = new Date(a.account.created_at).getTime()
      return createdAt >= cutoff
    })

    const prevActionsByAccountId = getLatestScannerActionsByAccount(instanceId, toScan.map(a => a.id))

    // Pre-fetch existing welcome rows for the toScan set so we can both budget
    // accurately (only accounts WITHOUT a row need a POST request) and reuse
    // the map in the scoring loop. SQL-only — no network requests yet.
    const welcomePostsMap = config.welcome_post_enabled
      ? getWelcomePostsForAccounts(instanceId, toScan.map((a) => a.id))
      : new Map<string, WelcomePost>()

    // Reserve 100 requests for the interactive session; each account needs up to
    // 2 requests (status fetch + possible action POST). When welcome posts are
    // enabled, also reserve: 1 reply check per active welcome row + up to 5
    // notification pages + 1 status POST per toScan account NOT already greeted.
    const INTERACTIVE_RESERVE = 100
    let welcomeBudget = 0
    if (config.welcome_post_enabled) {
      const activeWelcomes = config.welcome_post_too_fast_reply_enabled ? countActiveWelcomePosts(instanceId) : 0
      const needPosting = toScan.reduce((n, a) => n + (welcomePostsMap.has(a.id) ? 0 : 1), 0)
      welcomeBudget = activeWelcomes + 5 + needPosting
    }
    const inviteChainBudget = config.invite_chain_enabled ? toScan.length : 0
    const needed = toScan.length + INTERACTIVE_RESERVE + welcomeBudget + inviteChainBudget
    const rl = getRateLimitForToken(access_token)
    if (!dryRun && rl && rl.remaining < needed) {
      state.rateLimitedUntil = new Date(rl.reset)
      state.lastRunError = `Rate limit budget too low to scan ${toScan.length} accounts (${rl.remaining} of ${rl.limit} remaining, ${needed} needed). Scanner deferred until window reset.`
      console.warn(`[scanner:${instanceId}] Deferring — only ${rl.remaining} requests remain, need ${needed}`)
      return { ...empty, error: state.lastRunError }
    }

    const seenIps = new Map<string, number>()
    const seenDisplayNames = new Map<string, number>()
    for (const a of toScan) {
      const ips = a.ips?.length ? a.ips.map((e) => e.ip) : (a.ip ? [a.ip] : [])
      const buckets = new Set(ips.map(ipBucket))
      for (const bucket of buckets) seenIps.set(bucket, (seenIps.get(bucket) ?? 0) + 1)
      const dn = a.account.display_name.trim().toLowerCase()
      if (dn) seenDisplayNames.set(dn, (seenDisplayNames.get(dn) ?? 0) + 1)
    }

    const scoringOptions = buildScoringOptions(config, ipqsApiKey, ipVendor)

    if (scoringOptions.inviteChain?.enabled) {
      const inviterIds = [...new Set(
        toScan.map(a => a.invited_by_account?.id).filter((id): id is string => id != null)
      )]
      scoringOptions.inviteChain.actionedInviterIds = await resolveActionedInviterIds(instanceId, inviterIds, instance_url, access_token)
    }

    // Phase B: update interaction flags on existing welcome posts before scoring
    if (!dryRun && config.welcome_post_enabled) {
      const newWatermark = await checkWelcomePostInteractions(instanceId, instance_url, access_token, config)
      if (newWatermark !== null) setNotificationWatermark(instanceId, newWatermark)
    }
    // Phase B may have flipped flags on rows in welcomePostsMap. Refresh so the
    // scoring loop below sees the latest too_fast_* values, not the snapshot
    // we took for budget calculation.
    if (config.welcome_post_enabled) {
      const refreshed = getWelcomePostsForAccounts(instanceId, toScan.map((a) => a.id))
      welcomePostsMap.clear()
      for (const [k, v] of refreshed) welcomePostsMap.set(k, v)
    }

    // Unique id per non-dry run so per-account upserts tag rows with this
    // run, then `pruneAccountScanResults` drops every row at a different id —
    // implementing "store only the latest full scan." 0 for dry runs because
    // we never persist preview rows.
    const scanRunId = dryRun ? 0 : Date.now()

    const scanResults = await Promise.all(toScan.map(async (account) => {
      const { score: baseScore, raw_score, reasons, info, ipqs_api_calls, ipqs_cache_hits, service_errors, ip_country_code, dns } =
        await scoreAccount(account, instanceLanguage, instance_url, access_token, config.timezone, seenIps, seenDisplayNames, scoringOptions)

      const score = applyWelcomePostSignals(baseScore, reasons, welcomePostsMap.get(account.id), config)
      let action = decideAction(score, config, account)

      if (action !== 'none') {
        const prevAction = prevActionsByAccountId.get(account.id)
        if (prevAction) {
          const wasReversed =
            (prevAction === 'suspended' && !account.suspended) ||
            (prevAction === 'frozen' && !account.disabled) ||
            (prevAction === 'silenced' && !account.silenced)
          if (wasReversed) {
            reasons.push('Action skipped — account was manually reinstated by an admin')
            action = 'none'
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
      if (!dryRun && action !== 'none') {
        didAction = await applyAccountAction(
          instanceId, instance_url, access_token, account, action,
          score, raw_score, reasons, accountStatus, config, ip_country_code, dns
        )
      } else if (action !== 'none') {
        didAction = true
      }

      if (!dryRun) {
        upsertAccountScanResult({
          instanceId,
          accountId: account.id,
          scanRunId,
          username: account.username,
          score,
          rawScore: raw_score,
          reasons,
          predictedAction: action,
          didAction,
          accountStatus,
          ipCountryCode: ip_country_code,
          dns,
        })
      }

      return {
        ipqs_api_calls,
        ipqs_cache_hits,
        service_errors,
        didAction,
        action,
        previewEntry: buildPreviewEntry(account, score, raw_score, [...reasons, ...info], action, accountStatus, ip_country_code, dns),
      }
    }))

    let actioned = 0, silenced = 0, frozen = 0, suspended = 0
    let ipqsApiCalls = 0
    let ipqsCacheHits = 0
    const allServiceErrors = new Set<string>()
    const preview: DryRunEntry[] = []
    for (const r of scanResults) {
      ipqsApiCalls += r.ipqs_api_calls
      ipqsCacheHits += r.ipqs_cache_hits
      r.service_errors?.forEach((e) => allServiceErrors.add(e))
      if (r.didAction) {
        actioned++
        if (r.action === 'silenced') silenced++
        else if (r.action === 'frozen') frozen++
        else if (r.action === 'suspended') suspended++
      }
      preview.push(r.previewEntry)
    }
    const serviceErrors = allServiceErrors.size > 0 ? [...allServiceErrors] : undefined

    if (!dryRun) {
      // Delete welcome posts for actioned accounts before Phase A so we never
      // greet someone who was just silenced/frozen/suspended.
      const actionedIds = new Set<string>()
      for (const r of scanResults) {
        if (r.didAction) {
          actionedIds.add(r.previewEntry.account_id)
          deleteWelcomePostByAccount(instanceId, r.previewEntry.account_id)
        }
      }

      if (config.welcome_post_enabled) {
        await postWelcomesForNewAccounts(instanceId, instance_url, access_token, config, toScan, actionedIds, warnings)
      }
      sweepWelcomePosts(instanceId, config)
    }

    if (!dryRun) {
      db.prepare('UPDATE bot_scanner_config SET last_run_at = unixepoch() WHERE instance_id = ?').run(instanceId)
      saveScanResult(instanceId, {
        checked: toScan.length, actioned, ipqs_api_calls: ipqsApiCalls,
        ipqs_cache_hits: ipqsCacheHits, service_errors: serviceErrors,
      })
      recordScanRun(instanceId,
        { checked: toScan.length, actioned, silenced, frozen, suspended, ipqs_api_calls: ipqsApiCalls, ipqs_cache_hits: ipqsCacheHits },
        config.timezone)
      // Drop rows from any prior run for this instance — only the latest full
      // scan is kept. Runs that errored mid-scan never reach here, so partial
      // upserts from a failed run live alongside the previous snapshot until
      // the next successful scan replaces them.
      pruneAccountScanResults(instanceId, scanRunId)
      state.lastRunAt = new Date()
      state.lastRunAccountsChecked = toScan.length
    }

    console.log(
      `[scanner:${instanceId}] ${dryRun ? 'DRY RUN' : 'Checked'} ${toScan.length} accounts, ${dryRun ? 'would action' : 'actioned'} ${actioned}`
    )
    return {
      checked: toScan.length, actioned, dry_run: dryRun, preview,
      ipqs_api_calls: ipqsApiCalls, ipqs_cache_hits: ipqsCacheHits, service_errors: serviceErrors,
      warnings: warnings.length > 0 ? warnings : undefined,
    }
  } catch (err) {
    let errorMsg: string
    if (err instanceof RateLimitError) {
      state.rateLimitedUntil = err.resetAt
      errorMsg = `Mastodon returned 429 (rate limited). Scanner paused — resumes after window reset.`
      console.warn(`[scanner:${instanceId}] Rate limited until ${err.resetAt.toISOString()}`)
    } else if (err instanceof Error && err.name === 'TimeoutError') {
      errorMsg = `${err.message}. Will retry on next run.`
      console.warn(`[scanner:${instanceId}] ${err.message}`)
    } else {
      errorMsg = err instanceof Error ? err.message : 'Unknown error'
      console.error(`[scanner:${instanceId}] Scan error:`, err)
      Sentry.withScope(scope => {
        scope.setTag('instanceId', String(instanceId))
        Sentry.captureException(err)
      })
    }
    state.lastRunError = errorMsg
    return { ...empty, error: errorMsg }
  } finally {
    if (dryRun) state.isDryRunning = false
    else state.isScanning = false
    broadcastState(instanceId)
  }
}

export async function runScanByHandles(instanceId: number, handles: string[], options: RunScanOptions = {}): Promise<ScanRunResult> {
  const empty: ScanRunResult = { checked: 0, actioned: 0, dry_run: true, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 }

  if (isScannerGloballyDisabled()) {
    return { ...empty, service_errors: ['Bot scanning is currently disabled by the app administrator.'] }
  }

  const instance = getInstanceById(instanceId)
  if (!instance) return { ...empty, service_errors: ['Instance not found'] }

  let access_token: string
  if (options.tokenOverride) {
    access_token = options.tokenOverride.access_token
  } else {
    const token = getLatestTokenForInstance(instanceId)
    if (!token) return { ...empty, service_errors: ['No authenticated token for this instance'] }
    access_token = token.access_token
  }

  const { instance_url } = instance

  const cleaned = Array.from(new Set(
    handles
      .map((h) => h.trim().replace(/^@/, '').split('@')[0])
      .filter((h) => h.length > 0 && /^[A-Za-z0-9_]+$/.test(h))
  )).slice(0, 20)

  if (cleaned.length === 0) return { ...empty, service_errors: ['No valid handles supplied'] }

  const config = options.configOverride ?? getOrCreateScannerConfig(instanceId)
  const { apiKey: ipqsApiKey, vendor: ipVendor } = getActiveIpReputationConfig(instance_url)

  try {
    let instanceLanguage: string | null = null
    try {
      const info = await mastodonFetch(instance_url, access_token, '/api/v1/instance').then((r) => r.data as { languages?: string[] })
      instanceLanguage = info.languages?.[0] ?? null
    } catch { /* fall through with null language */ }

    const lookups = await Promise.all(cleaned.map(async (username) => {
      try {
        const { data } = await mastodonFetch(
          instance_url,
          access_token,
          `/api/v1/admin/accounts?username=${encodeURIComponent(username)}&local=true&limit=1`
        )
        const arr = Array.isArray(data) ? data as AdminAccount[] : []
        const match = arr.find((a) => a.username.toLowerCase() === username.toLowerCase())
        if (!match) return { username, error: 'Not found' as const, account: null }
        return { username, error: null, account: match }
      } catch (err) {
        return { username, error: err instanceof Error ? err.message : 'Lookup failed', account: null }
      }
    }))

    const found = lookups.filter((l): l is { username: string; error: null; account: NonNullable<typeof l.account> } => l.account !== null)
    const errors = lookups.filter((l) => l.account === null).map((l) => `@${l.username}: ${l.error}`)

    const seenIps = new Map<string, number>()
    const seenDisplayNames = new Map<string, number>()
    for (const f of found) {
      const ips = f.account.ips?.length ? f.account.ips.map((e) => e.ip) : (f.account.ip ? [f.account.ip] : [])
      const buckets = new Set(ips.map(ipBucket))
      for (const bucket of buckets) seenIps.set(bucket, (seenIps.get(bucket) ?? 0) + 1)
      const dn = f.account.account.display_name.trim().toLowerCase()
      if (dn) seenDisplayNames.set(dn, (seenDisplayNames.get(dn) ?? 0) + 1)
    }

    const scoringOptions = buildScoringOptions(config, ipqsApiKey, ipVendor)

    if (scoringOptions.inviteChain?.enabled) {
      const inviterIds = [...new Set(
        found.map(f => f.account.invited_by_account?.id).filter((id): id is string => id != null)
      )]
      scoringOptions.inviteChain.actionedInviterIds = await resolveActionedInviterIds(instanceId, inviterIds, instance_url, access_token)
    }

    const previewEntries = await Promise.all(found.map(async ({ account }) => {
      const { score, raw_score, reasons, info, ipqs_api_calls, ipqs_cache_hits, service_errors, ip_country_code, dns } =
        await scoreAccount(account, instanceLanguage, instance_url, access_token, config.timezone, seenIps, seenDisplayNames, scoringOptions)

      // Pass suspended:false so already-suspended accounts still get a 'suspended'
      // prediction in this preview-only path (it's an admin-tool query, not a scan).
      const action = decideAction(score, config, { suspended: false, silenced: account.silenced, disabled: account.disabled })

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
        previewEntry: buildPreviewEntry(account, score, raw_score, [...reasons, ...info], action, accountStatus, ip_country_code, dns),
      }
    }))

    let ipqsApiCalls = 0
    let ipqsCacheHits = 0
    let actioned = 0
    const allServiceErrors = new Set<string>(errors)
    const preview: DryRunEntry[] = []
    for (const r of previewEntries) {
      ipqsApiCalls += r.ipqs_api_calls
      ipqsCacheHits += r.ipqs_cache_hits
      r.service_errors?.forEach((e) => allServiceErrors.add(e))
      if (r.previewEntry.predicted_action !== 'none') actioned++
      preview.push(r.previewEntry)
    }

    return {
      checked: found.length,
      actioned,
      dry_run: true,
      preview,
      ipqs_api_calls: ipqsApiCalls,
      ipqs_cache_hits: ipqsCacheHits,
      service_errors: allServiceErrors.size > 0 ? [...allServiceErrors] : undefined,
    }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Unknown error'
    console.error(`[scanner:${instanceId}] Handle scan error:`, err)
    Sentry.withScope(scope => {
      scope.setTag('instanceId', String(instanceId))
      Sentry.captureException(err)
    })
    return { ...empty, error: errorMsg }
  }
}

export function startScanner(instanceId: number): void {
  stopScanner(instanceId)
  const config = getOrCreateScannerConfig(instanceId)
  if (!config.enabled) return

  if (!config.interval_enabled) {
    console.log(`[scanner:${instanceId}] Starting — webhook-only mode`)
    return
  }

  const ms = config.interval_minutes * 60 * 1000
  console.log(`[scanner:${instanceId}] Starting — every ${config.interval_minutes} min`)

  const state = getState(instanceId)
  void runScan(instanceId)
  state.timer = setInterval(() => void runScan(instanceId), ms)
}

export function stopScanner(instanceId: number): void {
  const state = getState(instanceId)
  if (state.timer !== null) {
    clearInterval(state.timer)
    state.timer = null
    console.log(`[scanner:${instanceId}] Stopped`)
  }
}
