import { Router, Request, Response } from 'express'
import * as Sentry from '@sentry/node'
import { mastodonFetch, RateLimitError } from './scanner-mastodon.js'
import { broadcastState } from './scanner.js'
import {
  signOutTokenIfUnneeded, getOrCreateScannerConfig, getTokensForInstance, tokenKeepersForInstance,
} from './db/index.js'
import type { ActiveSession } from './db/sessions.js'
import { tokenHasScope } from '../shared/scope.js'
import {
  BROAD_RULE_MIN_CHECKED, RAISED_REPORT_LIMITS, RULE_LIMITS, SCAN_SCOPES,
  isValidGroups, matchingGroup, normalizeGroups, regexProblem, reportBlocker, resolveRuleMode,
  type RuleCondition, type RuleMode, type ScanScope,
} from '../shared/timeline-scan-rules.js'
import {
  hasTimelineScanAccess,
  getTimelineScanConfig, setTimelineScanEnabled, setTimelineScanReportLimit, setTimelineScanScope, setTimelineScanEphemeral, setTimelineScanAccount,
  getTimelineScanAccount, isUsableTimelineScanToken, getConnection, listRules, getRule, createRule, updateRule, deleteRule,
  listPosts, countPosts, atMatchLimit, getPost, setPostState, statusReported, accountReportedRecently, clearPosts, upsertPost, TEXT_SNAPSHOT_MAX,
  type RuleInput, type PostEntry, type PostFilter,
} from './db/timeline-scan.js'
import { nowUnix } from './db/time.js'
import {
  RATE_LIMITED_MESSAGE, cannotReportMessage, fileMastodonReport, matchingRules, reportErrorMessage, snapshotText, statusUrl,
} from './timeline-scan/processor.js'
import { extractPostFacts, type StreamStatus } from './timeline-scan/post-facts.js'
import { recordSample, sampleFor } from './timeline-scan/samples.js'
import { syncTimelineScanNow } from './timeline-scan/supervisor.js'

// Timeline scan (plans/TIMELINE_SCAN_PLAN.md). Hidden: an instance without
// access (see hasTimelineScanAccess) gets a 404, as if the routes didn't exist.

const NO_ACCOUNT = 'Choose the account timeline scan runs as first'
const TEST_TIMELINE_PAGES = 10
const TEST_SEARCH_QUERIES = 10
const DRY_RUN_EXAMPLES = 10

function allowed(instanceId: string, res: Response): boolean {
  if (hasTimelineScanAccess(instanceId)) return true
  res.status(404).json({ error: 'Not found' })
  return false
}

// The first pattern condition that won't compile, explained, so the editor can show why.
function patternProblem(groups: unknown): string | null {
  if (!Array.isArray(groups)) return null
  for (const c of groups.flat() as { operator?: unknown; value?: unknown }[]) {
    if ((c?.operator !== 'matches' && c?.operator !== 'not_matches') || typeof c.value !== 'string') continue
    const message = regexProblem(c.value)
    if (message) return `The pattern “${c.value}” can't be used: ${message}`
  }
  return null
}

function parseGroups(raw: unknown): RuleCondition[][] | string {
  const badPattern = patternProblem(raw)
  if (badPattern) return badPattern
  if (!isValidGroups(raw)) {
    return `groups must be 1–${RULE_LIMITS.groups} groups of 1–${RULE_LIMITS.conditionsPerGroup} valid conditions`
  }
  const groups = normalizeGroups(raw)
  if (groups.some((g) => g.some((c) => c.value === ''))) return 'a condition value is empty after normalizing'
  return groups
}

// A moderator saying they checked a broad rule's matches and they're spam (see resolveRuleMode).
const acceptsBroad = (body: unknown) => (body as { accept_broad?: unknown } | undefined)?.accept_broad === true

