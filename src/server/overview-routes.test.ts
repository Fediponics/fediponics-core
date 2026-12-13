import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

type Handler = (url: string) => Response | undefined
let mastodon: Handler = () => undefined
const instanceFetchSpy = vi.fn(async (url: string) => mastodon(url) ?? new Response('{}', { status: 404 }))
vi.mock('./ssrf.js', async () => ({
  ...await vi.importActual<object>('./ssrf.js'),
  instanceFetch: (url: string) => instanceFetchSpy(url),
}))
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const app = buildTestApp({ multiTenant: true })
  const core = await import('./db/index.js')
  const timeline = await import('./db/timeline-scan.js')
  const { getState } = await import('./scanner-state.js')
  const { setEntitlementsHook } = await import('./entitlements-hooks.js')
  return { app, seedSession, core, timeline, getState, setEntitlementsHook }
}
type Env = Awaited<ReturnType<typeof loadApp>>

describe('GET /api/overview', () => {
  let env: Env
  let user: Awaited<ReturnType<Env['seedSession']>>
  const overview = async () => {
    const res = await request(env.app).get('/api/overview').set('Cookie', user.cookie)
    expect(res.status).toBe(200)
    return res.body
  }
  const ids = (body: { attention: { id: string }[] }) => body.attention.map((a) => a.id)

  beforeEach(async () => {
    env = await loadApp()
    user = await env.seedSession({ instanceUrl: 'https://a.social' })
  })

  it('summarises a fresh instance with nothing needing attention', async () => {
    const body = await overview()
    expect(body.attention).toEqual([])
    expect(body.scanner).toMatchObject({ enabled: false, monitored: 0, recent_signups: [], recent_actions: [] })
    expect(body.timeline_scan).toMatchObject({ enabled: false, blocker: 'off', review_count: 0 })
    expect(body.onboarding).toMatchObject({ enabled: false, waiting: 0, sent_week: 0 })
  })

  it('lists problems most urgent first, each linking to its tab', async () => {
    env.timeline.addDailyStats(user.instanceId, { report_limit_hits: 2 })
    env.timeline.setTimelineScanEnabled(user.instanceId, true, null)
    env.getState(user.instanceId).lastRunError = 'Mastodon API timed out'

    const body = await overview()
    expect(body.attention.map((a: { severity: string }) => a.severity)).toEqual(['error', 'error', 'warning'])
    expect(body.attention).toEqual(expect.arrayContaining([
      { id: 'scanner-run-error', severity: 'error', tab: 'bot_scanner', message: 'The last scan failed: Mastodon API timed out' },
      { id: 'timeline-no-account', severity: 'error', tab: 'timeline_scan', message: 'Timeline scan is on but has no account to run as' },
      {
        id: 'timeline-report-limit', severity: 'warning', tab: 'timeline_scan',
        message: 'Timeline scan reached its hourly report limit 2 times this week',
      },
    ]))
  })

  describe("why timeline scan isn't running", () => {
    const now = () => Math.floor(Date.now() / 1000)
    const setConfig = (sql: string, ...args: unknown[]) =>
      env.core.default.prepare(`UPDATE timeline_scan_config SET ${sql} WHERE instance_id = ?`).run(...args, user.instanceId)
    const timelineItem = async () => (await overview()).attention.find((a: { tab: string }) => a.tab === 'timeline_scan')

    // Switched on and chosen to run as the signed-in moderator's token.
    const runAsUser = () => {
      env.core.default.prepare("UPDATE tokens SET username = 'alice', scope = 'read write' WHERE id = ?").run(user.tokenId)
      env.timeline.setTimelineScanAccount(user.instanceId, user.tokenId)
      env.timeline.setTimelineScanEnabled(user.instanceId, true, null)
    }

    it('says it is waiting for the chosen account to sign in once they sign out, in either storage mode', async () => {
      runAsUser()
      const bob = globalThis.crypto.randomUUID()
      env.core.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'x', 'Bearer', 'read write', 'bob')")
        .run(bob, user.instanceId)
      env.timeline.setTimelineScanAccount(user.instanceId, bob)
      env.timeline.setTimelineScanEnabled(user.instanceId, true, null)
      env.core.signOutToken(bob)
      const waiting = {
        id: 'timeline-not-signed-in', severity: 'warning', tab: 'timeline_scan', message: 'Timeline scan is waiting for @bob to sign in to Fediponics',
      }
      expect(await timelineItem()).toEqual(waiting)
      env.core.updateScannerConfig(user.instanceId, { ephemeral_token_mode: true })
      expect(await timelineItem()).toEqual(waiting)
    })

    it("passes on the stream's error", async () => {
      runAsUser()
      setConfig("stream_status = 'error', stream_error = 'Unauthorized', stream_heartbeat_at = ?", now())
      const body = await overview()
      expect(body.timeline_scan.health).toBe('error')
      expect(body.attention).toContainEqual({
        id: 'timeline-stream-error', severity: 'warning', tab: 'timeline_scan', message: "Timeline scan's stream has an error: Unauthorized",
      })
    })

    it('says it is not connected when nothing has checked in for a while', async () => {
      runAsUser()
      setConfig('enabled_at = ?, stream_heartbeat_at = NULL', now() - 3600)
      const body = await overview()
      expect(body.timeline_scan.health).toBe('stale')
      expect(body.attention).toContainEqual({
        id: 'timeline-not-connected', severity: 'warning', tab: 'timeline_scan', message: "Timeline scan isn't connected to your server's stream",
      })
    })
  })

  it("flags onboarding that is on with no account to post from, or held back by the API budget", async () => {
    // An instance nobody is signed in to, so it has no token to post with.
    const instanceId = globalThis.crypto.randomUUID()
    env.core.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'https://tokenless.example', 'cid', 'csec')
    await env.core.setOnboardingEnabled(instanceId, true)
    await env.core.setOnboardingBudgetWarning(instanceId, 'only 20 API requests left this window')
    const { buildOverview } = await import('./overview-routes.js')
    const items = (await buildOverview(instanceId)).attention.filter((a) => a.tab === 'onboarding')
    expect(items.map((a) => [a.id, a.severity])).toEqual([
      ['onboarding-no-account', 'error'], ['onboarding-budget-warning', 'warning'], ['onboarding-no-posts', 'warning'],
    ])
    expect(items[1].message).toBe('Welcome posts are being held back: only 20 API requests left this window')
  })

  it("says onboarding's chosen account is signed out, rather than that it has none", async () => {
    const instanceId = globalThis.crypto.randomUUID()
    env.core.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'https://signed-out.example', 'cid', 'csec')
    const bot = globalThis.crypto.randomUUID()
    env.core.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'x', 'Bearer', 'write:statuses', 'bot')")
      .run(bot, instanceId)
    await env.core.setOnboardingPreferredToken(instanceId, bot)
    await env.core.setOnboardingEnabled(instanceId, true)
    env.core.signOutToken(bot)
    const { buildOverview } = await import('./overview-routes.js')
    // A warning, as timeline scan's is: it recovers on its own.
    expect((await buildOverview(instanceId)).attention.find((a) => a.tab === 'onboarding')).toEqual({
      id: 'onboarding-not-signed-in', severity: 'warning', tab: 'onboarding',
      message: "Onboarding's account @bot is signed out. It resumes when they sign in to Fediponics again, or you choose another account.",
    })
    // In Ephemeral mode the API caller sends, so a signed-out chosen account is normal.
    env.core.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    expect((await buildOverview(instanceId)).attention.find((a) => a.id === 'onboarding-not-signed-in' || a.id === 'onboarding-no-account')).toBeUndefined()
  })

  it("adds up timeline scan's week", async () => {
    env.timeline.addDailyStats(user.instanceId, { posts_seen: 120, posts_matched: 4, reports_auto: 2, reports_manual: 1, dismissed: 1 })
    expect((await overview()).timeline_scan.week).toEqual({ posts_seen: 120, posts_matched: 4, reported: 3, dismissed: 1 })
  })

  it('flags onboarding that is on but has nothing to send, or keeps failing', async () => {
    await env.core.setOnboardingPreferredToken(user.instanceId, user.tokenId)
    await env.core.setOnboardingEnabled(user.instanceId, true)
    await env.core.setOnboardingLastSendWarning(user.instanceId, 'the account lacks write:statuses')

    const body = await overview()
    expect(ids(body)).toEqual(['onboarding-send-warning', 'onboarding-no-posts'])
    expect(body.attention[0].message).toBe('Welcome posts are failing: the account lacks write:statuses')
    expect(body.onboarding).toMatchObject({ enabled: true, enabled_posts: 0 })
  })

  it("leaves out features the plan doesn't include, and their problems", async () => {
    const all = {
      scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true,
      externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true,
    }
    env.setEntitlementsHook(() => ({ ...all, onboardingEnabled: false, timelineScanEnabled: false }))
    env.timeline.setTimelineScanEnabled(user.instanceId, true, null)
    await env.core.setOnboardingEnabled(user.instanceId, true)

    const body = await overview()
    expect(body.timeline_scan).toBeNull()
    expect(body.onboarding).toBeNull()
    expect(body.attention).toEqual([])
    env.setEntitlementsHook(null)
  })

  it("shows only the signed-in instance's data", async () => {
    const other = await env.seedSession({ instanceUrl: 'https://b.social' })
    env.timeline.addDailyStats(other.instanceId, { posts_seen: 50 })
    expect((await overview()).timeline_scan.week.posts_seen).toBe(0)
  })

  describe('welcome status on recent sign-ups', () => {
    const signup = (accountId: string) => env.core.upsertAccountScanResult({
      instanceId: user.instanceId, accountId, scanRunId: 1, username: accountId, score: 5, rawScore: 5, reasons: [],
      predictedAction: 'none', didAction: false, inviteRequest: null, dns: null,
      accountStatus: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
    })
    const queue = (accountId: string) => env.core.enqueueOnboardingSignup(user.instanceId, {
      accountId, accountUsername: accountId, accountCreatedAt: Math.floor(Date.now() / 1000), discoveredVia: 'webhook',
    })
    const welcome = (accountId: string, postId: number) => {
      const sendId = env.core.claimOnboardingSend(postId, user.instanceId, accountId, accountId, {
        delayMinutes: 0, conditionMatch: 'all', conditions: [], targetLocale: null, excludedLocales: [],
      })!
      env.core.setOnboardingSendStatusId(sendId, `status-${accountId}`, Math.floor(Date.now() / 1000), null)
    }

    it('marks each sign-up welcomed or waiting, and counts them', async () => {
      await env.core.setOnboardingEnabled(user.instanceId, true)
      const post = env.core.createOnboardingPost(user.instanceId, { template: 'Welcome!', visibility: 'direct', delayMinutes: 0, enabled: true })
      for (const id of ['a1', 'a2', 'a3']) await signup(id)
      welcome('a1', post.id)
      queue('a2')
      env.core.setSignupSkipReason(env.core.getSignupQueueForInstance(user.instanceId)[0].id, user.instanceId, 'quiet hours')

      const { scanner, onboarding } = await overview()
      expect(scanner.welcome_counts).toEqual({ welcomed: 1, waiting: 1 })
      const byId = Object.fromEntries(scanner.recent_signups.map((s: { account_id: string }) => [s.account_id, s]))
      expect(byId.a1).toMatchObject({ welcome: 'welcomed', welcome_note: null })
      expect(byId.a2).toMatchObject({ welcome: 'waiting', welcome_note: 'quiet hours' })
      expect(byId.a3).toMatchObject({ welcome: null })
      expect(onboarding).toMatchObject({ sent_week: 1, waiting: 1 })
    })

    it('says nothing about welcomes while onboarding is off and never welcomed anyone', async () => {
      await signup('a1')
      expect((await overview()).scanner.welcome_counts).toBeNull()
    })
  })
})

