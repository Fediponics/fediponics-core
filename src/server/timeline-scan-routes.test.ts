import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

const INSTANCE = 'https://a.social'
type Handler = (url: string, init?: RequestInit) => Response | undefined
let mastodon: Handler = () => undefined
const instanceFetchSpy = vi.fn(async (url: string, init?: RequestInit) => mastodon(url, init) ?? new Response('{}', { status: 404 }))
vi.mock('./ssrf.js', async () => ({
  ...await vi.importActual<object>('./ssrf.js'),
  instanceFetch: (url: string, init?: RequestInit) => instanceFetchSpy(url, init),
}))

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } })

async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const app = buildTestApp({ multiTenant: true })
  const core = await import('./db/index.js')
  const store = await import('./db/timeline-scan.js')
  const { FULL_SCOPES } = await import('./oauth-scopes.js')
  return { app, seedSession, db: core.default, core, store, FULL_SCOPES }
}

type Env = Awaited<ReturnType<typeof loadApp>>

const rule = {
  name: 'share.google',
  mode: 'review',
  report_comment: 'auto-report: sharegoogle-spam',
  groups: [[
    { field: 'link_domain', operator: 'contains', value: 'https://Share.Google/abc' },
    { field: 'mentions_count', operator: '>', value: 10 },
  ]],
}

