// Sends onboarding posts to new accounts. Runs independently of the bot
// scanner's scan loop (scanner.ts), which only looks within
// max_account_age_days (7d default) and would miss long-delay posts. Runs
// its own global tick instead, sized to the longest enabled delay.
//
// New signups come from a signup queue (onboarding_signup_queue),
// populated by the account.created webhook (real-time, see create-app.ts)
// and a paginated reconciliation poll (primary path with no webhook,
// backstop otherwise). The tick only ever reads the queue, never the bulk
// account list (see sendForInstance).
import * as Sentry from '@sentry/node'
import {
  getInstancesWithEnabledOnboardingPosts, getEnabledOnboardingPosts, getOnboardingPostMedia,
  claimOnboardingSend, setOnboardingSendStatusId, deleteOnboardingSend,
  deleteStaleClaimedOnboardingSends, deleteOldOnboardingSends, countOnboardingSendsSince, deleteOnboardingSendsForAccount,
  getOnboardingToken, getInstanceById, getInstanceSetting,
  getOnboardingConfig, setOnboardingLastReconciledAt, setOnboardingLastSendWarning, setOnboardingBudgetWarning,
  getSignupQueueForInstance, enqueueOnboardingSignup, getClaimedSendKeysForInstance, deleteOldSignupQueueEntries,
  deleteCompletedSignupQueueEntries, deleteSignupQueueEntry, setSignupConfirmedAt, setSignupConfirmedAtByAccount,
  deleteStaleUnconfirmedSignups, setSignupSkipReason, isEphemeralInstance,
  type Instance, type Token, type SignupQueueEntry, type OnboardingPost,
} from './db/index.js'
import {
  mastodonFetch, postStatus, uploadMedia, resolveStatusIdFromUrl, resolveAdminAccountByUsername,
  RateLimitError, MastodonHttpError, getRateLimitForToken,
} from './scanner-mastodon.js'
import type { AdminAccount } from './scanner-types.js'
import { evaluateConditions, type ConditionStats } from '../shared/onboarding-conditions.js'
import { passesLanguageGate } from '../shared/onboarding-language.js'
import { isWithinQuietHours } from '../shared/onboarding-quiet-hours.js'
import { DEFAULT_MAX_POSTS_PER_HOUR } from '../shared/onboarding-limits.js'
import { hasProfileImage, cleanHtml } from './scanner-scoring-account.js'
import { isScannerGloballyDisabled } from './scanner-state.js'
import { nowUnix } from './db/time.js'
import { tokenHasScope } from '../shared/scope.js'
import { getScannerEntitlements } from './entitlements-hooks.js'

const TICK_INTERVAL_MS = 5 * 60 * 1000
// "Recently sent" retention: rows older than this are deleted, not just
// hidden. 6 months, matching MAX_DELAY_MINUTES so history can't expire for
// a send still within the longest possible delay.
const OLD_SEND_RETENTION_SECONDS = 182 * 24 * 60 * 60
// Claimed-but-never-posted rows older than this are orphaned (crash or an
// ambiguous POST past the request timeout); safe to clear for retry.
const STALE_CLAIM_SECONDS = 600
// API budget onboarding leaves untouched, so it can't starve the bot
// scanner (often sharing the same token) or interactive use. Applied both
// as a start-floor (skip the tick below this) and a per-tick fetch cap.
const ONBOARDING_BUDGET_RESERVE = 150
// Cold-cache fallback: the first tick after a restart has no rate-limit
// reading yet, so process at most this many accounts blindly until the
// cache populates from the first response.
const ONBOARDING_MAX_FETCHES_PER_TICK = 100
// Signups never confirmed this long after discovery are dropped from the
// queue — otherwise they'd be re-fetched every tick forever and crowd out
// genuinely-due accounts. 7 days covers normal confirmation delays.
const STALE_UNCONFIRMED_SECONDS = 7 * 24 * 60 * 60
// Extra lookback beyond the longest enabled delay, so an account doesn't
// fall out of the reconciliation window between ticks.
const LOOKBACK_BUFFER_SECONDS = 24 * 60 * 60
// Comfortably above MAX_DELAY_MINUTES (6 months); a queue entry can't be
// GC'd before its farthest-out post could still fire. Duplicated as a
// literal to avoid a route→scanner dependency.
const GLOBAL_QUEUE_TTL_SECONDS = 200 * 24 * 60 * 60
// When a webhook is configured, reconciliation only needs to run as an
// infrequent backstop for missed deliveries, not on every 5-minute tick.
const RECONCILE_INTERVAL_WITH_WEBHOOK_SECONDS = 60 * 60
// Safety valve on how many pages one reconciliation pass will walk — the
// early-stop-on-cutoff below keeps this cheap in practice; this just
// bounds the worst case (e.g. a huge first-deploy backlog).
const RECONCILE_MAX_PAGES = 25

