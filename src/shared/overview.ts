// GET /api/overview: everything the Overview page shows that comes from
// Fediponics' own database, in one response (no Mastodon calls).
import type { ScannerAction, ScannerActionEntry } from './scanner-action-types.js'
import type { StreamHealth, TimelineScanBlocker } from './timeline-scan-status.js'

// Dashboard tabs an attention item can link to.
export type OverviewTab = 'bot_scanner' | 'review_log' | 'timeline_scan' | 'onboarding' | 'reports'

export type AttentionSeverity = 'error' | 'warning' | 'info'

export interface AttentionItem {
  // Stable per kind of problem, for React keys and tests.
  id: string
  severity: AttentionSeverity
  message: string
  tab: OverviewTab
}

export interface OverviewWeek {
  checked: number
  actioned: number
  silenced: number
  frozen: number
  suspended: number
}

export interface OverviewSignup {
  account_id: string
  username: string | null
  score: number
  scanned_at: number
  // Onboarding's welcome: null when it has none for this account, or isn't on the plan.
  welcome: 'welcomed' | 'waiting' | null
  // Why a waiting welcome was last held back, when it was.
  welcome_note: string | null
}

export interface OverviewAction {
  id: number
  account_id: string
  username: string | null
  action: ScannerAction
  source: ScannerActionEntry['source']
  actor_username: ScannerActionEntry['actor_username']
  actioned_at: ScannerActionEntry['actioned_at']
}

export interface OverviewScanner {
  enabled: boolean
  is_scanning: boolean
  last_run_at: string | null
  interval_minutes: number
  week: OverviewWeek
  // Accounts in the latest scan snapshot.
  monitored: number
  recent_signups: OverviewSignup[]
  recent_signup_count: number
  // Across all recent sign-ups; null when onboarding isn't on the plan, or is off and never welcomed any of them.
  welcome_counts: { welcomed: number; waiting: number } | null
  recent_actions: OverviewAction[]
}

export interface OverviewTimelineScan {
  enabled: boolean
  health: StreamHealth
  blocker: TimelineScanBlocker | null
  review_count: number
  // Over the last 7 days.
  week: { posts_seen: number; posts_matched: number; reported: number; dismissed: number }
}

export interface OverviewOnboarding {
  enabled: boolean
  quiet_now: boolean
  enabled_posts: number
  // Sign-ups still in the queue.
  waiting: number
  sent_week: number
}

export interface OverviewSummary {
  // Most urgent first.
  attention: AttentionItem[]
  scanner: OverviewScanner
  // null when the instance's plan doesn't include the feature.
  timeline_scan: OverviewTimelineScan | null
  onboarding: OverviewOnboarding | null
}

// GET /api/overview/reports: open reports, from Mastodon with the viewer's token.
export interface OverviewReports {
  // Counted from the newest page of open reports; `more` when there are others past it.
  open: number
  more: boolean
  oldest_open_at: string | null
  by_category: Record<string, number>
  // Filed by people on other servers.
  remote: number
  unassigned: number
  // About accounts that joined in the last 7 days, and how many of those the scanner scored at or above its silence threshold.
  about_new_accounts: number
  about_new_flagged: number
  // Filed by timeline scan's account.
  by_timeline_scan: number
  attention: AttentionItem[]
}

// What GET /api/overview/reports answers: `unavailable` when the viewer's Mastodon role can't see reports.
export type OverviewReportsResponse = OverviewReports | { unavailable: true }

const SEVERITY_ORDER: Record<AttentionSeverity, number> = { error: 0, warning: 1, info: 2 }

export function byUrgency(items: AttentionItem[]): AttentionItem[] {
  return [...items].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
}