const DAY = 86_400_000
const NOW = Date.parse('2026-12-10T12:00:00Z')
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()

function report(id: string, over: {
  category?: string; createdAgo?: number; reporterDomain?: string | null; reporter?: string
  targetId?: string; targetDomain?: string | null; targetJoinedAgo?: number; assigned?: boolean
} = {}) {
  return {
    id, category: over.category ?? 'spam', created_at: iso(over.createdAgo ?? DAY),
    account: { username: over.reporter ?? 'reporter', domain: over.reporterDomain ?? null },
    target_account: { id: over.targetId ?? `t${id}`, domain: over.targetDomain ?? null, created_at: iso(over.targetJoinedAgo ?? 100 * DAY) },
    assigned_account: over.assigned ? { id: 'mod' } : null,
  }
}

describe('summarizeReports', () => {
  async function summarize(...args: Parameters<typeof import('./overview-routes.js')['summarizeReports']>) {
    const { summarizeReports } = await import('./overview-routes.js')
    return summarizeReports(...args)
  }
  const ctx = { scores: new Map<string, number>(), flagAt: 70, timelineScanUsername: 'scanbot', now: NOW }

  it('counts open reports by category, origin, assignment and who filed them', async () => {
    const s = await summarize([
      report('3', { category: 'spam', reporter: 'scanbot' }),
      report('2', { category: 'spam', reporterDomain: 'other.example', assigned: true }),
      report('1', { category: 'violation', reporter: 'scanbot', reporterDomain: 'other.example' }),
    ], false, null, ctx)
    expect(s).toMatchObject({ open: 3, more: false, by_category: { spam: 2, violation: 1 }, remote: 2, unassigned: 2, by_timeline_scan: 1 })
  })

  it('reports the oldest open report, which may be past the page', async () => {
    const oldest = report('0', { createdAgo: 5 * DAY })
    const s = await summarize([report('9', { createdAgo: 2 * 3_600_000 })], true, oldest, ctx)
    expect(s.oldest_open_at).toBe(oldest.created_at)
    expect(s.attention[0]).toEqual({
      id: 'reports-open', severity: 'warning', tab: 'reports', message: '1+ open reports, the oldest waiting 5 days',
    })
  })

  it('is only something to do, not a warning, while the oldest is under 3 days old', async () => {
    const s = await summarize([report('2', { createdAgo: 3_600_000 }), report('1', { createdAgo: 30 * 3_600_000 })], false, null, ctx)
    expect(s.attention).toEqual([{ id: 'reports-open', severity: 'info', tab: 'reports', message: '2 open reports, the oldest waiting 30 hours' }])
  })

  it('flags reports about local accounts that joined this week, and which the scanner scored high', async () => {
    const s = await summarize([
      report('3', { targetId: 'new1', targetJoinedAgo: 2 * DAY }),
      report('2', { targetId: 'new2', targetJoinedAgo: 3 * DAY }),
      report('1', { targetId: 'remote', targetDomain: 'other.example', targetJoinedAgo: DAY }),
    ], false, null, { ...ctx, scores: new Map([['new1', 85], ['new2', 20]]) })
    expect(s).toMatchObject({ about_new_accounts: 2, about_new_flagged: 1 })
    expect(s.attention[1]).toEqual({
      id: 'reports-new-accounts', severity: 'warning', tab: 'reports',
      message: '2 open reports are about accounts that joined this week (1 scored high by the scanner)',
    })
  })

  it("matches timeline scan's account whatever the username's case", async () => {
    const s = await summarize([report('1', { reporter: 'ScanBot' })], false, null, { ...ctx, timelineScanUsername: 'scanBOT' })
    expect(s.by_timeline_scan).toBe(1)
  })

  it('has nothing to say with no open reports', async () => {
    expect(await summarize([], false, null, ctx)).toMatchObject({ open: 0, oldest_open_at: null, attention: [] })
  })
})