function parseRuleInput(body: unknown): RuleInput | string {
  const b = (body ?? {}) as Record<string, unknown>
  const name = typeof b.name === 'string' ? b.name.trim() : ''
  if (!name || name.length > RULE_LIMITS.name) return `name is required, up to ${RULE_LIMITS.name} characters`
  const mode = b.mode === 'report' || b.mode === 'review' ? b.mode as RuleMode : null
  if (!mode) return 'mode must be review or report'
  const comment = typeof b.report_comment === 'string' ? b.report_comment.trim() : ''
  if (comment.length > RULE_LIMITS.reportComment) return `report_comment is up to ${RULE_LIMITS.reportComment} characters`
  if (!comment && mode === 'report') return 'A rule that files reports needs a report comment'
  const groups = parseGroups(b.groups)
  if (typeof groups === 'string') return groups
  return { name, report_comment: comment, mode, groups, enabled: b.enabled !== false, forward: b.forward === true }
}

// ── Instance routes, mounted under /api ──
export const timelineScanRouter = Router()

// The chosen account and everything that decides what happens to its token,
// so the page can say which tokens are stored and why.
function accountState(s: ActiveSession) {
  const instanceId = s.instance.id
  const account = getTimelineScanAccount(instanceId)
  const keepers = account.token_id ? tokenKeepersForInstance(instanceId).get(account.token_id) ?? [] : []
  return {
    ...account,
    is_you: account.token_id !== null && account.token_id === s.token.id,
    // Bot scanner's Ephemeral setting deletes every token at sign-out.
    all_tokens_ephemeral: getOrCreateScannerConfig(instanceId).ephemeral_token_mode,
    also_kept_by: keepers.filter((label) => label !== 'Timeline scan'),
    available: getTokensForInstance(instanceId).filter((t) => t.scope).map((t) => ({
      id: t.id, username: t.username, display_name: t.display_name, created_at: t.created_at,
      can_report: tokenHasScope(t.scope, 'write:reports'), is_you: t.id === s.token.id,
    })),
  }
}

const settings = (s: ActiveSession, extra: { removed_token?: string | null } = {}) => ({
  config: getTimelineScanConfig(s.instance.id), account: accountState(s),
  can_raise_report_limit: s.token.is_instance_admin === 1, ...extra,
})

// Why getConnection found nothing to run as.
function noConnectionMessage(instanceId: string): string {
  const account = getTimelineScanAccount(instanceId)
  if (!account.token_id) return NO_ACCOUNT
  return `@${account.username ?? 'the account'} isn't signed in, and timeline scan's token storage is Ephemeral, so it can't run until they sign in.`
}

// Lets go of a token timeline scan used; returns its username if that deleted it.
function release(instanceId: string, tokenId: string | null, username: string | null): string | null {
  return tokenId && signOutTokenIfUnneeded(instanceId, tokenId) ? username ?? 'the account' : null
}

timelineScanRouter.get('/timeline-scan', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  res.json({
    ...settings(s), rules: listRules(s.instance.id), limits: RULE_LIMITS,
    review_count: countPosts(s.instance.id, 'review'),
    at_match_limit: atMatchLimit(s.instance.id),
  })
})

// Posts waiting for review, for the sidebar badge.
timelineScanRouter.get('/timeline-scan/review-count', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  res.json({ count: countPosts(s.instance.id, 'review') })
})

timelineScanRouter.put('/timeline-scan/enabled', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled
  if (typeof enabled !== 'boolean') { res.status(400).json({ error: 'enabled must be a boolean' }); return }
  if (enabled && !getTimelineScanAccount(s.instance.id).token_id) { res.status(409).json({ error: NO_ACCOUNT }); return }
  setTimelineScanEnabled(s.instance.id, enabled, s.token.app_user_id)
  broadcastState(s.instance.id)
  res.json(settings(s))
})

// Raises the hourly report limit for a while, or puts it back (limit null).
// Instance administrators only: it lets more reports reach their moderators.
timelineScanRouter.put('/timeline-scan/report-limit', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  if (s.token.is_instance_admin !== 1) { res.status(403).json({ error: 'Only an instance administrator can change the report limit' }); return }
  const limit = (req.body as { limit?: unknown } | undefined)?.limit
  if (limit !== null && !(RAISED_REPORT_LIMITS as readonly unknown[]).includes(limit)) {
    res.status(400).json({ error: `limit must be one of ${RAISED_REPORT_LIMITS.join(', ')}, or null` }); return
  }
  setTimelineScanReportLimit(s.instance.id, limit as number | null, s.token.app_user_id)
  res.json(settings(s))
})