// Shares the bot scanner's avatar/header/bio helpers rather than
// reimplementing them, so the two can't drift on what counts as empty.
function accountConditionStats(account: AdminAccount): ConditionStats {
  const hasBio = cleanHtml(account.account.note).length > 0
  return {
    followers_count: account.account.followers_count ?? 0,
    following_count: account.account.following_count ?? 0,
    statuses_count: account.account.statuses_count ?? 0,
    profile_fields_count: account.account.fields?.length ?? 0,
    has_avatar: hasProfileImage(account.account.avatar) ? 1 : 0,
    has_bio: hasBio ? 1 : 0,
    has_header: hasProfileImage(account.account.header) ? 1 : 0,
    has_display_name: (account.account.display_name ?? '').trim().length > 0 ? 1 : 0,
    is_bot: account.account.bot ? 1 : 0,
    has_invite_request: (account.invite_request ?? '').trim().length > 0 ? 1 : 0,
  }
}

// Called from the account.created webhook handler when onboarding is
// enabled. Opportunistic: admin webhooks usually already carry
// `id`/`created_at`; falls back to an admin-search lookup only if `id` is
// missing, and to webhook-receipt time if `created_at` is missing
// (acceptable drift for day-granularity delays).
export async function enqueueOnboardingSignupFromWebhook(
  instanceId: string,
  obj: { id?: string; username?: string; created_at?: string } | undefined,
): Promise<void> {
  const username = obj?.username
  if (!username) {
    console.log(`[onboarding-webhook:${instanceId}] no username in payload, skipping`)
    return
  }

  let accountId = obj?.id
  let createdAtIso = obj?.created_at
  if (!accountId) {
    const token = await getOnboardingToken(instanceId)
    const instance = getInstanceById(instanceId)
    if (!token || !instance) return
    try {
      const match = await resolveAdminAccountByUsername(instance.instance_url, token.access_token, username)
      if (!match) {
        console.warn(`[onboarding-webhook:${instanceId}] @${username} not found via admin search`)
        return
      }
      accountId = match.id
      createdAtIso ??= match.account.created_at
    } catch (err) {
      if (err instanceof RateLimitError) {
        console.warn(`[onboarding-webhook:${instanceId}] rate limited resolving @${username}`)
        return
      }
      console.error(`[onboarding-webhook:${instanceId}] failed to resolve @${username}:`, err)
      return
    }
  }

  const parsedMs = createdAtIso ? new Date(createdAtIso).getTime() : NaN
  const accountCreatedAt = Number.isFinite(parsedMs) ? Math.floor(parsedMs / 1000) : nowUnix()
  enqueueOnboardingSignup(instanceId, { accountId, accountUsername: username, accountCreatedAt, discoveredVia: 'webhook' })
}

// Paginated bulk discovery: the primary path with no webhook configured
// (every tick), an infrequent backstop otherwise (see
// RECONCILE_INTERVAL_WITH_WEBHOOK_SECONDS). Only ever enqueues, never
// sends directly — approval/confirmation/suspension filtering stays a
// send-time check (see sendForInstance), so an account approved later
// is still picked up automatically.
async function reconcileSignups(instanceId: string, instance: Instance, token: Token, maxDelayMinutes: number, report: Report): Promise<void> {
  const cutoffMs = Date.now() - (maxDelayMinutes * 60 + LOOKBACK_BUFFER_SECONDS) * 1000
  let next: string | null = `${instance.instance_url}/api/v1/admin/accounts?local=true&order=new&limit=80`
  let pages = 0
  try {
    while (next && pages < RECONCILE_MAX_PAGES) {
      const { data, next: nextPage } = await mastodonFetch(instance.instance_url, token.access_token, next)
      const accounts = data as AdminAccount[]
      let pastCutoff = false
      let malformedCount = 0
      for (const a of accounts) {
        // account_id/account_username/account_created_at are all NOT NULL;
        // a malformed admin-API response (unchecked cast above) used to be
        // silently dropped by `INSERT OR IGNORE`, but the ON CONFLICT DO
        // NOTHING it was converted to only suppresses the (instance_id,
        // account_id) conflict, not a NOT NULL violation — so guard
        // explicitly instead of letting a bad row throw and abort the rest
        // of the page. created_at is validated here too (rather than
        // falling back to a fabricated "now" and enqueueing anyway): once
        // written, ON CONFLICT DO NOTHING means a bad value would persist
        // forever, since a later, correct reconciliation can never update
        // an existing row — skipping and retrying next tick (reconciliation
        // re-fetches every tick) is safer than persisting a guess.
        const createdAtMs = a.account?.created_at ? new Date(a.account.created_at).getTime() : NaN
        if (!a.id || !a.username || !Number.isFinite(createdAtMs)) {
          malformedCount++
          continue
        }
        // order=new is descending, so past the lookback window every
        // remaining account (this page and later ones) is older too.
        if (createdAtMs < cutoffMs) { pastCutoff = true; break }
        enqueueOnboardingSignup(instanceId, {
          accountId: a.id, accountUsername: a.username,
          accountCreatedAt: Math.floor(createdAtMs / 1000), discoveredVia: 'reconciliation',
        })
        // The bulk fetch already tells us `confirmed`, so stamp it now
        // rather than waiting for a per-account fetch to observe it later
        // (idempotent, no extra API cost).
        if (a.confirmed) {
          setSignupConfirmedAtByAccount(instanceId, a.id, nowUnix())
        }
      }
      // One line per page rather than per account — a broken/adversarial
      // instance returning a full page of malformed records would otherwise
      // log once per record, every tick, for as long as it keeps happening.
      if (malformedCount > 0) {
        console.warn(`[onboarding:${instanceId}] skipped ${malformedCount} malformed admin account(s) in reconciliation response`)
      }
      if (pastCutoff) break
      next = nextPage
      pages++
    }
    await setOnboardingLastReconciledAt(instanceId, nowUnix())
  } catch (err) {
    if (err instanceof RateLimitError) {
      console.warn(`[onboarding:${instanceId}] Rate limited during reconciliation, will retry next tick`)
      if (report.api) await report.send("New sign-ups weren't checked: the calling token hit its Mastodon API rate limit. Call again once it resets.")
      return
    }
    console.error(`[onboarding:${instanceId}] Reconciliation failed:`, err)
    // An API caller's token is the only sender in Ephemeral mode, so say so rather than return nothing.
    if (report.api) {
      const refused = err instanceof MastodonHttpError && (err.status === 401 || err.status === 403)
      await report.send(refused
        ? "New sign-ups weren't checked: Mastodon refused the request for new accounts (the token needs admin:read:accounts). Only accounts found earlier were considered."
        : "New sign-ups weren't checked: Mastodon couldn't be reached or failed the request for new accounts. Only accounts found earlier were considered.")
    }
  }
}

