// Example data for the Overview page in `pnpm dev`: add ?preview=busy (or quiet,
// new, basic) to the overview URL. Loaded on demand, so builds leave it out.
import type { OverviewReportsResponse, OverviewSignup, OverviewSummary } from '../../shared/overview.ts'

export interface OverviewPreview {
  summary: OverviewSummary
  // 'locked': the plan leaves reports out.
  reports: OverviewReportsResponse | 'locked'
}

const now = Math.floor(Date.now() / 1000)
const minutesAgo = (m: number) => now - m * 60
const isoMinutesAgo = (m: number) => new Date((now - m * 60) * 1000).toISOString()

const signup = (username: string, score: number, ago: number, welcome: OverviewSignup['welcome'] = null, note: string | null = null): OverviewSignup =>
  ({ account_id: username, username, score, scanned_at: minutesAgo(ago), welcome, welcome_note: note })

const quietWeek = { checked: 0, actioned: 0, silenced: 0, frozen: 0, suspended: 0 }
const noReports: OverviewReportsResponse = {
  open: 0, more: false, oldest_open_at: null, by_category: {}, remote: 0, unassigned: 0,
  about_new_accounts: 0, about_new_flagged: 0, by_timeline_scan: 0, attention: [],
}

const busy: OverviewPreview = {
  summary: {
    attention: [
      { id: 'scanner-run-error', severity: 'error', tab: 'bot_scanner', message: 'The last scan failed: Mastodon API timed out after 20s: GET /api/v1/admin/accounts' },
      { id: 'onboarding-send-warning', severity: 'error', tab: 'onboarding', message: "Welcome posts are failing: the account can't post (missing write:statuses)" },
      { id: 'timeline-report-limit', severity: 'warning', tab: 'timeline_scan', message: 'Timeline scan reached its hourly report limit 3 times this week' },
      { id: 'scanner-pending-review', severity: 'info', tab: 'review_log', message: '4 sign-ups are waiting for approval in the Review Log' },
      { id: 'timeline-review', severity: 'info', tab: 'timeline_scan', message: '14 posts are waiting for review in Timeline Scan' },
    ],
    scanner: {
      enabled: true, is_scanning: false, last_run_at: isoMinutesAgo(3), interval_minutes: 5,
      week: { checked: 1284, actioned: 37, silenced: 21, frozen: 12, suspended: 4 },
      monitored: 412,
      recent_signups: [
        signup('quietfern', 4, 2, 'waiting', 'quiet hours'),
        signup('harbor_lights', 12, 9, 'welcomed'),
        signup('mossandmilk', 0, 26, 'welcomed'),
        signup('river_stone', 31, 48, 'waiting'),
        signup('cedarwing', 8, 75, 'welcomed'),
        signup('loneowl', 55, 130),
        signup('maple_gardener', 2, 190, 'welcomed'),
      ],
      recent_signup_count: 23,
      welcome_counts: { welcomed: 17, waiting: 3 },
      recent_actions: [
        { id: 5, account_id: 'a5', username: 'cheap_followers_4u', action: 'suspended', source: 'scanner', actor_username: null, actioned_at: minutesAgo(6) },
        { id: 4, account_id: 'a4', username: 'ms7788a59ecb77be6d', action: 'frozen', source: 'scanner', actor_username: null, actioned_at: minutesAgo(31) },
        { id: 3, account_id: 'a3', username: 'crypto_signals_daily', action: 'silenced', source: 'admin', actor_username: 'alice', actioned_at: minutesAgo(95) },
        { id: 2, account_id: 'a2', username: 'river_stone', action: 'unsilenced', source: 'admin', actor_username: 'alice', actioned_at: minutesAgo(240) },
        { id: 1, account_id: 'a1', username: 'loneowl', action: 'approved', source: 'scanner', actor_username: null, actioned_at: minutesAgo(600) },
      ],
    },
    timeline_scan: {
      enabled: true, health: 'connected', blocker: null, review_count: 14,
      week: { posts_seen: 48210, posts_matched: 63, reported: 41, dismissed: 8 },
    },
    onboarding: { enabled: true, quiet_now: false, enabled_posts: 2, waiting: 3, sent_week: 19 },
  },
  reports: {
    open: 23, more: false, oldest_open_at: isoMinutesAgo(4 * 24 * 60), by_category: { spam: 15, violation: 6, other: 2 },
    remote: 9, unassigned: 18, about_new_accounts: 2, about_new_flagged: 1, by_timeline_scan: 7,
    attention: [
      { id: 'reports-open', severity: 'warning', tab: 'reports', message: '23 open reports, the oldest waiting 4 days' },
      { id: 'reports-new-accounts', severity: 'warning', tab: 'reports', message: '2 open reports are about accounts that joined this week (1 scored high by the scanner)' },
    ],
  },
}

const quiet: OverviewPreview = {
  summary: {
    ...busy.summary,
    attention: [],
    scanner: { ...busy.summary.scanner, is_scanning: true, week: { checked: 316, actioned: 2, silenced: 2, frozen: 0, suspended: 0 } },
    timeline_scan: { ...busy.summary.timeline_scan!, review_count: 0, week: { posts_seen: 12045, posts_matched: 3, reported: 3, dismissed: 0 } },
    onboarding: { enabled: true, quiet_now: true, enabled_posts: 1, waiting: 1, sent_week: 6 },
  },
  reports: noReports,
}

const fresh: OverviewPreview = {
  summary: {
    attention: [],
    scanner: {
      enabled: false, is_scanning: false, last_run_at: null, interval_minutes: 5, week: quietWeek, monitored: 0,
      recent_signups: [], recent_signup_count: 0, welcome_counts: null, recent_actions: [],
    },
    timeline_scan: { enabled: false, health: 'not_running', blocker: 'off', review_count: 0, week: { posts_seen: 0, posts_matched: 0, reported: 0, dismissed: 0 } },
    onboarding: { enabled: false, quiet_now: false, enabled_posts: 0, waiting: 0, sent_week: 0 },
  },
  reports: noReports,
}

// A plan without timeline scan, onboarding or reports: none of their data comes back.
const basic: OverviewPreview = {
  summary: {
    ...busy.summary,
    attention: busy.summary.attention.filter((a) => a.tab === 'bot_scanner' || a.tab === 'review_log'),
    scanner: {
      ...busy.summary.scanner, welcome_counts: null,
      recent_signups: busy.summary.scanner.recent_signups.map((s) => ({ ...s, welcome: null, welcome_note: null })),
    },
    timeline_scan: null,
    onboarding: null,
  },
  reports: 'locked',
}

export const OVERVIEW_PREVIEWS: Record<string, OverviewPreview> = { busy, quiet, new: fresh, basic }