timelineScanRouter.put('/timeline-scan/scope', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const scope = (req.body as { scope?: unknown } | undefined)?.scope
  if (!(SCAN_SCOPES as readonly unknown[]).includes(scope)) { res.status(400).json({ error: `scope must be one of ${SCAN_SCOPES.join(', ')}` }); return }
  const stoppedReporting = setTimelineScanScope(s.instance.id, scope as ScanScope)
  // So the old stream stops reporting with the rules' old modes now.
  syncTimelineScanNow()
  res.json({ ...settings(s), stopped_reporting: stoppedReporting })
})

// Chooses the sign-in token timeline scan runs as, or none. The token it
// stops using is deleted if nothing else keeps it and nobody is signed in with it.
timelineScanRouter.put('/timeline-scan/account', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const tokenId = (req.body as { token_id?: unknown } | undefined)?.token_id
  if (tokenId !== null && (typeof tokenId !== 'string' || !isUsableTimelineScanToken(s.instance.id, tokenId))) {
    res.status(400).json({ error: 'token_id must be one of this instance\'s signed-in accounts, or null' }); return
  }
  const before = getTimelineScanAccount(s.instance.id)
  const previous = setTimelineScanAccount(s.instance.id, tokenId)
  const removed = release(s.instance.id, previous, before.username)
  // What counts as kept changed: update every open Sign out tooltip.
  broadcastState(s.instance.id)
  res.json(settings(s, { removed_token: removed }))
})

// Timeline scan's own ephemeral mode: sign-out deletes its token unless
// another feature keeps it. Turning it on deletes the token now if nobody is signed in with it.
timelineScanRouter.put('/timeline-scan/ephemeral', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const on = (req.body as { on?: unknown } | undefined)?.on
  if (typeof on !== 'boolean') { res.status(400).json({ error: 'on must be a boolean' }); return }
  setTimelineScanEphemeral(s.instance.id, on)
  const account = getTimelineScanAccount(s.instance.id)
  const removed = on ? release(s.instance.id, account.token_id, account.username) : null
  broadcastState(s.instance.id)
  res.json(settings(s, { removed_token: removed }))
})

timelineScanRouter.post('/timeline-scan/rules', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  if (listRules(s.instance.id).length >= 50) { res.status(400).json({ error: 'At most 50 rules' }); return }
  const input = parseRuleInput(req.body)
  if (typeof input === 'string') { res.status(400).json({ error: input }); return }
  const sample = sampleFor(s.instance.id, getTimelineScanConfig(s.instance.id).scope, input.groups)
  const decision = resolveRuleMode(null, input, sample, acceptsBroad(req.body))
  if (input.mode === 'report' && decision.blocker) { res.status(400).json({ error: decision.blocker }); return }
  const id = createRule(s.instance.id, input, s.token.app_user_id, decision.counts)
  syncTimelineScanNow()
  res.status(201).json(getRule(s.instance.id, id))
})

timelineScanRouter.put('/timeline-scan/rules/:id', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const input = parseRuleInput(req.body)
  if (typeof input === 'string') { res.status(400).json({ error: input }); return }
  // The version the client edited, so a save in between is a conflict rather than overwritten.
  const expected = (req.body as { updated_at?: unknown }).updated_at
  const sample = sampleFor(s.instance.id, getTimelineScanConfig(s.instance.id).scope, input.groups)
  const result = updateRule(s.instance.id, String(req.params.id), input, {
    expectedUpdatedAt: typeof expected === 'number' ? expected : null, sample, acceptBroad: acceptsBroad(req.body),
  })
  if (!result) { res.status(404).json({ error: 'Rule not found' }); return }
  if ('error' in result) { res.status(result.conflict ? 409 : 400).json({ error: result.error }); return }
  // So a rule that stopped reporting stops now, not at the next sync.
  syncTimelineScanNow()
  res.json({ ...result.rule, back_to_review: result.backToReview })
})

timelineScanRouter.delete('/timeline-scan/rules/:id', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  if (!deleteRule(s.instance.id, String(req.params.id))) { res.status(404).json({ error: 'Rule not found' }); return }
  syncTimelineScanNow()
  res.json({ ok: true })
})