// Write access granted before images needed write:media: a new sign-in
// renews it. Until then posts with an image are left out of sending, and
// the rest carry on.
function canUploadMedia(token: Pick<Token, 'scope'>): boolean {
  return !tokenHasScope(token.scope, 'write:statuses') || tokenHasScope(token.scope, 'write:media')
}
function sendablePosts(token: Token, posts: OnboardingPost[]): OnboardingPost[] {
  return canUploadMedia(token) ? posts : posts.filter((p) => !p.has_media)
}
const IMAGE_POSTS_HELD_BACK_SKIP = 'Blocked: the sending account lacks permission to upload images.'
const NO_STATUS_SCOPE_SKIP = 'Blocked: the sending account lacks permission to post statuses.'
// An API send's token is the caller's, so the queue says so rather than blaming the chosen account.
const CALLER_SKIP_REASONS: Record<string, string> = {
  [IMAGE_POSTS_HELD_BACK_SKIP]: 'Blocked: the token that last called the API lacks permission to upload images.',
  [NO_STATUS_SCOPE_SKIP]: 'Blocked: the token that last called the API lacks permission to post statuses.',
}

// The warning to show while that holds. Worked out when asked for, not stored.
export function imagePostsHeldBackWarning(token: Pick<Token, 'scope'> | null, posts: Pick<OnboardingPost, 'has_media'>[]): string | null {
  if (!token || canUploadMedia(token) || !posts.some((p) => p.has_media)) return null
  return 'Onboarding posts with an image are not sending: the selected account granted write access before image uploads needed their own permission. That account needs to sign out and sign in again to renew it.'
}

// The quoted status is the same for every account, so each quote-type post's
// URL is resolved once per send. A null entry means "couldn't resolve now";
// those posts are skipped until it does. A rate limit is rethrown so the
// caller can pause.
async function resolveQuoteTargets(
  instanceId: string, instance: Instance, token: Token, posts: OnboardingPost[],
): Promise<Map<number, string | null>> {
  const targets = new Map<number, string | null>()
  for (const post of posts) {
    if (post.post_type !== 'quote') continue
    try {
      const statusId = await resolveStatusIdFromUrl(instance.instance_url, token.access_token, post.quote_status_url!)
      targets.set(post.id, statusId)
      if (statusId === null) {
        console.warn(`[onboarding:${instanceId}] Post ${post.id}: could not resolve quote_status_url "${post.quote_status_url}"`)
      }
    } catch (err) {
      if (err instanceof RateLimitError) throw err
      console.error(`[onboarding:${instanceId}] Post ${post.id}: failed to resolve quote target:`, err)
      targets.set(post.id, null)
    }
  }
  return targets
}

interface DeliverResult {
  // How many posts actually went out this call (for pacing bookkeeping).
  sent: number
  // Why a due post was withheld, for the queue "why not sent yet?" hint. Null
  // when nothing due was withheld (everything sent, or nothing was due).
  skipReason: string | null
  // A token-wide condition that should stop the whole tick, not just this
  // account: 'rate_limit' (429) or 'scope_error' (403, missing write:statuses).
  halt: 'rate_limit' | 'scope_error' | null
  // The image upload was refused (403, missing write:media): hold back image posts from here on.
  mediaBlocked?: boolean
}

// Where a send's warnings go: onto the onboarding page for the scheduled tick
// and manual sends, or back to an API caller, whose token isn't the chosen
// account's, so the page's warnings are left alone.
// `apiMessage` is the caller's wording, where the page's advice (choose an
// account, wait for it to resume) doesn't apply: they just call again.
interface Report {
  api: boolean
  send(message: string | null): Promise<void>
  budget(message: string | null, apiMessage?: string): Promise<void>
}