describe('timeline scan routes', () => {
  let env: Env
  let user: Awaited<ReturnType<Env['seedSession']>>
  let other: Awaited<ReturnType<Env['seedSession']>>
  const send = (s: { cookie: string }, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: unknown) => {
    const r = request(env.app)[method](path).set('Cookie', s.cookie).set('x-requested-with', 'test')
    return body === undefined ? r : r.send(body as object)
  }
  // Straight into the store, past the route's checks.
  const addRule = (name = rule.name) => env.store.createRule(user.instanceId,
    { ...rule, name, enabled: true, forward: false } as Parameters<Env['store']['createRule']>[1], null)
  // Live dry-run counts, as the stream would leave them.
  const dryRun = (ruleId: string, checked: number, matched: number) =>
    env.db.prepare('UPDATE timeline_scan_rules SET posts_checked = ?, posts_matched = ? WHERE id = ?').run(checked, matched, ruleId)

  beforeEach(async () => {
    mastodon = () => undefined
    instanceFetchSpy.mockClear()
    env = await loadApp()
    user = await env.seedSession({ instanceUrl: INSTANCE })
    env.db.prepare("UPDATE tokens SET username = 'alice', scope = ? WHERE id = ?").run(env.FULL_SCOPES, user.tokenId)
    other = await env.seedSession({ instanceUrl: 'https://other.example' })
  })

  it('is open to every instance, switched off until a moderator turns it on', async () => {
    expect((await send(user, 'get', '/api/timeline-scan')).body).toMatchObject({ config: { enabled: false }, account: { token_id: null, username: null } })
    expect((await send(other, 'get', '/api/timeline-scan')).body.config).toMatchObject({ enabled: false })
    expect((await send(user, 'get', '/auth/status')).body).toMatchObject({ timeline_scan_active: false, timeline_scan_in_use: false })
  })

  it('counts as in use, for its review badge, while switched on even when it cannot run', async () => {
    env.store.setTimelineScanEnabled(user.instanceId, true, null)
    expect((await send(user, 'get', '/auth/status')).body).toMatchObject({ timeline_scan_active: false, timeline_scan_in_use: true })
  })

  describe('routes', () => {
    it('allows at most 50 rules', async () => {
      for (let i = 0; i < 50; i++) addRule(`r${i}`)
      const res = await send(user, 'post', '/api/timeline-scan/rules', rule)
      expect(res.status).toBe(400)
      expect(res.body.error).toBe('At most 50 rules')
    })

    it('explains that an ephemeral account must sign in before a test can run', async () => {
      // Runs as bob, who isn't signed in; alice asks.
      env.db.prepare("INSERT INTO tokens (id, instance_id, access_token, scope, username) SELECT 'bob-token', instance_id, access_token, scope, 'bob' FROM tokens WHERE id = ?")
        .run(user.tokenId)
      env.store.setTimelineScanAccount(user.instanceId, 'bob-token')
      env.store.setTimelineScanEphemeral(user.instanceId, true)
      await send(user, 'post', '/api/timeline-scan/rules', rule)
      const signedOut = await send(user, 'post', '/api/timeline-scan/test', { mode: 'timeline' })
      expect(signedOut.status).toBe(409)
      expect(signedOut.body.error).toMatch(/@bob isn't signed in.*Ephemeral/)
    })

    it('runs one test at a time per instance', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      await send(user, 'post', '/api/timeline-scan/rules', rule)
      let release!: () => void
      const held = new Promise<void>((resolve) => { release = resolve })
      instanceFetchSpy.mockImplementationOnce(async () => { await held; return json([]) })
      const first = send(user, 'post', '/api/timeline-scan/test', { mode: 'timeline' }).then((r) => r)
      await vi.waitFor(() => expect(instanceFetchSpy).toHaveBeenCalled())
      expect((await send(user, 'post', '/api/timeline-scan/test', { mode: 'timeline' })).body.error).toBe('A test is already running')
      expect((await send(user, 'post', '/api/timeline-scan/dry-run', { groups: rule.groups })).body.error).toBe('A test is already running')
      release()
      expect((await first).status).toBe(200)
      mastodon = (url) => url.startsWith(`${INSTANCE}/api/v1/timelines/public?limit=`) ? json([]) : undefined
      expect((await send(user, 'post', '/api/timeline-scan/test', { mode: 'timeline' })).status).toBe(200)
    })

    it('says when Mastodon rate-limits or fails a test or dry run', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      await send(user, 'post', '/api/timeline-scan/rules', rule)
      mastodon = () => new Response('slow down', { status: 429 })
      const limited = await send(user, 'post', '/api/timeline-scan/dry-run', { groups: rule.groups })
      expect(limited.status).toBe(429)
      expect((await send(user, 'post', '/api/timeline-scan/test', { mode: 'timeline' })).status).toBe(429)
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      mastodon = () => new Response('boom', { status: 500 })
      const failed = await send(user, 'post', '/api/timeline-scan/test', { mode: 'timeline' })
      expect(failed.status).toBe(502)
      expect(failed.body.error).toBe('The test run failed while reading from Mastodon')
      errors.mockRestore()
    })

    it('lets a rule report only once it has checked enough posts without being broad', async () => {
      const create = await send(user, 'post', '/api/timeline-scan/rules', { ...rule, mode: 'report' })
      expect(create.status).toBe(400)
      expect(create.body.error).toMatch(/checked 0 of the 200 posts needed/)

      const id = ((await send(user, 'post', '/api/timeline-scan/rules', rule)).body as { id: string }).id
      const toReport = () => send(user, 'put', `/api/timeline-scan/rules/${id}`, { ...rule, mode: 'report' })
      dryRun(id, 150, 0)
      expect((await toReport()).body.error).toMatch(/checked 150 of the 200/)
      dryRun(id, 200, 10)
      expect((await toReport()).body.error).toMatch(/matched 5% of the posts it checked.*2% or less/)
      // New conditions in the same save have no counts behind them.
      dryRun(id, 200, 2)
      const narrower = [[...rule.groups[0], { field: 'language', operator: '=', value: 'en' }]]
      expect((await send(user, 'put', `/api/timeline-scan/rules/${id}`, { ...rule, mode: 'report', groups: narrower })).status).toBe(400)
      expect((await toReport()).body).toMatchObject({ mode: 'report' })

      // Once reporting, other edits keep it reporting, even if it has since become broad,
      // and so does retyping a condition the same as saved.
      dryRun(id, 400, 40)
      expect((await send(user, 'put', `/api/timeline-scan/rules/${id}`, { ...rule, mode: 'report', enabled: false })).body)
        .toMatchObject({ mode: 'report', enabled: false })
      const retyped = [[{ ...rule.groups[0][0], value: ' share.google ' }, rule.groups[0][1]]]
      expect((await send(user, 'put', `/api/timeline-scan/rules/${id}`, { ...rule, mode: 'report', groups: retyped })).body)
        .toMatchObject({ mode: 'report', posts_checked: 400 })
      // New conditions put it back in dry run, with fresh counts, and the response says so.
      expect((await send(user, 'put', `/api/timeline-scan/rules/${id}`, { ...rule, mode: 'report', groups: narrower })).body)
        .toMatchObject({ mode: 'review', posts_checked: 0, posts_matched: 0, back_to_review: true })
    })

    it('dry runs unsaved conditions on recent posts, and counts the result when they are saved', async () => {
      expect((await send(user, 'post', '/api/timeline-scan/dry-run', { groups: rule.groups })).status).toBe(409)
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      const posts = Array.from({ length: 200 }, (_, n) => ({
        id: String(n), content: n < 2 ? '<a href="https://share.google/x">x</a>' : 'hello',
        mentions: n < 2 ? Array(11).fill({}) : [], account: { id: `a${n}`, acct: `u${n}@else.example` },
      }))
      mastodon = (url) => url.startsWith(`${INSTANCE}/api/v1/timelines/public?limit=`) ? json(posts) : undefined

      expect((await send(user, 'post', '/api/timeline-scan/dry-run', { groups: 'nope' })).status).toBe(400)
      // Conditions that couldn't be saved aren't tried either.
      const blank = await send(user, 'post', '/api/timeline-scan/dry-run', { groups: [[{ field: 'link_domain', operator: 'contains', value: ' / ' }]] })
      expect(blank.body.error).toMatch(/empty after normalizing/)
      const run = await send(user, 'post', '/api/timeline-scan/dry-run', { groups: rule.groups })
      expect(run.body).toMatchObject({ posts_checked: 200, posts_matched: 2, blocker: null })
      expect(run.body.examples).toEqual([
        { acct: 'u0@else.example', url: null, text: 'x' },
        { acct: 'u1@else.example', url: null, text: 'x' },
      ])
      expect(instanceFetchSpy.mock.calls.some(([u]) => u.endsWith('/api/v1/reports'))).toBe(false)
      expect((await send(user, 'get', '/api/timeline-scan/posts')).body).toEqual([])

      // Saving the conditions it checked starts the rule there, so it can report at once.
      const created = await send(user, 'post', '/api/timeline-scan/rules', { ...rule, mode: 'report' })
      expect(created.status).toBe(201)
      expect(created.body).toMatchObject({ mode: 'report', posts_checked: 200, posts_matched: 2 })
      // Other conditions have no dry run behind them.
      const other = [[{ field: 'has_poll', operator: '=', value: 1 }]]
      expect((await send(user, 'post', '/api/timeline-scan/rules', { ...rule, mode: 'report', groups: other })).status).toBe(400)
      // Nor does the same rule on another scope.
      await send(user, 'put', '/api/timeline-scan/scope', { scope: 'remote' })
      expect((await send(user, 'post', '/api/timeline-scan/rules', { ...rule, name: 'again', mode: 'report' })).status).toBe(400)
    })

    it('reads on past short pages until the dry run has enough posts, and stops when the timeline runs out', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      let pages = 3
      mastodon = (url) => {
        if (!url.startsWith(`${INSTANCE}/api/v1/timelines/public?`)) return undefined
        const page = Number(new URL(url).searchParams.get('page') ?? 0)
        const posts = Array.from({ length: 30 }, (_, n) => ({ id: `${page}-${n}`, content: 'hello', account: { id: 'a' } }))
        const link: Record<string, string> = page + 1 < pages ? { link: `<${INSTANCE}/api/v1/timelines/public?limit=40&page=${page + 1}>; rel="next"` } : {}
        return json(posts, link)
      }
      const timelineCalls = () => instanceFetchSpy.mock.calls.filter(([u]) => u.includes('/timelines/public')).length
      expect((await send(user, 'post', '/api/timeline-scan/dry-run', { groups: rule.groups })).body).toMatchObject({ posts_checked: 90 })
      expect(timelineCalls()).toBe(3)

      pages = 100
      instanceFetchSpy.mockClear()
      expect((await send(user, 'post', '/api/timeline-scan/dry-run', { groups: rule.groups })).body)
        .toMatchObject({ posts_checked: 200, posts_matched: 0, blocker: null })
      expect(timelineCalls()).toBe(7)
    })

    it('lets a rule report on a broad dry run when a moderator accepts it, but not without', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      const posts = Array.from({ length: 200 }, (_, n) => ({
        id: String(n), content: n < 30 ? '<a href="https://share.google/x">x</a>' : 'hello',
        mentions: n < 30 ? Array(11).fill({}) : [], account: { id: `a${n}`, acct: `u${n}@else.example` },
      }))
      mastodon = (url) => url.startsWith(`${INSTANCE}/api/v1/timelines/public?limit=`) ? json(posts) : undefined
      expect((await send(user, 'post', '/api/timeline-scan/dry-run', { groups: rule.groups })).body.blocker).toMatch(/15%/)

      expect((await send(user, 'post', '/api/timeline-scan/rules', { ...rule, mode: 'report' })).status).toBe(400)
      const accepted = await send(user, 'post', '/api/timeline-scan/rules', { ...rule, mode: 'report', accept_broad: true })
      expect(accepted.body).toMatchObject({ mode: 'report', posts_checked: 200, posts_matched: 30 })
      expect(accepted.body).not.toHaveProperty('accept_broad')
    })

    it('lets only an instance administrator raise the hourly report limit, for a day', async () => {
      env.db.prepare('UPDATE tokens SET is_instance_admin = 0 WHERE id = ?').run(user.tokenId)
      expect((await send(user, 'get', '/api/timeline-scan')).body).toMatchObject({ config: { report_limit: 30, report_limit_until: null }, can_raise_report_limit: false })
      expect((await send(user, 'put', '/api/timeline-scan/report-limit', { limit: 60 })).status).toBe(403)

      env.db.prepare('UPDATE tokens SET is_instance_admin = 1 WHERE id = ?').run(user.tokenId)
      expect((await send(user, 'put', '/api/timeline-scan/report-limit', { limit: 1000 })).status).toBe(400)
      const raised = await send(user, 'put', '/api/timeline-scan/report-limit', { limit: 60 })
      expect(raised.body).toMatchObject({ config: { report_limit: 60, report_limit_by: expect.any(String) }, can_raise_report_limit: true })
      expect(raised.body.config.report_limit_until - Math.floor(Date.now() / 1000)).toBeGreaterThan(23 * 3600)

      // It ends by itself, and can be put back early.
      env.db.prepare('UPDATE timeline_scan_config SET report_limit_until = 1 WHERE instance_id = ?').run(user.instanceId)
      expect((await send(user, 'get', '/api/timeline-scan')).body.config).toMatchObject({ report_limit: 30, report_limit_until: null })
      await send(user, 'put', '/api/timeline-scan/report-limit', { limit: 120 })
      expect((await send(user, 'put', '/api/timeline-scan/report-limit', { limit: null })).body.config.report_limit).toBe(30)
    })

    it('refuses a save made from an older version of the rule', async () => {
      const created = (await send(user, 'post', '/api/timeline-scan/rules', rule)).body as { id: string; updated_at: number }
      env.db.prepare('UPDATE timeline_scan_rules SET updated_at = updated_at + 5 WHERE id = ?').run(created.id)
      const stale = await send(user, 'put', `/api/timeline-scan/rules/${created.id}`, { ...rule, name: 'mine', updated_at: created.updated_at })
      expect(stale.status).toBe(409)
      expect(stale.body.error).toMatch(/Someone else changed this rule/)
      expect((await send(user, 'put', `/api/timeline-scan/rules/${created.id}`, { ...rule, name: 'mine', updated_at: created.updated_at + 5 })).status).toBe(200)
    })

    it('starts every dry run again when the posts scanned change, and stops reporting rules', async () => {
      const reporting = ((await send(user, 'post', '/api/timeline-scan/rules', rule)).body as { id: string }).id
      dryRun(reporting, 300, 3)
      await send(user, 'put', `/api/timeline-scan/rules/${reporting}`, { ...rule, mode: 'report' })
      const dry = ((await send(user, 'post', '/api/timeline-scan/rules', { ...rule, name: 'other' })).body as { id: string }).id
      dryRun(dry, 250, 1)

      expect((await send(user, 'put', '/api/timeline-scan/scope', { scope: 'all' })).body.stopped_reporting).toBe(0)
      expect((await send(user, 'put', '/api/timeline-scan/scope', { scope: 'local' })).body.stopped_reporting).toBe(1)
      const rules = (await send(user, 'get', '/api/timeline-scan')).body.rules as { id: string; mode: string; posts_checked: number }[]
      expect(rules.map((r) => [r.id, r.mode, r.posts_checked])).toEqual([[reporting, 'review', 0], [dry, 'review', 0]])
    })

    it('validates and normalizes rules', async () => {
      const created = await send(user, 'post', '/api/timeline-scan/rules', rule)
      expect(created.status).toBe(201)
      expect(created.body.groups[0][0].value).toBe('share.google')
      expect(created.body).toMatchObject({ enabled: true, mode: 'review', forward: false })

      expect((await send(user, 'post', '/api/timeline-scan/rules', { ...rule, groups: [] })).status).toBe(400)
      expect((await send(user, 'post', '/api/timeline-scan/rules', { ...rule, report_comment: 'x'.repeat(1001) })).status).toBe(400)
      expect((await send(user, 'post', '/api/timeline-scan/rules', { ...rule, mode: 'suspend' })).status).toBe(400)
      expect((await send(user, 'post', '/api/timeline-scan/rules', { ...rule, report_comment: '' })).status).toBe(201)
      const pattern = (value: string) => send(user, 'post', '/api/timeline-scan/rules', { ...rule, groups: [[{ field: 'text', operator: 'matches', value }]] })
      const bad = await pattern('spam(?=now)')
      expect(bad.status).toBe(400)
      expect(bad.body.error).toMatch(/^The pattern “spam\(\?=now\)” can't be used: /)
      expect((await pattern(' verif(y|ication) ')).body.groups[0][0].value).toBe('verif(y|ication)')
      expect((await send(user, 'post', '/api/timeline-scan/rules', { ...rule, mode: 'report', report_comment: ' ' })).status).toBe(400)

      dryRun(created.body.id, 200, 0)
      const updated = await send(user, 'put', `/api/timeline-scan/rules/${created.body.id}`, { ...rule, mode: 'report', enabled: false })
      expect(updated.body).toMatchObject({ mode: 'report', enabled: false })
      expect((await send(user, 'delete', `/api/timeline-scan/rules/${created.body.id}`)).status).toBe(200)
      expect((await send(user, 'delete', `/api/timeline-scan/rules/${created.body.id}`)).status).toBe(404)
    })

    // Another staff member's sign-in on the same instance; signed out unless signedIn.
    const otherToken = async (username: string, opts: { scope?: string; signedIn?: boolean } = {}) => {
      const id = env.core.newId()
      env.db.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'x', 'Bearer', ?, ?)")
        .run(id, user.instanceId, opts.scope ?? env.FULL_SCOPES, username)
      if (opts.signedIn) await env.core.createSession(id)
      return id
    }
    const tokenStored = (id: string) => env.db.prepare(`SELECT 1 FROM tokens WHERE id = ? AND ${env.core.storedTokenSql()}`).get(id) !== undefined

    it('runs as whoever switches it on when no account is chosen yet', async () => {
      expect((await send(user, 'put', '/api/timeline-scan/enabled', { enabled: true })).body).toMatchObject({
        config: { enabled: true }, account: { token_id: user.tokenId, is_you: true },
      })
    })

    it('keeps the chosen account when switched on by someone else', async () => {
      const bob = await otherToken('bob')
      await send(user, 'put', '/api/timeline-scan/account', { token_id: bob })
      expect((await send(user, 'put', '/api/timeline-scan/enabled', { enabled: true })).body.account).toMatchObject({ token_id: bob })
    })

    it('switches on for a chosen account that is signed out, waiting for them rather than picking another', async () => {
      const bob = await otherToken('bob')
      await send(user, 'put', '/api/timeline-scan/account', { token_id: bob })
      env.core.signOutToken(bob)
      const res = await send(user, 'put', '/api/timeline-scan/enabled', { enabled: true })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ config: { enabled: true }, account: { token_id: null, username: 'bob' } })
      expect(env.store.getTimelineScanChoice(user.instanceId)).toBe(bob)
    })

    it('lists the signed-in accounts it can run as, and what each can do', async () => {
      const readOnly = await otherToken('bob', { scope: 'read:accounts read:statuses admin:read' })
      await otherToken('downgraded', { scope: '' })
      env.db.prepare("UPDATE tokens SET scope = NULL WHERE username = 'downgraded'").run()
      const { account } = (await send(user, 'get', '/api/timeline-scan')).body
      expect(account.available).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: user.tokenId, username: 'alice', can_report: true, is_you: true }),
        expect.objectContaining({ id: readOnly, username: 'bob', can_report: false, is_you: false }),
      ]))
      expect(account.available).toHaveLength(2)
    })

    it('chooses an account, keeps its token at sign-out, and says so', async () => {
      const chosen = await send(user, 'put', '/api/timeline-scan/account', { token_id: user.tokenId })
      expect(chosen.body.account).toMatchObject({
        token_id: user.tokenId, username: 'alice', can_report: true, is_you: true, signed_in: true, all_tokens_ephemeral: false, also_kept_by: [],
      })
      expect(env.core.tokenKeepersForInstance(user.instanceId).get(user.tokenId)).toEqual(['Timeline scan'])
      expect((await send(user, 'put', '/api/timeline-scan/enabled', { enabled: true })).body.config.enabled).toBe(true)

      // Not another instance's token.
      const foreign = await env.seedSession({ instanceUrl: 'https://b.social' })
      expect((await send(user, 'put', '/api/timeline-scan/account', { token_id: foreign.tokenId })).status).toBe(400)
    })

    it('signs out the token it stops using when nothing else needs it and nobody is signed in with it', async () => {
      const bob = await otherToken('bob')
      await send(user, 'put', '/api/timeline-scan/account', { token_id: bob })
      const switched = await send(user, 'put', '/api/timeline-scan/account', { token_id: user.tokenId })
      expect(switched.body.removed_token).toBe('bob')
      expect(tokenStored(bob)).toBe(false)

      // Still signed in: kept.
      const carol = await otherToken('carol', { signedIn: true })
      await send(user, 'put', '/api/timeline-scan/account', { token_id: carol })
      expect((await send(user, 'put', '/api/timeline-scan/account', { token_id: null })).body).toMatchObject({
        removed_token: null, config: { enabled: false }, account: { token_id: null, username: null },
      })
      expect(tokenStored(carol)).toBe(true)
    })

    it('in its own ephemeral mode, lets sign-out erase the token, and signs it out now if nobody is signed in', async () => {
      await send(user, 'put', '/api/timeline-scan/account', { token_id: user.tokenId })
      const on = await send(user, 'put', '/api/timeline-scan/ephemeral', { on: true })
      expect(on.body).toMatchObject({ config: { ephemeral_token_mode: true }, removed_token: null })
      expect(env.core.isTokenInUseByAnyFeature(user.instanceId, user.tokenId)).toBe(false)

      const bob = await otherToken('bob')
      await send(user, 'put', '/api/timeline-scan/ephemeral', { on: false })
      await send(user, 'put', '/api/timeline-scan/account', { token_id: bob })
      expect((await send(user, 'put', '/api/timeline-scan/ephemeral', { on: true })).body.removed_token).toBe('bob')
      expect(tokenStored(bob)).toBe(false)
      // The account is remembered for its next sign-in.
      expect((await send(user, 'get', '/api/timeline-scan')).body).toMatchObject({ account: { token_id: null, username: 'bob' } })
      // Forgetting it deletes nothing more, so it says nothing was removed.
      expect((await send(user, 'put', '/api/timeline-scan/account', { token_id: null })).body.removed_token).toBeNull()
    })

    it('sign-out keeps the chosen token, unless timeline scan or the bot scanner is ephemeral', async () => {
      const signOut = (s: { cookie: string }) => send(s, 'post', '/auth/logout')
      await send(user, 'put', '/api/timeline-scan/account', { token_id: user.tokenId })
      await signOut(user)
      expect(tokenStored(user.tokenId)).toBe(true)

      const again = { cookie: `session=${await env.core.createSession(user.tokenId)}` }
      await send(again, 'put', '/api/timeline-scan/ephemeral', { on: true })
      await signOut(again)
      expect(tokenStored(user.tokenId)).toBe(false)

      const bob = await otherToken('bob')
      const asBob = { cookie: `session=${await env.core.createSession(bob)}` }
      await send(asBob, 'put', '/api/timeline-scan/ephemeral', { on: false })
      await send(asBob, 'put', '/api/timeline-scan/account', { token_id: bob })
      env.core.updateScannerConfig(user.instanceId, { ephemeral_token_mode: true })
      expect((await send(asBob, 'get', '/api/timeline-scan')).body.account.all_tokens_ephemeral).toBe(true)
      await signOut(asBob)
      expect(tokenStored(bob)).toBe(false)
    })

    it('says which other features keep the same token', async () => {
      await send(user, 'put', '/api/timeline-scan/account', { token_id: user.tokenId })
      env.core.setScannerPreferredToken(user.instanceId, user.tokenId)
      expect((await send(user, 'get', '/api/timeline-scan')).body.account.also_kept_by).toEqual(['Bot scanner'])
    })

    it('won\'t report by hand with a token that can\'t file reports', async () => {
      await send(user, 'put', '/api/timeline-scan/account', { token_id: await otherToken('bob', { scope: 'read:accounts read:statuses admin:read' }) })
      const created = (await send(user, 'post', '/api/timeline-scan/rules', rule)).body as { id: string }
      const id = addPost('30', created.id)
      const res = await send(user, 'post', `/api/timeline-scan/posts/${id}/report`)
      expect(res.status).toBe(409)
      expect(res.body.error).toMatch(/@bob's token has no permission to file reports/)
    })

    it('test-runs rules against recent public posts without reporting', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      const created = (await send(user, 'post', '/api/timeline-scan/rules', rule)).body as { id: string }
      dryRun(created.id, 200, 0)
      expect((await send(user, 'put', `/api/timeline-scan/rules/${created.id}`, { ...rule, mode: 'report' })).body.mode).toBe('report')
      const spam = {
        id: '7', content: '<a href="https://share.google/x">x</a>', mentions: Array(11).fill({}),
        account: { id: 'a1', acct: 's@bad.example' },
      }
      mastodon = (url) => url.startsWith(`${INSTANCE}/api/v1/timelines/public?limit=`)
        ? json([spam, { id: '8', content: 'hello', account: { id: 'a2' } }])
        : undefined
      const run = await send(user, 'post', '/api/timeline-scan/test', { mode: 'timeline' })
      expect(run.body).toMatchObject({ mode: 'timeline', checked: 2, matched: 1 })
      // The matches come back to the page, and nothing is stored.
      expect(run.body.posts).toMatchObject([{ id: -1, status_id: '7', state: 'pending', source: 'test', account_acct: 's@bad.example' }])
      expect(instanceFetchSpy.mock.calls.some(([u]) => u.endsWith('/api/v1/reports'))).toBe(false)
      expect(env.db.prepare('SELECT COUNT(*) FROM timeline_scan_posts').pluck().get()).toBe(0)
    })

    it('reports a test match by reading the post again, and only then stores it, with the live matches', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      await send(user, 'post', '/api/timeline-scan/rules', rule)
      const spam = {
        id: '7', url: 'https://bad.example/@s/7', visibility: 'public', content: '<a href="https://share.google/x">x</a>', mentions: Array(11).fill({}),
        account: { id: 'a1', acct: 's@bad.example' },
      }
      let current: object = spam
      mastodon = (url, init) => {
        if (url === `${INSTANCE}/api/v1/statuses/7`) return json(current)
        if (url.endsWith('/api/v1/reports') && init?.method === 'POST') return json({ id: 'rep1' })
        return undefined
      }
      expect((await send(user, 'post', '/api/timeline-scan/test/report', {})).status).toBe(400)

      // Only public posts in scope, as the id comes from the page: not a followers-only post or a DM.
      for (const visibility of ['private', 'direct', 'unlisted']) {
        current = { ...spam, visibility }
        expect((await send(user, 'post', '/api/timeline-scan/test/report', { status_id: '7' })).body.error).toMatch(/Only public posts/)
      }
      current = spam
      await send(user, 'put', '/api/timeline-scan/scope', { scope: 'local' })
      expect((await send(user, 'post', '/api/timeline-scan/test/report', { status_id: '7' })).body.error).toMatch(/Only public posts/)
      await send(user, 'put', '/api/timeline-scan/scope', { scope: 'all' })
      expect(env.db.prepare('SELECT COUNT(*) FROM timeline_scan_posts').pluck().get()).toBe(0)

      // Edited since the test, so it no longer matches: nothing is reported or stored.
      current = { ...spam, content: 'hello', mentions: [] }
      const stale = await send(user, 'post', '/api/timeline-scan/test/report', { status_id: '7' })
      expect(stale.status).toBe(409)
      expect(stale.body.error).toMatch(/no longer matches/)
      expect(env.db.prepare('SELECT COUNT(*) FROM timeline_scan_posts').pluck().get()).toBe(0)

      current = spam
      const reported = await send(user, 'post', '/api/timeline-scan/test/report', { status_id: '7', comment: 'spam wave' })
      expect(reported.body).toMatchObject({ id: expect.any(Number), status_id: '7', state: 'reported', account_acct: 's@bad.example' })
      expect(reported.body).not.toHaveProperty('source')
      expect(instanceFetchSpy.mock.calls.filter(([u]) => u.endsWith('/api/v1/reports'))).toHaveLength(1)
      // The stream never saw it, so the day's totals count neither the match nor the report.
      expect(env.db.prepare('SELECT COUNT(*) FROM timeline_scan_daily_stats').pluck().get()).toBe(0)
      expect((await send(user, 'post', '/api/timeline-scan/test/report', { status_id: '7' })).body.error).toMatch(/already been reported/)
      expect((await send(user, 'get', '/api/timeline-scan/posts?filter=reported')).body).toMatchObject([{ status_id: '7' }])
    })

    it('reports a test match with the settings of a rule that is switched on, ahead of an earlier one that is off', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      await send(user, 'post', '/api/timeline-scan/rules', { ...rule, name: 'old', enabled: false, forward: true, report_comment: 'old comment' })
      await send(user, 'post', '/api/timeline-scan/rules', { ...rule, name: 'current' })
      const bodies: { forward?: boolean; comment?: string }[] = []
      mastodon = (url, init) => {
        if (url === `${INSTANCE}/api/v1/statuses/7`) {
          return json({
            id: '7', visibility: 'public', content: '<a href="https://share.google/x">x</a>', mentions: Array(11).fill({}),
            account: { id: 'a1', acct: 's@bad.example' },
          })
        }
        if (url.endsWith('/api/v1/reports') && init?.method === 'POST') { bodies.push(JSON.parse(String(init.body))); return json({ id: 'rep1' }) }
        return undefined
      }
      expect((await send(user, 'post', '/api/timeline-scan/test/report', { status_id: '7' })).status).toBe(200)
      expect(bodies).toEqual([expect.objectContaining({ forward: false, comment: rule.report_comment })])
    })

    it('refuses to report a post from Review while a test match of it is being reported', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      const created = (await send(user, 'post', '/api/timeline-scan/rules', rule)).body as { id: string }
      const queued = addPost('7', created.id)
      let release: () => void = () => {}
      const held = new Promise<void>((resolve) => { release = resolve })
      mastodon = (url, init) => {
        if (url === `${INSTANCE}/api/v1/statuses/7`) {
          return held.then(() => json({
            id: '7', visibility: 'public', content: '<a href="https://share.google/x">x</a>', mentions: Array(11).fill({}),
            account: { id: 'a1', acct: 's@bad.example' },
          })) as unknown as Response
        }
        if (url.endsWith('/api/v1/reports') && init?.method === 'POST') return json({ id: 'rep1' })
        return undefined
      }
      const fromTest = send(user, 'post', '/api/timeline-scan/test/report', { status_id: '7' }).then((r) => r)
      await vi.waitFor(() => expect(instanceFetchSpy.mock.calls.some(([u]) => u.endsWith('/statuses/7'))).toBe(true))
      const fromReview = await send(user, 'post', `/api/timeline-scan/posts/${queued}/report`)
      expect(fromReview.status).toBe(409)
      expect(fromReview.body.error).toMatch(/already being reported/)
      release()
      expect((await fromTest).status).toBe(200)
      expect(instanceFetchSpy.mock.calls.filter(([u]) => u.endsWith('/api/v1/reports'))).toHaveLength(1)
    })

    const addPost = (statusId: string, ruleId: string) => env.store.upsertPost({
      instanceId: user.instanceId, statusId, statusUrl: null, accountId: 'a1', accountAcct: 's@bad.example', text: 'x',
    }, [{ rule_id: ruleId, rule_name: rule.name, matched_group: 0 }])!.id

    it("can't report while the chosen account is signed out, or its token won't decrypt, and says which", async () => {
      const created = (await send(user, 'post', '/api/timeline-scan/rules', rule)).body as { id: string }
      const post = addPost('20', created.id)
      const bob = env.core.newId()
      env.db.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'enc:v1:not-ciphertext', 'Bearer', ?, 'bob')")
        .run(bob, user.instanceId, env.FULL_SCOPES)
      env.store.setTimelineScanAccount(user.instanceId, bob)
      const broken = await send(user, 'post', `/api/timeline-scan/posts/${post}/report`)
      expect(broken.status).toBe(409)
      expect(broken.body.error).toBe("Timeline scan's account @bob has a token that can't be used. They need to sign in to Fediponics again, or you choose another account.")
      // Nor will it switch on with it: it would never start by itself.
      expect((await send(user, 'put', '/api/timeline-scan/enabled', { enabled: true })).status).toBe(409)

      env.core.signOutToken(bob)
      expect((await send(user, 'post', `/api/timeline-scan/posts/${post}/report`)).body.error)
        .toBe("Timeline scan's account @bob is signed out. It resumes when they sign in to Fediponics again, or you choose another account.")
    })

    it('reports a post by hand, with an edited comment, and retries a failed one', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      const created = (await send(user, 'post', '/api/timeline-scan/rules', { ...rule, forward: true })).body as { id: string }
      const dry = addPost('10', created.id)
      const deleted = addPost('11', created.id)
      env.store.markStatusDeleted(user.instanceId, '11')

      const bodies: unknown[] = []
      let fail = true
      mastodon = (url, init) => {
        if (url !== `${INSTANCE}/api/v1/reports`) return undefined
        bodies.push(JSON.parse(String(init?.body)))
        return fail ? new Response('{"error":"nope"}', { status: 500 }) : json({ id: '777' })
      }
      const failed = await send(user, 'post', `/api/timeline-scan/posts/${dry}/report`)
      expect(failed.status).toBe(502)
      expect((await send(user, 'get', '/api/timeline-scan/posts')).body).toMatchObject([{ id: deleted }, { id: dry, state: 'failed' }])

      expect(bodies[0]).toMatchObject({ comment: rule.report_comment })
      fail = false
      expect((await send(user, 'post', `/api/timeline-scan/posts/${dry}/report`, { comment: ' ' })).status).toBe(400)
      expect((await send(user, 'post', `/api/timeline-scan/posts/${dry}/report`, { comment: 'x'.repeat(1001) })).status).toBe(400)
      const sent = await send(user, 'post', `/api/timeline-scan/posts/${dry}/report`, { comment: ' Phishing link, see post ' })
      expect(sent.body).toMatchObject({ id: dry, state: 'reported', report_id: '777', error: null, decided_by: user.appUserId })
      expect(bodies[1]).toMatchObject({ account_id: 'a1', status_ids: ['10'], comment: 'Phishing link, see post', category: 'spam', forward: true })

      const again = await send(user, 'post', `/api/timeline-scan/posts/${dry}/report`)
      expect(again.status).toBe(409)
      expect(again.body.error).toMatch(/already reported by /)
      expect((await send(user, 'post', `/api/timeline-scan/posts/${deleted}/report`)).status).toBe(409)
      expect((await send(user, 'post', '/api/timeline-scan/posts/99999/report')).status).toBe(404)
      // The same account, another post: one report per account a day.
      const sameAccount = await send(user, 'post', `/api/timeline-scan/posts/${addPost('12', created.id)}/report`)
      expect(sameAccount.status).toBe(409)
      expect(sameAccount.body.error).toMatch(/already reported in the last 24 hours/)
      expect(bodies).toHaveLength(2)
    })

    it('dismisses a post from the review queue, removing its text', async () => {
      const id = addPost('20', 'r1')
      addPost('21', 'r1')
      expect((await send(user, 'get', '/api/timeline-scan')).body).toMatchObject({ review_count: 2, at_match_limit: false })

      const dismissed = await send(user, 'post', `/api/timeline-scan/posts/${id}/dismiss`)
      expect(dismissed.body).toMatchObject({ state: 'dismissed', text_snapshot: null, decided_by: user.appUserId, decided_by_label: expect.any(String) })
      expect((await send(user, 'post', `/api/timeline-scan/posts/${id}/dismiss`)).status).toBe(409)
      expect((await send(user, 'post', `/api/timeline-scan/posts/${id}/report`)).body.error).toMatch(/already dismissed/)

      expect((await send(user, 'get', '/api/timeline-scan')).body.review_count).toBe(1)
      expect((await send(user, 'get', '/api/timeline-scan/review-count')).body).toEqual({ count: 1 })
      expect((await send(user, 'get', '/api/timeline-scan/posts?filter=review')).body.map((p: { status_id: string }) => p.status_id)).toEqual(['21'])
      expect((await send(user, 'get', '/api/timeline-scan/posts?filter=dismissed')).body.map((p: { status_id: string }) => p.status_id)).toEqual(['20'])
    })

    it('sets which accounts are scanned, and test runs follow it', async () => {
      expect((await send(user, 'get', '/api/timeline-scan')).body.config.scope).toBe('all')
      expect((await send(user, 'put', '/api/timeline-scan/scope', { scope: 'everyone' })).status).toBe(400)
      expect((await send(user, 'put', '/api/timeline-scan/scope', { scope: 'local' })).body.config.scope).toBe('local')

      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      await send(user, 'post', '/api/timeline-scan/rules', { ...rule, groups: [[{ field: 'text', operator: 'contains', value: 'buy now' }]] })
      const urls: string[] = []
      mastodon = (url) => {
        urls.push(url)
        if (url.startsWith(`${INSTANCE}/api/v1/timelines/public`)) return json([])
        if (url.startsWith(`${INSTANCE}/api/v2/search`)) {
          return json({ statuses: [
            { id: '1', visibility: 'public', content: 'buy now', account: { id: 'a', acct: 'local' } },
            { id: '2', visibility: 'public', content: 'buy now', account: { id: 'b', acct: 'far@away.example' } },
            // Search finds posts the account can see that the stream never carries.
            { id: '3', visibility: 'private', content: 'buy now', account: { id: 'c', acct: 'friend' } },
          ] })
        }
        return undefined
      }
      await send(user, 'post', '/api/timeline-scan/test', { mode: 'timeline' })
      expect(urls[0]).toBe(`${INSTANCE}/api/v1/timelines/public?local=true&limit=40`)
      expect((await send(user, 'post', '/api/timeline-scan/test', { mode: 'search' })).body).toMatchObject({ checked: 1, matched: 1 })
    })

    it('clears live posts but keeps the reported ones', async () => {
      addPost('1', 'r1')
      env.store.setPostState(user.instanceId, addPost('2', 'r1'), { state: 'reported', reportId: '55' })

      expect((await send(user, 'delete', '/api/timeline-scan/posts')).status).toBe(200)
      expect((await send(user, 'get', '/api/timeline-scan/posts')).body).toMatchObject([{ status_id: '2', state: 'reported' }])
    })

    it('test-runs rules against search results for the text they require', async () => {
      env.store.setTimelineScanAccount(user.instanceId, user.tokenId)
      await send(user, 'post', '/api/timeline-scan/rules', {
        ...rule, groups: [[{ field: 'text', operator: 'contains', value: 'temporarily restricted' }]],
      })
      const queries: string[] = []
      mastodon = (url) => {
        if (!url.startsWith(`${INSTANCE}/api/v2/search`)) return undefined
        queries.push(new URL(url).searchParams.get('q')!)
        return json({ statuses: [] })
      }
      const run = await send(user, 'post', '/api/timeline-scan/test', { mode: 'search' })
      expect(queries).toEqual(['"temporarily restricted"'])
      expect(run.body).toMatchObject({ mode: 'search', checked: 0, matched: 0, note: expect.stringContaining('Full-text search') })
    })
  })
})