const POST_FILTERS: readonly PostFilter[] = ['review', 'reported', 'dismissed', 'all']

// The stored matches. Test runs store none (see /timeline-scan/test).
timelineScanRouter.get('/timeline-scan/posts', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const filter = (POST_FILTERS as readonly unknown[]).includes(req.query.filter) ? req.query.filter as PostFilter : 'all'
  res.json(listPosts(s.instance.id, { filter, limit: Number(req.query.limit) || undefined }))
})

// A post still waiting for a decision; sends the error and returns null otherwise.
function undecidedPost(instanceId: string, id: number, res: Response): PostEntry | null {
  const post = getPost(instanceId, id)
  if (!post) { res.status(404).json({ error: 'Post not found' }); return null }
  if (post.state !== 'pending' && post.state !== 'failed') {
    const by = post.decided_by_label ? ` by ${post.decided_by_label}` : ''
    res.status(409).json({ error: post.state === 'dismissed' ? `This post was already dismissed${by}` : `This post was already reported${by}` })
    return null
  }
  return post
}

// Statuses being reported by hand, from Review or a test run, so the two can't report one at once.
const reporting = new Set<string>()
const reportingKey = (instanceId: string, statusId: string) => `${instanceId}:${statusId}`

// Settings for a report on a post matching these rules: from the first one
// that's switched on, or the first at all if none is.
function reportingRule<R extends { enabled: boolean }>(matched: R[]): R | undefined {
  return matched.find((r) => r.enabled) ?? matched[0]
}

// Checks again just before filing: the stream or another moderator may have
// reported the post or its account while this request waited on Mastodon.
function alreadyReported(instanceId: string, statusId: string, accountId: string): string | null {
  if (statusReported(instanceId, statusId)) return 'This post has already been reported'
  if (accountReportedRecently(instanceId, accountId)) return 'This account was already reported in the last 24 hours. Report it from Mastodon if you need to.'
  return null
}

// A report comment from the body: undefined for the rule's own, null (and a 400 sent) if it's unusable.
function reportComment(body: unknown, res: Response): string | undefined | null {
  const given = (body as { comment?: unknown } | undefined)?.comment
  if (given === undefined) return undefined
  if (typeof given !== 'string' || !given.trim() || given.trim().length > RULE_LIMITS.reportComment) {
    res.status(400).json({ error: `The comment is required, up to ${RULE_LIMITS.reportComment} characters` })
    return null
  }
  return given.trim()
}