const savedReport = (instanceId: string): Report => ({
  api: false,
  send: (message) => setOnboardingLastSendWarning(instanceId, message),
  budget: (message) => setOnboardingBudgetWarning(instanceId, message),
})

const callerReport = (warnings: string[]): Report => {
  const add = async (message: string | null) => { if (message && !warnings.includes(message)) warnings.push(message) }
  return { api: true, send: add, budget: (message, apiMessage) => add(message && (apiMessage ?? message)) }
}

const RATE_LIMITED_API = 'Stopped early: the calling token hit its Mastodon API rate limit. Call again once it resets.'

const IMAGE_UPLOAD_REFUSED = 'Posts with an image were held back: the sending account lacks permission to upload images (write:media).'

// Delivers every currently-eligible post to one already-fetched,
// known-eligible account (approved, confirmed, local, not actioned).
// Shared by the scheduled tick and the manual "onboard now" route so
// their send behavior can't drift. Honors delay unless ignoreDelay is
// set; stops after maxSends posts (pacing).
async function deliverOnboardingPosts(
  instanceId: string, instance: Instance, token: Token, account: AdminAccount,
  posts: OnboardingPost[], quoteTargets: Map<number, string | null>,
  dueSince: number, nowSeconds: number,
  // mediaBlocked: an earlier account in this tick had its image upload refused.
  opts: { ignoreDelay?: boolean; maxSends?: number; report?: Report; mediaBlocked?: boolean } = {},
): Promise<DeliverResult> {
  const maxSends = opts.maxSends ?? Infinity
  const report = opts.report ?? savedReport(instanceId)
  let mediaBlocked = opts.mediaBlocked ?? false
  let sent = 0
  let skipReason: string | null = null
  let stats: ConditionStats | undefined
  for (const post of posts) {
    if (sent >= maxSends) break
    if (!opts.ignoreDelay && nowSeconds - dueSince < post.delay_minutes * 60) continue
    if (mediaBlocked && post.has_media) { skipReason = IMAGE_POSTS_HELD_BACK_SKIP; continue }
    if (post.post_type === 'quote' && quoteTargets.get(post.id) == null) {
      skipReason = 'Waiting: the quoted post could not be resolved right now.'
      continue
    }
    // Language is a hard scope, not an AND/OR-able condition below — an
    // "any" match on the others must never let the wrong language through.
    if (!passesLanguageGate(post.target_locale, post.excluded_locales, account.locale)) {
      skipReason = 'Skipped: the account\'s language does not match this post\'s target.'
      continue
    }
    // Unmet conditions just re-check next tick, so a post waits (e.g. for
    // followers to grow) rather than being skipped permanently.
    if (post.conditions.length > 0) {
      stats ??= accountConditionStats(account)
      if (!evaluateConditions(post.conditions, post.condition_match, stats)) {
        skipReason = 'Waiting: the account does not meet this post\'s conditions yet.'
        continue
      }
    }
    const rowId = claimOnboardingSend(post.id, instanceId, account.id, account.username, {
      delayMinutes: post.delay_minutes, conditionMatch: post.condition_match, conditions: post.conditions,
      targetLocale: post.target_locale, excludedLocales: post.excluded_locales,
    })
    if (rowId === null) continue
    try {
      let mediaIds: string[] = []
      const media = getOnboardingPostMedia(post.id, instanceId)
      if (media) {
        try {
          const uploaded = await uploadMedia(instance.instance_url, token.access_token, media.data, media.mime, post.media_alt_text)
          mediaIds = [uploaded.id]
        } catch (err) {
          // No write:media: hold back the image posts, and still send the rest.
          if (!(err instanceof MastodonHttpError && err.status === 403)) throw err
          deleteOnboardingSend(rowId)
          mediaBlocked = true
          skipReason = IMAGE_POSTS_HELD_BACK_SKIP
          await report.send(IMAGE_UPLOAD_REFUSED)
          continue
        }
      }
      const text = post.template.replace(/\{\{username\}\}/g, account.username)
      const quotedStatusId = post.post_type === 'quote' ? quoteTargets.get(post.id)! : undefined
      const result = await postStatus(
        instance.instance_url, token.access_token, text, post.visibility,
        `onboarding-${post.id}-${account.id}`, mediaIds, quotedStatusId,
      )
      if (quotedStatusId && result.quoteAttached === false) {
        console.warn(`[onboarding:${instanceId}] Post ${post.id}: sent, but the quote didn't attach (server may not support quotes, or the target doesn't allow it)`)
      }
      setOnboardingSendStatusId(rowId, result.id, result.createdAt, result.url)
      if (!mediaBlocked) await report.send(null)
      sent++
    } catch (err) {
      if (err instanceof RateLimitError) {
        console.warn(`[onboarding:${instanceId}] Rate limited sending posts, will resume next tick`)
        return { sent, skipReason, halt: 'rate_limit', mediaBlocked }
      }
      console.error(`[onboarding:${instanceId}] Failed to send post ${post.id} to ${account.username}:`, err)
      const status = err instanceof MastodonHttpError ? err.status : null
      if (status === 403) {
        console.warn(`[onboarding:${instanceId}] Send skipped: token lacks write:statuses scope`)
        await report.send(report.api
          ? "Welcome posts weren't sent: the calling token lacks permission to post statuses (write:statuses)."
          : 'Onboarding posts are not sending: the selected account lacks permission to post statuses. Grant write access from Settings → Mastodon permissions, or pick a different account below.')
        return { sent, skipReason: NO_STATUS_SCOPE_SKIP, halt: 'scope_error', mediaBlocked }
      }
      // A definite 4xx couldn't have created a status; retract the claim
      // so retry isn't blocked. Ambiguous failures (timeout/5xx) leave the
      // row for the stale-claim sweep, avoiding a possible duplicate send.
      if (status !== null && status >= 400 && status < 500) {
        deleteOnboardingSend(rowId)
      }
    }
  }
  return { sent, skipReason, halt: null, mediaBlocked }
}

