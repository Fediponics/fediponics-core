import { Router, Request, Response } from 'express'
import {
  getScannerStats, getAccountScanResults, countPendingReviewLogResults, getScannerActionLog,
  getOnboardingConfig, getOnboardingToken, getEnabledOnboardingPosts, getSignupQueueForInstancePaginated, countOnboardingSendsSince,
  welcomeStatusForAccounts, chosenState, chosenAccountProblem, tokenUsername, isEphemeralInstance,
} from './db/index.js'
import { getTimelineScanConfig, getTimelineScanAccount, countPosts, sumDailyStats } from './db/timeline-scan.js'
import { getOrCreateScannerConfig } from './db/scanner-config.js'
import { handle, mastodonGetPaginated, MastodonApiError } from './api/mastodon-proxy.js'
import type { ActiveSession } from './db/sessions.js'
import { timelineScanHealths } from './timeline-scan/runnable.js'
import { buildScannerStatePayload } from './scanner-state.js'
import { getScannerEntitlements } from './entitlements-hooks.js'
import { nowUnix } from './db/time.js'
import { isWithinQuietHours } from '../shared/onboarding-quiet-hours.js'
import {
  byUrgency, type AttentionItem, type OverviewOnboarding, type OverviewReports, type OverviewReportsResponse, type OverviewScanner,
  type OverviewSummary, type OverviewTimelineScan,
} from '../shared/overview.js'

const RECENT_SIGNUPS_SHOWN = 7
const RECENT_ACTIONS_SHOWN = 5
const WEEK_DAYS = 7

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

// `withWelcomes`: onboarding is on the plan, so sign-ups carry their welcome status.
async function scannerSummary(instanceId: string, attention: AttentionItem[], withWelcomes: boolean): Promise<OverviewScanner> {
  const state = buildScannerStatePayload(instanceId)
  const retentionDays = getScannerEntitlements(instanceId).actionLogRetentionDays
  const [results, pending, actions] = await Promise.all([
    getAccountScanResults(instanceId),
    countPendingReviewLogResults(instanceId),
    getScannerActionLog(instanceId, RECENT_ACTIONS_SHOWN, 0, retentionDays != null ? nowUnix() - retentionDays * 86400 : undefined),
  ])
  if (state.last_run_error) {
    attention.push({ id: 'scanner-run-error', severity: 'error', message: `The last scan failed: ${state.last_run_error}`, tab: 'bot_scanner' })
  }
  if (pending > 0) {
    attention.push({
      id: 'scanner-pending-review', severity: 'info', tab: 'review_log',
      message: `${plural(pending, 'sign-up is', 'sign-ups are')} waiting for approval in the Review Log`,
    })
  }
  const signups = results.filter((r) => r.predicted_action === 'none' || r.predicted_action === 'approved')
  const welcomes = withWelcomes ? welcomeStatusForAccounts(instanceId, signups.map((r) => r.account_id)) : null
  const welcomeStates = [...(welcomes?.values() ?? [])].map((w) => w.state)
  const { week } = getScannerStats(instanceId)
  return {
    enabled: state.enabled,
    is_scanning: state.is_scanning,
    last_run_at: state.last_run_at,
    interval_minutes: state.interval_minutes,
    week: { checked: week.checked, actioned: week.actioned, silenced: week.silenced, frozen: week.frozen, suspended: week.suspended },
    monitored: results.length,
    recent_signups: signups.slice(0, RECENT_SIGNUPS_SHOWN).map((r) => {
      const welcome = welcomes?.get(r.account_id)
      return {
        account_id: r.account_id, username: r.username, score: r.score, scanned_at: r.scanned_at,
        welcome: welcome?.state ?? null, welcome_note: welcome?.state === 'waiting' ? welcome.reason : null,
      }
    }),
    recent_signup_count: signups.length,
    welcome_counts: welcomes && {
      welcomed: welcomeStates.filter((s) => s === 'welcomed').length,
      waiting: welcomeStates.filter((s) => s === 'waiting').length,
    },
    recent_actions: actions.entries.map((e) => ({
      id: e.id, account_id: e.account_id, username: e.username, action: e.action,
      source: e.source, actor_username: e.actor_username, actioned_at: e.actioned_at,
    })),
  }
}