// Files the report for a test match. Test matches aren't stored, so the post is
// read from Mastodon again and must still match a rule; once reported it's
// saved with the live matches, as the record of the report and for the
// 24-hour check, and the stream won't take it for a new match.
timelineScanRouter.post('/timeline-scan/test/report', async (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const given = reportComment(req.body, res)
  if (given === null) return
  const statusId = (req.body as { status_id?: unknown } | undefined)?.status_id
  if (typeof statusId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(statusId)) { res.status(400).json({ error: 'status_id is required' }); return }
  if (statusReported(s.instance.id, statusId)) { res.status(409).json({ error: 'This post has already been reported' }); return }
  const conn = getConnection(s.instance.id)
  if (!conn) { res.status(409).json({ error: noConnectionMessage(s.instance.id) }); return }
  if (!conn.canReport) { res.status(409).json({ error: cannotReportMessage(conn) }); return }
  const key = reportingKey(s.instance.id, statusId)
  if (reporting.has(key)) { res.status(409).json({ error: 'This post is already being reported' }); return }
  reporting.add(key)
  try {
    let st: StreamStatus
    try {
      st = (await mastodonFetch(conn.instanceUrl, conn.accessToken, `/api/v1/statuses/${statusId}`)).data as StreamStatus
    } catch (err) {
      if (err instanceof RateLimitError) { res.status(429).json({ error: RATE_LIMITED_MESSAGE }); return }
      res.status(409).json({ error: 'The post couldn\'t be read from Mastodon. It may have been deleted.' }); return
    }
    // Only what a test run could have found: the id comes from the page, and
    // the account may also see followers-only posts and DMs.
    if (!publicInScope(st, getTimelineScanConfig(s.instance.id).scope)) {
      res.status(409).json({ error: 'Only public posts from the accounts timeline scan checks can be reported here' }); return
    }
    // A test run checks every rule, switched on or not, so this does too.
    const rules = listRules(s.instance.id)
    const matches = matchingRules(rules.map((r) => ({ ...r, enabled: true })), st)
    const accountId = typeof st.account?.id === 'string' ? st.account.id : null
    if (matches.length === 0) { res.status(409).json({ error: 'The post no longer matches any rule. It may have been edited.' }); return }
    if (!accountId) { res.status(409).json({ error: 'The post has no account to report' }); return }
    const reported = alreadyReported(s.instance.id, statusId, accountId)
    if (reported) { res.status(409).json({ error: reported }); return }
    const rule = reportingRule(rules.filter((r) => matches.some((m) => m.rule.id === r.id)))!
    let reportId: string
    try {
      reportId = (await fileMastodonReport(conn, {
        account_id: accountId, status_ids: [statusId], comment: given ?? (rule.report_comment || `auto-report: ${rule.name}`),
        category: 'spam', forward: rule.forward,
      })).id
    } catch (err) {
      res.status(err instanceof RateLimitError ? 429 : 502).json({ error: `Mastodon didn't accept the report: ${reportErrorMessage(err)}` }); return
    }
    // The stream never saw it, so it's neither a match nor a report in the day's totals.
    const post = upsertPost({
      instanceId: s.instance.id, statusId, statusUrl: statusUrl(st), accountId, accountAcct: typeof st.account?.acct === 'string' ? st.account.acct : null, text: snapshotText(st),
    }, matches.map(({ rule: r, group }) => ({ rule_id: r.id, rule_name: r.name, matched_group: group })), { countMatch: false })
    if (!post) { res.status(404).json({ error: 'Not found' }); return }
    setPostState(s.instance.id, post.id, { state: 'reported', reportId, decidedBy: s.token.app_user_id ?? null }, { countInTotals: false })
    res.json(getPost(s.instance.id, post.id))
  } finally {
    reporting.delete(key)
  }
})

// Files the report for a post by hand. Uses the forwarding of the first rule
// it matched that's switched on, and that rule's comment unless the body gives one.
timelineScanRouter.post('/timeline-scan/posts/:id/report', async (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const given = reportComment(req.body, res)
  if (given === null) return
  const post = undecidedPost(s.instance.id, Number(req.params.id), res)
  if (!post) return
  if (post.status_deleted_at) { res.status(409).json({ error: 'The post was deleted, so there is nothing to report' }); return }
  if (!post.account_id) { res.status(409).json({ error: 'The post has no account to report' }); return }
  if (statusReported(s.instance.id, post.status_id)) { res.status(409).json({ error: 'This post has already been reported' }); return }
  if (accountReportedRecently(s.instance.id, post.account_id)) {
    res.status(409).json({ error: 'This account was already reported in the last 24 hours. Dismiss this post, or report it from Mastodon.' }); return
  }
  const conn = getConnection(s.instance.id)
  if (!conn) { res.status(409).json({ error: noConnectionMessage(s.instance.id) }); return }
  if (!conn.canReport) { res.status(409).json({ error: cannotReportMessage(conn) }); return }
  const key = reportingKey(s.instance.id, post.status_id)
  if (reporting.has(key)) { res.status(409).json({ error: 'This post is already being reported' }); return }

  const rules = listRules(s.instance.id)
  const rule = reportingRule(post.rules.flatMap((m) => rules.filter((r) => r.id === m.rule_id)))
  reporting.add(key)
  try {
    const { id } = await fileMastodonReport(conn, {
      account_id: post.account_id,
      status_ids: [post.status_id],
      comment: given ?? (rule?.report_comment || `auto-report: ${post.rules[0]?.rule_name ?? 'timeline scan'}`),
      category: 'spam',
      forward: rule?.forward ?? false,
    })
    setPostState(s.instance.id, post.id, { state: 'reported', reportId: id, decidedBy: s.token.app_user_id ?? null })
    res.json(getPost(s.instance.id, post.id))
  } catch (err) {
    const message = reportErrorMessage(err)
    setPostState(s.instance.id, post.id, { state: 'failed', error: message })
    res.status(err instanceof RateLimitError ? 429 : 502).json({ error: `Mastodon didn't accept the report: ${message}` })
  } finally {
    reporting.delete(key)
  }
})