// `token` is an API caller's (POST /onboarding/send), used instead of the
// chosen account's and never stored; `stats` counts what was sent and
// collects this call's warnings, which then aren't saved on the page.
async function sendForInstance(
  instanceId: string, maxDelayMinutes: number, opts: { token?: Token; stats?: { sent: number; warnings: string[] } } = {},
): Promise<void> {
  const report = opts.token ? callerReport(opts.stats?.warnings ?? []) : savedReport(instanceId)
  // App-wide operator kill switch: when set, no automated Mastodon activity
  // should happen at all, not even reconciliation bookkeeping.
  if (isScannerGloballyDisabled()) {
    if (report.api) await report.budget('Nothing was sent: automated posting is turned off for this app by its operator.')
    return
  }
  // A plan without onboarding (or a lapsed one) sends nothing, even with posts still enabled.
  if (!getScannerEntitlements(instanceId).onboardingEnabled) return
  // Ephemeral mode keeps no token to send with unattended: only the API sends.
  if (!opts.token && isEphemeralInstance(instanceId)) return

  const token = opts.token ?? await getOnboardingToken(instanceId)
  if (!token) return
  const instance = getInstanceById(instanceId)
  if (!instance) return

  const rl = getRateLimitForToken(token.access_token)
  if (rl && rl.remaining < ONBOARDING_BUDGET_RESERVE) {
    // Below the reserve: skip the whole tick so the scanner and
    // interactive use keep their headroom. Surfaced so the admin sees
    // onboarding paused on budget, not silently stuck.
    console.warn(`[onboarding:${instanceId}] Deferring whole tick: only ${rl.remaining} of ${rl.limit} requests remain (reserving ${ONBOARDING_BUDGET_RESERVE})`)
    await report.budget(`Onboarding is paused this cycle: the sending token had only ${rl.remaining} of ${rl.limit} API requests left, and onboarding holds ${ONBOARDING_BUDGET_RESERVE} back for the bot scanner and interactive use. It resumes automatically as the budget recovers. To avoid sharing, assign a dedicated onboarding account in Settings.`,
      `Nothing was sent: the calling token had only ${rl.remaining} of ${rl.limit} Mastodon API requests left. Call again once its rate limit resets.`)
    return
  }
  // Not budget-deferred, so clear any stale budget warning now, before
  // the early returns below — otherwise a healthy cycle could leave
  // "Onboarding is catching up…" showing indefinitely.
  await report.budget(null)

  const enabledPosts = getEnabledOnboardingPosts(instanceId)
  if (enabledPosts.length === 0) return
  // A caller's scopes aren't known, so image posts are tried and held back if refused.
  const posts = report.api ? enabledPosts : sendablePosts(token, enabledPosts)
  let mediaBlocked = false

  const nowSeconds = nowUnix()
  const config = await getOnboardingConfig(instanceId)

  // No webhook → reconcile every tick. Webhook configured → only when
  // stale, as a backstop. Never-reconciled is always stale, so a fresh
  // deploy backfills the queue on its first tick.
  const hasWebhook = getInstanceSetting(instance.instance_url, 'webhook_secret') !== null
  const reconciliationStale = config.last_reconciled_at === null || (nowSeconds - config.last_reconciled_at) >= RECONCILE_INTERVAL_WITH_WEBHOOK_SECONDS
  if (!hasWebhook || reconciliationStale) {
    await reconcileSignups(instanceId, instance, token, maxDelayMinutes, report)
  }

  // Cheap pre-filter, zero Mastodon calls: only accounts with a
  // due-and-unclaimed post get fetched below. Computed before the
  // quiet-hours hold so it can stamp a reason on the accounts it defers.
  //
  // Delays anchor on discovered_at, not account_created_at, so an account
  // picked up late by reconciliation doesn't have every post overdue at
  // once. Anchor is max(discovered_at, confirmed_at), except an
  // unconfirmed entry stays on discovered_at (confirmation can only be
  // observed by fetching) — a confirmed-but-not-due entry is NOT
  // re-fetched every tick just to find that out, the main API saving.
  const anchorFor = (entry: SignupQueueEntry): number =>
    entry.confirmed_at !== null ? Math.max(entry.discovered_at, entry.confirmed_at) : entry.discovered_at
  const queue = getSignupQueueForInstance(instanceId)
  const claimedKeys = getClaimedSendKeysForInstance(instanceId)
  const due = queue.filter((entry) => posts.some((post) =>
    nowSeconds - anchorFor(entry) >= post.delay_minutes * 60 && !claimedKeys.has(`${post.id}:${entry.account_id}`)
  ))

  // Quiet hours hold all sends (discovery above still runs), so a
  // "welcome" doesn't fire at 3am. Posts just wait for the next tick
  // outside the window; no warning since this is expected, configured
  // behavior — each due account gets the reason stamped for the queue UI.
  if (isWithinQuietHours(config.quiet_hours_start, config.quiet_hours_end, config.quiet_hours_tz)) {
    for (const entry of due) setSignupSkipReason(entry.id, instanceId, 'Waiting: paused during the configured quiet hours.')
    // A caller should know why nothing went out; the page shows it per account.
    if (report.api && due.length > 0) await report.budget(`Nothing was sent: it's within quiet hours, so ${due.length} due ${due.length === 1 ? 'account waits' : 'accounts wait'} until they end.`)
    return
  }

  let quoteTargets: Map<number, string | null>
  try {
    quoteTargets = await resolveQuoteTargets(instanceId, instance, token, posts)
  } catch (err) {
    if (!(err instanceof RateLimitError)) throw err
    console.warn(`[onboarding:${instanceId}] Rate limited resolving quote targets, will retry next tick`)
    await report.budget('Onboarding hit the sending token\'s API rate limit and paused for this cycle. It resumes automatically after the rate-limit window resets. To avoid this, assign a dedicated onboarding account in Settings.', RATE_LIMITED_API)
    return
  }


  // Confirmed-and-due accounts first, then not-yet-confirmed ones
  // (fetched only to *observe* confirmation); oldest anchor first within
  // each group. Keeps never-confirming signups — perpetually "due" until
  // the stale sweep clears them — from crowding out confirmed users in a
  // tight budget.
  due.sort((a, b) => {
    const aUnconfirmed = a.confirmed_at === null ? 1 : 0
    const bUnconfirmed = b.confirmed_at === null ? 1 : 0
    if (aUnconfirmed !== bUnconfirmed) return aUnconfirmed - bUnconfirmed
    return anchorFor(a) - anchorFor(b)
  })

  // Budget-aware throttle: one account can cost several requests, so an
  // account-count cap can't honor the reserve. Re-checks the live
  // rate-limit budget before each account, stopping once it would dip
  // below the reserve. Cold cache falls back to a fixed account cap until
  // the first response populates the budget.
  // Rolling-hour pacing cap: NULL falls back to DEFAULT_MAX_POSTS_PER_HOUR,
  // 0 means unlimited, a positive value is the admin's own cap. Counts
  // posts already sent in the trailing hour so a spike can't burst.
  const capIsDefault = config.max_posts_per_hour == null
  const rawCap = config.max_posts_per_hour ?? DEFAULT_MAX_POSTS_PER_HOUR
  const hourlyCap = rawCap > 0 ? rawCap : null
  let hourlyRemaining = hourlyCap === null ? Infinity : Math.max(0, hourlyCap - countOnboardingSendsSince(instanceId, nowSeconds - 3600))

  let processed = 0
  let budgetStopped = false
  let pacedOut = false
  for (const entry of due) {
    if (hourlyRemaining <= 0) {
      pacedOut = true
      // Explain the hold on every account we won't reach this tick, so the queue
      // UI doesn't show them as unexplained (or with a stale reason).
      for (const held of due.slice(due.indexOf(entry))) {
        setSignupSkipReason(held.id, instanceId, 'Waiting: hourly send limit reached; resumes next hour.')
      }
      break
    }
    const rlLoop = getRateLimitForToken(token.access_token)
    if (rlLoop ? rlLoop.remaining < ONBOARDING_BUDGET_RESERVE : processed >= ONBOARDING_MAX_FETCHES_PER_TICK) {
      budgetStopped = true
      break
    }
    let account: AdminAccount
    try {
      const { data } = await mastodonFetch(instance.instance_url, token.access_token, `/api/v1/admin/accounts/${encodeURIComponent(entry.account_id)}`)
      account = data as AdminAccount
      processed++
    } catch (err) {
      if (err instanceof RateLimitError) {
        console.warn(`[onboarding:${instanceId}] Rate limited fetching account details, will resume next tick`)
        await report.budget('Onboarding hit the sending token\'s API rate limit mid-cycle and paused. It resumes automatically after the rate-limit window resets. To avoid this, assign a dedicated onboarding account in Settings.', RATE_LIMITED_API)
        return
      }
      if (err instanceof MastodonHttpError && err.status === 404) {
        // Account is gone for good — drop its queue entry rather than
        // leaving it "overdue" until the 200-day GC.
        console.warn(`[onboarding:${instanceId}] @${entry.account_username} (${entry.account_id}) no longer exists, removing from queue`)
        deleteSignupQueueEntry(entry.id, instanceId)
        continue
      }
      console.error(`[onboarding:${instanceId}] Failed to fetch account ${entry.account_id}:`, err)
      continue
    }

    // Actioned or remote accounts must never onboard and won't flip back
    // to eligible, so drop the queue entry now rather than let it linger
    // "overdue" until the 200-day GC (the completed-queue sweep can't
    // clear these — it only fires once every post *confirmed sent*).
    if (account.domain || account.suspended || account.silenced || account.disabled) {
      deleteSignupQueueEntry(entry.id, instanceId)
      continue
    }
    // Unapproved/unconfirmed is transient — leave it queued and record
    // why, so the queue UI can explain it.
    if (!account.approved || !account.confirmed || !account.username) {
      const reason = !account.confirmed ? 'Waiting: the account has not confirmed its email yet.'
        : !account.approved ? 'Waiting: the account has not been approved yet.'
        : null
      if (reason) setSignupSkipReason(entry.id, instanceId, reason)
      continue
    }

    // Confirmed here. Mastodon gives no confirmation timestamp, so stamp
    // the first tick we observe it (idempotent). Delays run from
    // max(discovered_at, confirmed_at), so a late confirmation restarts
    // the clock instead of dumping every elapsed post at once.
    let confirmedAt = entry.confirmed_at
    if (confirmedAt === null) {
      confirmedAt = nowSeconds
      setSignupConfirmedAt(entry.id, instanceId, confirmedAt)
    }
    const dueSince = Math.max(entry.discovered_at, confirmedAt)
    const result = await deliverOnboardingPosts(
      instanceId, instance, token, account, posts, quoteTargets, dueSince, nowSeconds,
      { maxSends: hourlyRemaining, report, mediaBlocked },
    )
    hourlyRemaining -= result.sent
    if (opts.stats) opts.stats.sent += result.sent
    // Refused image uploads won't work for the next account either, and its
    // text sends mustn't clear the warning saying so.
    if (result.mediaBlocked) mediaBlocked = true
    const skipReason = report.api && result.skipReason ? CALLER_SKIP_REASONS[result.skipReason] ?? result.skipReason : result.skipReason
    setSignupSkipReason(entry.id, instanceId, skipReason)
    if (result.halt === 'rate_limit') {
      await report.budget('Onboarding hit the sending token\'s API rate limit mid-send and paused for this cycle. It resumes automatically after the rate-limit window resets. To avoid this, assign a dedicated onboarding account in Settings.', RATE_LIMITED_API)
      return
    }
    // scope_error: already surfaced its warning; every remaining account
    // would fail the same way, so stop the tick.
    if (result.halt === 'scope_error') return
  }

  // Surface it if we stopped early for budget or pacing; a clean tick
  // needs nothing here since the warning was already cleared above.
  if (pacedOut) {
    // An admin who never set a cap shouldn't be told they hit a
    // "configured" limit they can't find in Settings.
    const limitPhrase = capIsDefault
      ? `the default limit of ${hourlyCap} posts per hour (no per-hour cap is configured)`
      : `the configured limit of ${hourlyCap} posts per hour`
    console.warn(`[onboarding:${instanceId}] Pacing: reached ${hourlyCap}/hour (${capIsDefault ? 'default' : 'configured'}) this cycle`)
    await report.budget(`Onboarding is pacing itself: it reached ${limitPhrase} this cycle. The remaining accounts go out over the coming hour. Adjust the per-hour limit in Settings if you want them sooner.`,
      `Stopped at ${limitPhrase}. The remaining accounts go out on later calls.`)
  } else if (budgetStopped) {
    console.warn(`[onboarding:${instanceId}] Throttling: processed ${processed} of ${due.length} due accounts to stay within the token's API budget`)
    await report.budget(`Onboarding is catching up: ${processed} of ${due.length} due accounts were processed this cycle to stay within the sending token's API budget (shared with the bot scanner). The rest are handled over the next few cycles. To speed this up, assign a dedicated onboarding account in Settings.`,
      `Processed ${processed} of ${due.length} due accounts to stay within the calling token's Mastodon API budget. The rest go out on later calls.`)
  }
}