describe('GET /api/overview/reports', () => {
  let env: Env
  let user: Awaited<ReturnType<Env['seedSession']>>

  beforeEach(async () => {
    mastodon = () => undefined
    instanceFetchSpy.mockClear()
    env = await loadApp()
    user = await env.seedSession({ instanceUrl: 'https://a.social' })
  })

  const get = () => request(env.app).get('/api/overview/reports').set('Cookie', user.cookie)
  const reportUrls = () => instanceFetchSpy.mock.calls.map(([u]) => u).filter((u) => u.includes('/api/v1/admin/reports'))
  const reports = (n: number) => Array.from({ length: n }, (_, i) => report(String(n - i), { createdAgo: (i + 1) * 3_600_000 }))

  it('reads one page from Mastodon when every open report fits on it', async () => {
    mastodon = (url) => url.includes('/api/v1/admin/reports') ? json(reports(2)) : undefined
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ open: 2, more: false })
    expect(reportUrls()).toEqual([expect.stringContaining('/api/v1/admin/reports?limit=51')])
  })

  it('counts exactly 50 open reports as 50, not 50+', async () => {
    mastodon = (url) => url.includes('/api/v1/admin/reports') ? json(reports(50)) : undefined
    expect((await get()).body).toMatchObject({ open: 50, more: false })
  })

  it('asks for the oldest open report only when there are more than fit', async () => {
    const oldest = report('0', { createdAgo: 9 * DAY })
    mastodon = (url) => url.includes('/api/v1/admin/reports') ? json(url.includes('min_id=0') ? [oldest] : reports(51)) : undefined
    const res = await get()
    expect(res.body).toMatchObject({ open: 50, more: true, oldest_open_at: oldest.created_at })
    expect(reportUrls()[1]).toMatch(/\/api\/v1\/admin\/reports\?limit=1&min_id=0/)
  })

  it("answers quietly when the viewer's Mastodon role can't see reports", async () => {
    mastodon = (url) => url.includes('/api/v1/admin/reports') ? json({ error: 'This action is not allowed' }, 403) : undefined
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await get()
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ unavailable: true })
      expect(errors).not.toHaveBeenCalled()
      expect(reportUrls()).toHaveLength(1)
    } finally {
      errors.mockRestore()
    }
  })

  it('passes on other Mastodon failures as errors', async () => {
    mastodon = (url) => url.includes('/api/v1/admin/reports') ? json({ error: 'boom' }, 500) : undefined
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await get()).status).toBe(500)
    } finally {
      errors.mockRestore()
    }
  })
})