function timelineScanSummary(instanceId: string, attention: AttentionItem[]): OverviewTimelineScan {
  const config = getTimelineScanConfig(instanceId)
  const { health, blocker, account } = timelineScanHealths([config]).get(instanceId)!
  const reviewCount = countPosts(instanceId, 'review')
  const stats = sumDailyStats(instanceId, WEEK_DAYS)
  const who = account.username ? `@${account.username}` : 'its account'
  const push = (id: string, severity: AttentionItem['severity'], message: string) =>
    attention.push({ id, severity, message, tab: 'timeline_scan' })

  if (config.enabled) {
    if (blocker === 'no_account') push('timeline-no-account', 'error', 'Timeline scan is on but has no account to run as')
    else if (blocker === 'not_signed_in') push('timeline-not-signed-in', 'warning', `Timeline scan is waiting for ${who} to sign in to Fediponics`)
    else if (health === 'error') push('timeline-stream-error', 'warning', `Timeline scan's stream has an error${config.stream_error ? `: ${config.stream_error}` : ''}`)
    else if (health === 'stale' || health === 'no_stream') push('timeline-not-connected', 'warning', "Timeline scan isn't connected to your server's stream")
  }
  if (stats.report_limit_hits > 0) {
    push('timeline-report-limit', 'warning', `Timeline scan reached its hourly report limit ${plural(stats.report_limit_hits, 'time', 'times')} this week`)
  }
  if (reviewCount > 0) {
    push('timeline-review', 'info', `${plural(reviewCount, 'post is', 'posts are')} waiting for review in Timeline Scan`)
  }
  return {
    enabled: config.enabled,
    health,
    blocker,
    review_count: reviewCount,
    week: {
      posts_seen: stats.posts_seen ?? 0,
      posts_matched: stats.posts_matched ?? 0,
      reported: (stats.reports_auto ?? 0) + (stats.reports_manual ?? 0),
      dismissed: stats.dismissed ?? 0,
    },
  }
}

async function onboardingSummary(instanceId: string, attention: AttentionItem[]): Promise<OverviewOnboarding> {
  const [config, token] = await Promise.all([getOnboardingConfig(instanceId), getOnboardingToken(instanceId)])
  const enabledPosts = getEnabledOnboardingPosts(instanceId).length
  const push = (id: string, severity: AttentionItem['severity'], message: string) =>
    attention.push({ id, severity, message, tab: 'onboarding' })

  if (config.enabled) {
    // In Ephemeral mode the API caller sends, so the chosen account being signed out is normal.
    if (!token && !isEphemeralInstance(instanceId)) {
      const chosen = config.preferred_token_id
      const state = chosenState(chosen, false)
      const problem = chosenAccountProblem('Onboarding', state, tokenUsername(instanceId, chosen))
      // Signed out recovers on its own, so it's a warning, as timeline scan's is.
      if (state === 'signed_out') push('onboarding-not-signed-in', 'warning', problem!)
      else push('onboarding-no-account', 'error', problem ?? "Welcome posts are on but there's no account to send them from")
    }
    if (config.last_send_warning) push('onboarding-send-warning', 'error', `Welcome posts are failing: ${config.last_send_warning}`)
    if (config.last_budget_warning) push('onboarding-budget-warning', 'warning', `Welcome posts are being held back: ${config.last_budget_warning}`)
    if (enabledPosts === 0) push('onboarding-no-posts', 'warning', 'Welcome posts are on, but no welcome post is switched on to send')
  }
  return {
    enabled: config.enabled,
    quiet_now: isWithinQuietHours(config.quiet_hours_start, config.quiet_hours_end, config.quiet_hours_tz),
    enabled_posts: enabledPosts,
    waiting: getSignupQueueForInstancePaginated(instanceId, 1, 0).total,
    sent_week: countOnboardingSendsSince(instanceId, nowUnix() - WEEK_DAYS * 86400),
  }
}

export async function buildOverview(instanceId: string): Promise<OverviewSummary> {
  const entitlements = getScannerEntitlements(instanceId)
  const attention: AttentionItem[] = []
  const [scanner, onboarding] = await Promise.all([
    scannerSummary(instanceId, attention, entitlements.onboardingEnabled),
    entitlements.onboardingEnabled ? onboardingSummary(instanceId, attention) : Promise.resolve(null),
  ])
  // Switched off and never welcomed any of them: nothing to say per sign-up.
  const counts = scanner.welcome_counts
  if (onboarding && !onboarding.enabled && counts && counts.welcomed + counts.waiting === 0) scanner.welcome_counts = null
  const timeline_scan = entitlements.timelineScanEnabled ? timelineScanSummary(instanceId, attention) : null
  return { attention: byUrgency(attention), scanner, timeline_scan, onboarding }
}

// The fields of Mastodon's Admin::Report that the summary reads.
export interface MastodonAdminReport {
  id: string
  category: string
  created_at: string
  account: { username: string; domain: string | null }
  target_account: { id: string; domain: string | null; created_at: string }
  assigned_account: unknown | null
}