// Not spam: the post leaves the queue and its text is removed.
timelineScanRouter.post('/timeline-scan/posts/:id/dismiss', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const post = undecidedPost(s.instance.id, Number(req.params.id), res)
  if (!post) return
  if (reporting.has(reportingKey(s.instance.id, post.status_id))) { res.status(409).json({ error: 'This post is being reported' }); return }
  setPostState(s.instance.id, post.id, { state: 'dismissed', decidedBy: s.token.app_user_id ?? null })
  res.json(getPost(s.instance.id, post.id))
})

// Keeps reported posts.
timelineScanRouter.delete('/timeline-scan/posts', (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  clearPosts(s.instance.id)
  res.json({ ok: true })
})

const TIMELINE_SCOPE_PARAM: Record<ScanScope, string> = { remote: 'remote=true&', local: 'local=true&', all: '' }

// What the stream would have carried. Search, or reading a post by id, can
// return any post the account sees, from anywhere; a local account's acct has no domain.
function publicInScope(status: StreamStatus, scope: ScanScope): boolean {
  if (status.visibility !== 'public') return false
  if (scope === 'all') return true
  return (status.account?.acct ?? '').includes('@') === (scope === 'remote')
}

// Phrases worth searching for: the text a rule requires.
function searchPhrases(groups: RuleCondition[][]): string[] {
  return groups.flatMap((g) => g.filter((c) => c.field === 'text' && c.operator === 'contains').map((c) => String(c.value)))
}

const testRunning = new Set<string>()

// The latest BROAD_RULE_MIN_CHECKED public posts in scope, newest first, or as
// many as there are. Pages can come back short (filtered accounts), so it reads
// on until it has enough, up to TEST_TIMELINE_PAGES pages of 40.
async function recentPublicPosts(conn: NonNullable<ReturnType<typeof getConnection>>, scope: ScanScope): Promise<Map<string, StreamStatus>> {
  const statuses = new Map<string, StreamStatus>()
  let path: string | null = `/api/v1/timelines/public?${TIMELINE_SCOPE_PARAM[scope]}limit=40`
  for (let page = 0; page < TEST_TIMELINE_PAGES && path && statuses.size < BROAD_RULE_MIN_CHECKED; page++) {
    const { data, next }: { data: unknown; next: string | null } = await mastodonFetch(conn.instanceUrl, conn.accessToken, path)
    for (const st of Array.isArray(data) ? data as StreamStatus[] : []) {
      if (statuses.size < BROAD_RULE_MIN_CHECKED) statuses.set(st.id, st)
    }
    path = next
  }
  return statuses
}

function readFailure(res: Response, err: unknown, what: string): void {
  if (err instanceof RateLimitError) { res.status(429).json({ error: RATE_LIMITED_MESSAGE }); return }
  console.error(`[timeline-scan] ${what} failed:`, err)
  Sentry.captureException(err)
  res.status(502).json({ error: `The ${what} failed while reading from Mastodon` })
}

// Checks a rule's conditions, saved or not, against the latest public posts in
// scope, and keeps the result for an hour: saving those conditions starts the
// rule's counts from it, so it can report without waiting for live posts.
// Stores no posts and never reports.
timelineScanRouter.post('/timeline-scan/dry-run', async (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const conn = getConnection(s.instance.id)
  if (!conn) { res.status(409).json({ error: noConnectionMessage(s.instance.id) }); return }
  const groups = parseGroups((req.body as { groups?: unknown } | undefined)?.groups)
  if (typeof groups === 'string') { res.status(400).json({ error: groups }); return }
  if (testRunning.has(s.instance.id)) { res.status(409).json({ error: 'A test is already running' }); return }
  testRunning.add(s.instance.id)
  const { scope } = getTimelineScanConfig(s.instance.id)
  try {
    const statuses = [...(await recentPublicPosts(conn, scope)).values()]
    const matched = statuses.filter((st) => matchingGroup(groups, extractPostFacts(st)) !== -1)
    const stats = { posts_checked: statuses.length, posts_matched: matched.length }
    recordSample(s.instance.id, scope, groups, stats)
    // A few of the matches, so a moderator can see what a large share is made of.
    const examples = matched.slice(0, DRY_RUN_EXAMPLES).map((st) => ({
      acct: st.account?.acct ?? null, url: statusUrl(st), text: snapshotText(st).slice(0, 500),
    }))
    res.json({ ...stats, blocker: reportBlocker(stats), examples })
  } catch (err) {
    readFailure(res, err, 'dry run')
  } finally {
    testRunning.delete(s.instance.id)
  }
})

