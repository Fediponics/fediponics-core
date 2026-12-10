import { cleanHtml } from '../scanner-scoring-account.js'
import { mastodonRequest, RateLimitError } from '../scanner-mastodon.js'
import { matchingGroup, REPORTS_PER_HOUR, type TimelineScanRule } from '../../shared/timeline-scan-rules.js'
import { extractPostFacts, type StreamStatus } from './post-facts.js'
import { accountReportedRecently, addDailyStats, setPostState, upsertPost, type Connection } from '../db/timeline-scan.js'

// Caps reports per instance per hour (see REPORTS_PER_HOUR). The limit is
// read on each report, so one an administrator raises applies at once.
export class ReportBudget {
  private sent: number[] = []
  constructor(private readonly perHour: () => number = () => REPORTS_PER_HOUR, private readonly now = () => Date.now()) {}
  // Whether a report may go now, and the limit that was checked.
  take(): { allowed: boolean; limit: number } {
    const limit = this.perHour()
    const cutoff = this.now() - 3_600_000
    this.sent = this.sent.filter((t) => t > cutoff)
    if (this.sent.length >= limit) return { allowed: false, limit }
    this.sent.push(this.now())
    return { allowed: true, limit }
  }
}

export const RATE_LIMITED_MESSAGE = 'The reporting account hit Mastodon\'s rate limit. Try again in a few minutes.'

// The link to a status: its web page, or its ActivityPub id when it has none.
export function statusUrl(status: StreamStatus): string | null {
  return typeof status.url === 'string' ? status.url : (typeof status.uri === 'string' ? status.uri : null)
}

export interface ReportRequest { account_id: string; status_ids: string[]; comment: string; category: 'spam'; forward: boolean }

export type FileReport = (conn: Connection, body: ReportRequest) => Promise<{ id: string }>

export const fileMastodonReport: FileReport = async (conn, body) => {
  const res = await mastodonRequest(conn.instanceUrl, conn.accessToken, '/api/v1/reports', 'POST', body) as { id?: unknown }
  return { id: String(res.id ?? '') }
}

export function snapshotText(status: StreamStatus): string {
  return [status.spoiler_text ?? '', cleanHtml(status.content)].filter(Boolean).join(' — ')
}

export function cannotReportMessage(conn: Connection): string {
  return `@${conn.username ?? 'the account'}'s token has no permission to file reports. Grant it on the Timeline Scan page.`
}

// The enabled rules a status matches, each with the condition group that matched.
export function matchingRules(rules: TimelineScanRule[], status: StreamStatus): { rule: TimelineScanRule; group: number }[] {
  const facts = extractPostFacts(status)
  return rules.flatMap((rule) => {
    if (!rule.enabled) return []
    const group = matchingGroup(rule.groups, facts)
    return group === -1 ? [] : [{ rule, group }]
  })
}

export function reportErrorMessage(err: unknown): string {
  return err instanceof RateLimitError ? 'Mastodon rate limit reached' : (err instanceof Error ? err.message : String(err)).slice(0, 500)
}

// Checks one status from the stream against the rules and saves it once if
// any match, returning the ids of the rules that matched. A report rule
// matching it for the first time files a report, unless the account was
// reported in the last day; otherwise it waits for review.
export async function processStatus(
  conn: Connection,
  rules: TimelineScanRule[],
  status: StreamStatus,
  opts: { fileReport: FileReport; budget: ReportBudget },
): Promise<string[]> {
  if (!status?.id || typeof status.id !== 'string') return []
  const matched = matchingRules(rules, status)
  if (matched.length === 0) return []

  const accountId = typeof status.account?.id === 'string' ? status.account.id : null
  const post = upsertPost({
    instanceId: conn.instanceId,
    statusId: status.id,
    statusUrl: statusUrl(status),
    accountId,
    accountAcct: typeof status.account?.acct === 'string' ? status.account.acct : null,
    text: snapshotText(status),
  }, matched.map(({ rule, group }) => ({ rule_id: rule.id, rule_name: rule.name, matched_group: group })))
  if (!post) return []

  const reporter = matched.find(({ rule }) => rule.mode === 'report' && post.newRuleIds.includes(rule.id))?.rule
  if (reporter && accountId && (post.state === 'pending' || post.state === 'failed')) {
    await autoReport(conn, post.id, status.id, accountId, reporter, opts)
  }
  return matched.map(({ rule }) => rule.id)
}

async function autoReport(
  conn: Connection, postId: number, statusId: string, accountId: string, rule: TimelineScanRule,
  opts: { fileReport: FileReport; budget: ReportBudget },
): Promise<void> {
  if (accountReportedRecently(conn.instanceId, accountId)) { setPostState(conn.instanceId, postId, { state: 'duplicate' }); return }
  if (!conn.canReport) { setPostState(conn.instanceId, postId, { state: 'failed', error: cannotReportMessage(conn) }); return }
  const budget = opts.budget.take()
  if (!budget.allowed) {
    addDailyStats(conn.instanceId, { report_limit_hits: 1 })
    setPostState(conn.instanceId, postId, { state: 'failed', error: `Hourly report limit (${budget.limit}) reached` })
    return
  }
  try {
    const { id } = await opts.fileReport(conn, {
      account_id: accountId, status_ids: [statusId], comment: rule.report_comment, category: 'spam', forward: rule.forward,
    })
    setPostState(conn.instanceId, postId, { state: 'reported', reportId: id, reportRuleId: rule.id })
  } catch (err) {
    setPostState(conn.instanceId, postId, { state: 'failed', error: reportErrorMessage(err) })
  }
}