const REPORTS_PAGE = 50
// An open report this old is a warning, not just something to do.
const STALE_REPORT_DAYS = 3

function waited(sinceIso: string, now: number): string {
  const hours = Math.floor((now - Date.parse(sinceIso)) / 3_600_000)
  if (hours < 1) return 'under an hour'
  if (hours < 48) return plural(hours, 'hour', 'hours')
  return plural(Math.floor(hours / 24), 'day', 'days')
}

export function summarizeReports(
  reports: MastodonAdminReport[], more: boolean, oldest: MastodonAdminReport | null,
  ctx: { scores: Map<string, number>; flagAt: number; timelineScanUsername: string | null; now?: number },
): OverviewReports {
  const now = ctx.now ?? Date.now()
  const weekAgo = now - WEEK_DAYS * 86_400_000
  // Mastodon usernames are case-insensitive.
  const scanUser = ctx.timelineScanUsername?.toLowerCase() ?? null
  const by_category: Record<string, number> = {}
  let remote = 0, unassigned = 0, newAccounts = 0, newFlagged = 0, byTimelineScan = 0
  for (const r of reports) {
    by_category[r.category] = (by_category[r.category] ?? 0) + 1
    if (r.account.domain) remote++
    if (!r.assigned_account) unassigned++
    // Only local accounts: a remote account's created_at is when this server first saw it.
    if (!r.target_account.domain && Date.parse(r.target_account.created_at) >= weekAgo) {
      newAccounts++
      if ((ctx.scores.get(r.target_account.id) ?? 0) >= ctx.flagAt) newFlagged++
    }
    if (!r.account.domain && scanUser && r.account.username.toLowerCase() === scanUser) byTimelineScan++
  }

  const attention: AttentionItem[] = []
  const oldestAt = oldest?.created_at ?? reports.at(-1)?.created_at ?? null
  if (reports.length > 0 && oldestAt) {
    const stale = now - Date.parse(oldestAt) >= STALE_REPORT_DAYS * 86_400_000
    const open = more ? `${reports.length}+ open reports` : plural(reports.length, 'open report', 'open reports')
    attention.push({
      id: 'reports-open', severity: stale ? 'warning' : 'info', tab: 'reports',
      message: reports.length === 1 && !more ? `1 open report, waiting ${waited(oldestAt, now)}` : `${open}, the oldest waiting ${waited(oldestAt, now)}`,
    })
  }
  if (newAccounts > 0) {
    const flagged = newFlagged > 0 ? ` (${newFlagged.toLocaleString('en-US')} scored high by the scanner)` : ''
    attention.push({
      id: 'reports-new-accounts', severity: 'warning', tab: 'reports',
      message: `${plural(newAccounts, 'open report is', 'open reports are')} about accounts that joined this week${flagged}`,
    })
  }
  return {
    open: reports.length, more, oldest_open_at: oldestAt, by_category, remote, unassigned,
    about_new_accounts: newAccounts, about_new_flagged: newFlagged, by_timeline_scan: byTimelineScan, attention,
  }
}

export const overviewRouter = Router()

// GET /api/overview
overviewRouter.get('/overview', async (req: Request, res: Response) => {
  res.json(await buildOverview(req.session!.instance.id))
})

const getReports = async (session: ActiveSession, query: Record<string, string>) => {
  const { data } = await mastodonGetPaginated(session, '/api/v1/admin/reports', query, { quietStatuses: [403] })
  return Array.isArray(data) ? data as MastodonAdminReport[] : []
}

// GET /api/overview/reports: open reports, read from Mastodon as the viewer.
overviewRouter.get('/overview/reports', handle(async (req): Promise<OverviewReportsResponse> => {
  const session = req.session!
  const instanceId = session.instance.id
  let page: MastodonAdminReport[]
  try {
    // One past the page, so `more` means a report really is left over.
    page = await getReports(session, { limit: String(REPORTS_PAGE + 1) })
  } catch (err) {
    // Mastodon's own refusal: this viewer's role can't see reports. Not an error.
    if (err instanceof MastodonApiError && err.status === 403) return { unavailable: true }
    throw err
  }
  const more = page.length > REPORTS_PAGE
  const reports = page.slice(0, REPORTS_PAGE)
  // The oldest open report is on this page unless there are more.
  const oldest = more ? (await getReports(session, { limit: '1', min_id: '0' }))[0] ?? null : null
  const results = await getAccountScanResults(instanceId)
  return summarizeReports(reports, more, oldest, {
    scores: new Map(results.map((r) => [r.account_id, r.score])),
    flagAt: getOrCreateScannerConfig(instanceId).silence_threshold,
    timelineScanUsername: getTimelineScanAccount(instanceId).username,
  })
}))