// A test match, shaped like a stored post for the page's list but never saved.
// Its id is negative, as it has no row.
function testMatch(instanceId: string, st: StreamStatus, matches: ReturnType<typeof matchingRules>, n: number) {
  const created = st.created_at ? Math.floor(Date.parse(st.created_at) / 1000) : NaN
  return {
    id: -(n + 1), source: 'test' as const, status_id: st.id,
    status_url: statusUrl(st),
    account_acct: typeof st.account?.acct === 'string' ? st.account.acct : null,
    text_snapshot: snapshotText(st).slice(0, TEXT_SNAPSHOT_MAX),
    state: statusReported(instanceId, st.id) ? 'reported' as const : 'pending' as const,
    report_rule_id: null, error: null, decided_by_label: null, decided_at: null, status_deleted_at: null, edited_at: null,
    created_at: Number.isFinite(created) ? created : nowUnix(),
    rules: matches.map(({ rule, group }) => ({ rule_id: rule.id, rule_name: rule.name, matched_group: group })),
  }
}

// Checks the rules against recent public posts in scope, or against Mastodon
// search results for the phrases they look for. Never reports, and stores nothing.
timelineScanRouter.post('/timeline-scan/test', async (req: Request, res: Response) => {
  const s = req.session!
  if (!allowed(s.instance.id, res)) return
  const conn = getConnection(s.instance.id)
  if (!conn) { res.status(409).json({ error: noConnectionMessage(s.instance.id) }); return }
  const mode = (req.body as { mode?: unknown } | undefined)?.mode === 'search' ? 'search' : 'timeline'
  const rules = listRules(s.instance.id).map((r) => ({ ...r, enabled: true }))
  if (rules.length === 0) { res.status(400).json({ error: 'Add a rule first' }); return }
  if (testRunning.has(s.instance.id)) { res.status(409).json({ error: 'A test is already running' }); return }
  testRunning.add(s.instance.id)
  const { scope } = getTimelineScanConfig(s.instance.id)
  try {
    const statuses = new Map<string, StreamStatus>()
    let note: string | null = null
    if (mode === 'timeline') {
      for (const [id, st] of await recentPublicPosts(conn, scope)) statuses.set(id, st)
    } else {
      const phrases = [...new Set(rules.flatMap((r) => searchPhrases(r.groups)))].slice(0, TEST_SEARCH_QUERIES)
      if (phrases.length === 0) note = 'None of the rules require any text, so there was nothing to search for.'
      for (const q of phrases) {
        const { data } = await mastodonFetch(conn.instanceUrl, conn.accessToken,
          `/api/v2/search?type=statuses&resolve=false&limit=40&q=${encodeURIComponent(`"${q}"`)}`)
        for (const st of (data as { statuses?: StreamStatus[] }).statuses ?? []) {
          if (publicInScope(st, scope)) statuses.set(st.id, st)
        }
      }
      if (phrases.length > 0 && statuses.size === 0) {
        note = 'Search found no posts. Full-text search may be off on this instance, or no searchable post contains these phrases.'
      }
    }
    // Nothing is stored: the matches go back to the page, which keeps them until
    // the next test. Reporting one (below) is what saves it.
    const posts = [...statuses.values()].flatMap((st, n) => {
      const matches = typeof st.id === 'string' ? matchingRules(rules, st) : []
      return matches.length === 0 ? [] : [testMatch(s.instance.id, st, matches, n)]
    })
    res.json({ mode, checked: statuses.size, matched: posts.length, note, posts })
  } catch (err) {
    readFailure(res, err, 'test run')
  } finally {
    testRunning.delete(s.instance.id)
  }
})