export interface OnboardNowResult {
  ok: boolean
  sent: number
  skipReason: string | null
  error?: string
}

// Manual "onboard now" (and "re-send" when force=true): delivers every
// eligible post immediately, ignoring the delay schedule. Reuses
// deliverOnboardingPosts so it can't drift from the scheduled tick.
export async function onboardAccountNow(
  instanceId: string, accountId: string, opts: { force?: boolean } = {},
): Promise<OnboardNowResult> {
  if (isScannerGloballyDisabled()) return { ok: false, sent: 0, skipReason: null, error: 'Automated posting is disabled by the operator.' }
  const token = await getOnboardingToken(instanceId)
  if (!token) return { ok: false, sent: 0, skipReason: null, error: 'No sending account is configured.' }
  const instance = getInstanceById(instanceId)
  if (!instance) return { ok: false, sent: 0, skipReason: null, error: 'Instance not found.' }
  const enabledPosts = getEnabledOnboardingPosts(instanceId)
  if (enabledPosts.length === 0) return { ok: false, sent: 0, skipReason: null, error: 'No enabled onboarding posts to send.' }
  const posts = sendablePosts(token, enabledPosts)
  const imageHeldBack = posts.length < enabledPosts.length ? IMAGE_POSTS_HELD_BACK_SKIP : null

  let account: AdminAccount
  try {
    const { data } = await mastodonFetch(instance.instance_url, token.access_token, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}`)
    account = data as AdminAccount
  } catch (err) {
    if (err instanceof MastodonHttpError && err.status === 404) return { ok: false, sent: 0, skipReason: null, error: 'The account no longer exists.' }
    if (err instanceof RateLimitError) return { ok: false, sent: 0, skipReason: null, error: 'Rate limited; try again shortly.' }
    return { ok: false, sent: 0, skipReason: null, error: 'Could not fetch the account from Mastodon.' }
  }

  if (account.domain || account.suspended || account.silenced || account.disabled) {
    return { ok: false, sent: 0, skipReason: null, error: 'The account is suspended, silenced, frozen, or remote.' }
  }
  if (!account.approved || !account.confirmed || !account.username) {
    return { ok: false, sent: 0, skipReason: null, error: 'The account is not yet approved and confirmed.' }
  }

  let quoteTargets: Map<number, string | null>
  try {
    quoteTargets = await resolveQuoteTargets(instanceId, instance, token, posts)
  } catch (err) {
    if (err instanceof RateLimitError) return { ok: false, sent: 0, skipReason: null, error: 'Rate limited; try again shortly.' }
    throw err
  }

  // Re-send: clear prior send records so UNIQUE(post, account) doesn't
  // skip posts that already went out.
  if (opts.force) deleteOnboardingSendsForAccount(instanceId, account.id)

  const nowSeconds = nowUnix()
  const result = await deliverOnboardingPosts(
    instanceId, instance, token, account, posts, quoteTargets, nowSeconds, nowSeconds,
    { ignoreDelay: true },
  )
  if (result.halt === 'scope_error') return { ok: false, sent: result.sent, skipReason: result.skipReason, error: 'The sending account lacks permission to post statuses.' }
  if (result.halt === 'rate_limit') return { ok: false, sent: result.sent, skipReason: result.skipReason, error: 'Rate limited mid-send; some posts may not have gone out.' }
  return { ok: true, sent: result.sent, skipReason: result.skipReason ?? imageHeldBack }
}

export type ApiSendResult = { ok: true; sent: number; warnings: string[] } | { ok: false; status: number; error: string }

// POST /onboarding/send: one tick for this instance as the API caller, for
// Ephemeral mode, where nothing sends unattended. Finds new sign-ups and
// sends what's due, from the caller's account.
export async function sendOnboardingAsCaller(instanceId: string, token: Token): Promise<ApiSendResult> {
  const maxDelayMinutes = onboardingMaxDelay(instanceId)
  if (maxDelayMinutes === null) return { ok: false, status: 409, error: WELCOME_POSTS_OFF }
  // Only what this call ran into, never warnings saved by earlier sends.
  const stats = { sent: 0, warnings: [] as string[] }
  await sendForInstance(instanceId, maxDelayMinutes, { token, stats })
  return { ok: true, sent: stats.sent, warnings: stats.warnings }
}

export const WELCOME_POSTS_OFF = 'Welcome posts are off, or no welcome post is switched on.'

// The longest delay among the instance's enabled welcome posts, or null when none would send.
export function onboardingMaxDelay(instanceId: string): number | null {
  return getInstancesWithEnabledOnboardingPosts().find((i) => i.instanceId === instanceId)?.maxDelayMinutes ?? null
}

export async function runOnboardingTick(): Promise<void> {
  const instances = getInstancesWithEnabledOnboardingPosts()
  for (const { instanceId, maxDelayMinutes } of instances) {
    try {
      await sendForInstance(instanceId, maxDelayMinutes)
    } catch (err) {
      console.error(`[onboarding:${instanceId}] Tick failed:`, err)
    }
  }
  const now = nowUnix()
  // Stale-claim sweep runs first: a retracted claim makes that account
  // not-actually-done, so completed-queue below must see it post-retraction.
  deleteStaleClaimedOnboardingSends(now - STALE_CLAIM_SECONDS)
  deleteCompletedSignupQueueEntries()
  deleteOldOnboardingSends(now - OLD_SEND_RETENTION_SECONDS)
  deleteStaleUnconfirmedSignups(now - STALE_UNCONFIRMED_SECONDS)
  deleteOldSignupQueueEntries(now - GLOBAL_QUEUE_TTL_SECONDS)
}

// Wrapped in a Sentry Cron Monitor: per-instance failures inside runOnboardingTick are only console.error'd,
// not rethrown, so this check-in watches for the tick going silent entirely
// rather than for any one instance's send failing.
export function startOnboardingTick(): void {
  Sentry.withMonitor(
    'onboarding-tick',
    () => runOnboardingTick(),
    {
      schedule: { type: 'interval', value: TICK_INTERVAL_MS / 60_000, unit: 'minute' },
      checkinMargin: 5,
      maxRuntime: 10,
    }
  )
    .catch((err) => console.error('[onboarding] Tick failed:', err))
    .finally(() => { setTimeout(startOnboardingTick, TICK_INTERVAL_MS).unref() })
}
