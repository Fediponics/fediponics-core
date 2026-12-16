import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuleCondition } from '../../shared/timeline-scan-rules.js'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')

const INSTANCE_URL = 'https://home.example'

async function load() {
  vi.resetModules()
  const { default: db } = await import('../db/index.js')
  const { initEncryption } = await import('../encryption.js')
  initEncryption()
  db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run('inst1', INSTANCE_URL, 'cid', 'csec')
  const store = await import('../db/timeline-scan.js')
  const processor = await import('./processor.js')
  const supervisor = await import('./supervisor.js')
  const tokens = await import('../db/tokens.js')
  const { encrypt } = await import('../encryption.js')
  const { tokenContext } = await import('../db/encryption-contexts.js')
  let n = 0
  // A sign-in token, as core's /auth/callback stores it (refilling the person's row if
  // they've signed in before), with a live session unless signedIn is false.
  const signIn = (username: string, opts: { token?: string; scope?: string; signedIn?: boolean } = {}) => {
    const existing = db.prepare('SELECT id FROM tokens WHERE instance_id = ? AND username = ?').pluck().get('inst1', username) as string | undefined
    const id = existing ?? `tok${++n}`
    const credential = encrypt(opts.token ?? `${username}-token`, tokenContext(id))
    if (existing) db.prepare('UPDATE tokens SET access_token = ?, scope = ? WHERE id = ?').run(credential, opts.scope ?? FULL, id)
    else {
      db.prepare('INSERT INTO tokens (id, instance_id, access_token, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, 'inst1', credential, opts.scope ?? FULL, username, 1000 + n)
    }
    if (opts.signedIn !== false) db.prepare('INSERT INTO sessions (id, token_id, last_used_at) VALUES (?, ?, unixepoch())').run(`s${id}-${++n}`, id)
    return id
  }
  const signOut = (tokenId: string) => db.prepare('DELETE FROM sessions WHERE token_id = ?').run(tokenId)
  // The instance's Ephemeral mode, which timeline scan follows.
  const { updateScannerConfig } = await import('../db/scanner-config.js')
  const setEphemeral = (on: boolean) => updateScannerConfig('inst1', { ephemeral_token_mode: on })
  return { db, store, processor, supervisor, tokens, signIn, signOut, setEphemeral }
}

const FULL = 'read:accounts read:statuses read:search write:reports admin:read admin:write'
const READ_ONLY = 'read:accounts read:statuses admin:read'

const spamRule: RuleCondition[][] = [[
  { field: 'link_domain', operator: 'contains', value: 'share.google' },
  { field: 'mentions_count', operator: '>', value: 2 },
]]

function spamStatus(id: string, accountId = 'acc1') {
  return {
    id,
    url: `https://bad.example/@s/${id}`,
    content: '<p>look <a href="https://share.google/x">share.google/x</a></p>',
    mentions: [{}, {}, {}],
    account: { id: accountId, acct: 's@bad.example' },
  }
}

function sse(...events: [string, unknown][]): string {
  return events.map(([event, data]) => `event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`).join(':thump\n\n')
}

describe('timeline scan store', () => {
  let m: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { m = await load() })

  it('runs as the chosen sign-in token only, and streams only enabled instances', () => {
    m.signIn('latest')
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    // Never the latest token by default.
    expect(m.store.getConnection('inst1')).toBeNull()
    expect(m.store.listActiveStreams()).toEqual([])

    const tok = m.signIn('spam-reports', { token: 'secret-token' })
    expect(m.store.setTimelineScanAccount('inst1', tok)).toBeNull()
    expect(m.store.getConnection('inst1')).toMatchObject({ accessToken: 'secret-token', tokenId: tok, username: 'spam-reports', canReport: true })
    expect(m.store.listActiveStreams()).toEqual([{ instanceId: 'inst1', tokenId: tok, scope: 'all' }])
    expect(m.store.getTimelineScanAccount('inst1').username).toBe('spam-reports')

    // Choosing another hands back the one it replaced; choosing none switches it off.
    expect(m.store.setTimelineScanAccount('inst1', m.signIn('other'))).toBe(tok)
    m.store.setTimelineScanAccount('inst1', null)
    expect(m.store.getTimelineScanConfig('inst1')).toMatchObject({ enabled: false })
    expect(m.store.getTimelineScanChoice('inst1')).toBeNull()
  })

  it('knows whether the token can file reports', () => {
    m.store.setTimelineScanAccount('inst1', m.signIn('mod', { scope: READ_ONLY }))
    expect(m.store.getConnection('inst1')?.canReport).toBe(false)
    expect(m.store.getTimelineScanAccount('inst1')).toMatchObject({ username: 'mod', can_report: false, signed_in: true })
  })

  it('keeps its chosen token at sign-out, having no storage setting of its own', () => {
    const tok = m.signIn('mod')
    m.store.setTimelineScanAccount('inst1', tok)
    expect(m.tokens.tokenKeepersForInstance('inst1').get(tok)).toEqual(['Timeline scan'])
    expect(m.store.getTimelineScanConfig('inst1').ephemeral_token_mode).toBe(false)
  })

  it("follows the instance's Ephemeral mode, even before it has a row of its own", () => {
    m.setEphemeral(true)
    expect(m.store.getTimelineScanConfig('inst1').ephemeral_token_mode).toBe(true)
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    expect(m.store.getTimelineScanConfig('inst1').ephemeral_token_mode).toBe(true)
  })

  it("asks for write:reports at sign-in for a reporting rule, but not in the instance's Ephemeral mode, which never widens a token's scope", () => {
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    m.store.createRule('inst1', { name: 'r', enabled: true, mode: 'report', groups: spamRule, report_comment: 'c', forward: false }, 'u1')
    expect(m.store.timelineScanNeedsReports('inst1')).toBe(true)
    m.setEphemeral(true)
    expect(m.store.timelineScanNeedsReports('inst1')).toBe(false)
  })

  it('in ephemeral mode runs only while the account is signed in, and picks up its next sign-in', () => {
    m.setEphemeral(true)
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    const first = m.signIn('mod')
    m.store.setTimelineScanAccount('inst1', first)
    expect(m.store.getConnection('inst1')?.tokenId).toBe(first)
    m.signOut(first)
    expect(m.store.getConnection('inst1')).toBeNull()
    expect(m.store.getTimelineScanAccount('inst1')).toMatchObject({ token_id: first, signed_in: false })

    // Sign-out erased the token; signing in again refills it without choosing again.
    m.tokens.signOutToken(first)
    expect(m.store.getTimelineScanAccount('inst1')).toMatchObject({ token_id: null, username: 'mod' })
    expect(m.signIn('mod', { token: 'again' })).toBe(first)
    expect(m.store.getConnection('inst1')).toMatchObject({ tokenId: first, accessToken: 'again' })
  })

  // The health views judge the account without decrypting; they must agree with what the worker runs as.
  it('judges the account as getConnection would, without decrypting', () => {
    const agree = () => {
      const details = m.store.timelineScanAccountDetails(['inst1']).get('inst1')!
      const conn = m.store.getConnection('inst1')
      expect(details.state === 'ok').toBe(conn !== null)
      if (conn) expect(details.username).toBe(conn.username)
      return details.state
    }
    expect(agree()).toBe('no_account')
    const mod = m.signIn('mod')
    m.store.setTimelineScanAccount('inst1', mod)
    expect(agree()).toBe('ok')
    // Another person's newer sign-in changes nothing.
    m.signIn('other')
    expect(m.store.getConnection('inst1')?.tokenId).toBe(mod)
    m.tokens.signOutToken(mod)
    expect(agree()).toBe('not_signed_in')
    m.signIn('mod', { token: 'again' })
    expect(agree()).toBe('ok')

    m.setEphemeral(true)
    m.signOut(mod)
    expect(agree()).toBe('not_signed_in')
    m.tokens.signOutToken(mod)
    expect(agree()).toBe('not_signed_in')
    m.signIn('mod', { token: 'third' })
    expect(agree()).toBe('ok')
    expect(m.store.getConnection('inst1')).toMatchObject({ tokenId: mod, accessToken: 'third' })
  })

  it('in store mode resumes as the chosen person when they sign in again, never as someone else', () => {
    const mod = m.signIn('mod')
    m.store.setTimelineScanAccount('inst1', mod)
    m.tokens.signOutToken(mod)
    m.signIn('other')
    expect(m.store.getConnection('inst1')).toBeNull()
    expect(m.store.getTimelineScanAccount('inst1')).toMatchObject({ token_id: null, username: 'mod' })
    m.signIn('mod', { token: 'back' })
    expect(m.store.getConnection('inst1')).toMatchObject({ tokenId: mod, accessToken: 'back' })
  })

  it('skips erased and downgraded tokens', () => {
    const tok = m.signIn('mod')
    m.store.setTimelineScanAccount('inst1', tok)
    m.db.prepare('UPDATE tokens SET scope = NULL WHERE id = ?').run(tok)
    expect(m.store.getConnection('inst1')).toBeNull()
    expect(m.tokens.isUsableToken('inst1', tok)).toBe(false)
  })

  it('signs out a released token nothing else needs, but not one someone is signed in with', () => {
    const stored = (id: string) => m.db.prepare(`SELECT 1 FROM tokens WHERE id = ? AND ${m.tokens.storedTokenSql()}`).get(id) !== undefined
    const tok = m.signIn('mod', { signedIn: false })
    m.store.setTimelineScanAccount('inst1', tok)
    m.store.releaseTimelineScanAccount('inst1')
    expect(stored(tok)).toBe(false)

    const live = m.signIn('mod2')
    m.store.setTimelineScanAccount('inst1', live)
    m.store.releaseTimelineScanAccount('inst1')
    expect(stored(live)).toBe(true)
  })

  it('deletes everything for a deleted instance', async () => {
    m.store.setTimelineScanAccount('inst1', m.signIn('r'))
    const ruleId = m.store.createRule('inst1', { name: 'r', enabled: true, mode: 'review', groups: spamRule, report_comment: 'c', forward: false }, 'u1')
    m.store.upsertPost({ instanceId: 'inst1', statusId: '1', statusUrl: null, accountId: 'a', accountAcct: 'a@b', text: 'x' },
      [{ rule_id: ruleId, rule_name: 'r', matched_group: 0 }])
    const { createInstanceDeleter } = await import('../instance-deletion.js')
    createInstanceDeleter({}).deleteInstanceData('inst1', INSTANCE_URL)
    for (const table of ['timeline_scan_config', 'timeline_scan_rules', 'timeline_scan_posts', 'timeline_scan_post_rules']) {
      expect(m.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(0)
    }
  })

  const rule = (id: string) => ({ rule_id: id, rule_name: `rule ${id}`, matched_group: 0 })
  const post = (statusId: string, rules = [rule('r1')], text = `post ${statusId}`) => m.store.upsertPost({
    instanceId: 'inst1', statusId, statusUrl: null, accountId: 'a', accountAcct: 'a@b', text,
  }, rules)!

  it('saves nothing for an instance that no longer exists', () => {
    expect(m.store.upsertPost({
      instanceId: 'gone', statusId: '1', statusUrl: null, accountId: 'a', accountAcct: 'a@b', text: 'x',
    }, [rule('r1')])).toBeNull()
    expect(m.db.prepare('SELECT COUNT(*) AS n FROM timeline_scan_posts').get()).toEqual({ n: 0 })
  })
  const posts = () => m.store.listPosts('inst1')
  const ruleCount = () => (m.db.prepare('SELECT COUNT(*) AS n FROM timeline_scan_post_rules').get() as { n: number }).n

  it('keeps one row per post, adding rules and the latest text as it is edited', () => {
    expect(post('1').newRuleIds).toEqual(['r1'])
    expect(post('1', [rule('r1'), rule('r2')], 'edited').newRuleIds).toEqual(['r2'])
    expect(posts()).toMatchObject([{ status_id: '1', state: 'pending', text_snapshot: 'edited', rules: [rule('r1'), rule('r2')] }])
    expect(posts()[0].edited_at).toEqual(expect.any(Number))
  })

  it('reopens a dismissed post only when a new rule matches it, without keeping its text otherwise', () => {
    const { id } = post('1')
    m.store.setPostState('inst1', id, { state: 'dismissed', decidedBy: 'u1' })
    expect(posts()[0]).toMatchObject({ state: 'dismissed', text_snapshot: null, decided_by: 'u1', decided_at: expect.any(Number) })
    expect(post('1', [rule('r1')], 'edit').state).toBe('dismissed')
    expect(posts()[0].text_snapshot).toBeNull()
    expect(post('1', [rule('r1'), rule('r2')], 'now spam').state).toBe('pending')
    expect(posts()[0]).toMatchObject({ state: 'pending', text_snapshot: 'now spam', decided_by: null })
  })

  it('doesn\'t bring back text an edit arrives for after it was removed', () => {
    const { id } = post('1')
    m.store.setPostState('inst1', id, { state: 'reported', reportId: '9' })
    post('1', [rule('r1')], 'edited while kept')
    expect(posts()[0].text_snapshot).toBe('edited while kept')
    m.db.prepare('UPDATE timeline_scan_posts SET text_snapshot = NULL WHERE id = ?').run(id)
    post('1', [rule('r1')], 'edited after pruning')
    expect(posts()[0]).toMatchObject({ state: 'reported', text_snapshot: null })
  })

  it('filters the review queue and dedupes reports per account', () => {
    const a = post('1').id
    const b = post('2').id
    post('3')
    m.store.setPostState('inst1', a, { state: 'reported', reportId: '9' })
    m.store.setPostState('inst1', b, { state: 'dismissed' })
    m.store.markStatusDeleted('inst1', '3')
    expect(m.store.countPosts('inst1', 'review')).toBe(0)
    expect(m.store.listPosts('inst1', { filter: 'reported' }).map((p) => p.status_id)).toEqual(['1'])
    expect(m.store.accountReportedRecently('inst1', 'a')).toBe(true)
    expect(m.store.accountReportedRecently('inst1', 'other')).toBe(false)
    expect(m.store.statusReported('inst1', '1')).toBe(true)
  })

  it('drops a matched post\'s text when its author deletes it', () => {
    post('1')
    post('2')
    m.store.markStatusDeleted('inst1', '1')
    expect(posts().map((r) => [r.status_id, r.text_snapshot, r.status_deleted_at !== null]))
      .toEqual([['2', 'post 2', false], ['1', null, true]])
  })

  it('prunes posts after 7 days, keeping reported ones without their text for the action log period', () => {
    post('1')
    m.store.setPostState('inst1', post('2').id, { state: 'reported', reportId: '9' })
    const day = 86400
    const created = (m.db.prepare('SELECT created_at FROM timeline_scan_posts LIMIT 1').get() as { created_at: number }).created_at
    m.store.pruneTimelineScanPosts(created + 7 * day - 1)
    expect(posts().map((r) => r.text_snapshot)).toEqual(['post 2', 'post 1'])
    m.store.pruneTimelineScanPosts(created + 7 * day + 1)
    expect(posts().map((r) => [r.status_id, r.text_snapshot])).toEqual([['2', null]])
    expect(ruleCount()).toBe(1)
    m.store.pruneTimelineScanPosts(created + 183 * day + 1)
    expect(posts()).toEqual([])
    expect(ruleCount()).toBe(0)
  })

  it('keeps only the newest posts that weren\'t reported', () => {
    for (const id of ['1', '2', '3', '4']) post(id)
    m.store.setPostState('inst1', post('5').id, { state: 'reported', reportId: '9' })
    m.store.trimPosts('inst1', 2)
    expect(posts().map((r) => r.status_id)).toEqual(['5', '4', '3'])
    expect(ruleCount()).toBe(3)
    m.store.trimPosts('inst1', 2)
    expect(posts()).toHaveLength(3)
  })

  it('is at the match limit once the posts that weren\'t reported fill it', () => {
    post('1')
    m.store.setPostState('inst1', post('2').id, { state: 'reported', reportId: '9' })
    expect(m.store.atMatchLimit('inst1', 2)).toBe(false)
    post('3')
    expect(m.store.atMatchLimit('inst1', 2)).toBe(true)
    post('4')
    expect(m.store.atMatchLimit('inst1', 2)).toBe(true)
    expect(m.store.atMatchLimit('inst2', 2)).toBe(false)
  })

  it('counts checked and matched posts per rule, keeping its counts over a save but dropping counts collected before it', () => {
    const input = { name: 'r', enabled: true, mode: 'review' as const, groups: spamRule, report_comment: '', forward: false }
    const id = m.store.createRule('inst1', input, 'u1')
    const version = () => m.store.getRule('inst1', id)!.updated_at
    const add = (checked: number, matched: number, v: number) =>
      m.store.addRuleCounts('inst1', new Map([[id, { posts_checked: checked, posts_matched: matched, version: v }]]))
    add(300, 9, version())
    expect(m.store.getRule('inst1', id)).toMatchObject({ posts_checked: 300, posts_matched: 9 })

    // A rename, or retyping a condition the same way, keeps the stored counts.
    const before = version()
    m.store.updateRule('inst1', id, { ...input, name: 'renamed', enabled: false })
    m.store.updateRule('inst1', id, { ...input, groups: [[{ ...spamRule[0][0], value: 'Share.Google' }, spamRule[0][1]]] })
    expect(m.store.getRule('inst1', id)).toMatchObject({ posts_checked: 300 })
    // Counts buffered before a save are dropped, as the save may have set new counts; later ones land.
    add(10, 0, before)
    expect(m.store.getRule('inst1', id)).toMatchObject({ posts_checked: 300 })
    add(10, 0, version())
    expect(m.store.getRule('inst1', id)).toMatchObject({ posts_checked: 310 })
    m.store.updateRule('inst1', id, { ...input, groups: [[{ field: 'has_poll', operator: '=', value: 1 }]] })
    expect(m.store.getRule('inst1', id)).toMatchObject({ posts_checked: 0, posts_matched: 0 })
  })

  it('drops counts and posts seen from a stream on the scope before a change, and gives the rules a new version', () => {
    const id = m.store.createRule('inst1', { name: 'r', enabled: true, mode: 'review', groups: spamRule, report_comment: '', forward: false }, 'u1')
    const before = m.store.getRule('inst1', id)!.updated_at
    m.store.setTimelineScanScope('inst1', 'remote')
    const after = m.store.getRule('inst1', id)!.updated_at
    expect(after).toBeGreaterThan(before)
    m.store.addRuleCounts('inst1', new Map([[id, { posts_checked: 30, posts_matched: 1, version: before }]]))
    m.store.addPostsSeen('inst1', 'all', 30)
    expect(m.store.getRule('inst1', id)).toMatchObject({ posts_checked: 0 })
    expect(m.store.getTimelineScanConfig('inst1').posts_seen).toBe(0)
    m.store.addRuleCounts('inst1', new Map([[id, { posts_checked: 5, posts_matched: 0, version: after }]]))
    m.store.addPostsSeen('inst1', 'remote', 5)
    expect(m.store.getRule('inst1', id)).toMatchObject({ posts_checked: 5 })
    expect(m.store.getTimelineScanConfig('inst1').posts_seen).toBe(5)
  })

  it('treats two saves in the same second as different versions', () => {
    const input = { name: 'r', enabled: true, mode: 'review' as const, groups: spamRule, report_comment: '', forward: false }
    const id = m.store.createRule('inst1', input, 'u1')
    const opened = m.store.getRule('inst1', id)!.updated_at
    m.store.updateRule('inst1', id, { ...input, name: 'by B' }, { expectedUpdatedAt: opened })
    expect(m.store.updateRule('inst1', id, { ...input, name: 'by A' }, { expectedUpdatedAt: opened })).toMatchObject({ conflict: true })
  })
})

describe('processStatus', () => {
  let m: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { m = await load() })

  function setup(mode: 'review' | 'report', extraRule = false, scope = FULL) {
    m.store.setTimelineScanAccount('inst1', m.signIn('r', { scope }))
    m.store.createRule('inst1', { name: 'share.google', enabled: true, mode, groups: spamRule, report_comment: 'auto-report: sharegoogle-spam', forward: false }, 'u1')
    if (extraRule) {
      m.store.createRule('inst1', { name: 'mentions', enabled: true, mode, groups: [[{ field: 'mentions_count', operator: '>', value: 1 }]], report_comment: 'auto-report: mentions', forward: true }, 'u1')
    }
    return { conn: m.store.getConnection('inst1')!, rules: m.store.listRules('inst1') }
  }

  const posts = () => m.store.listPosts('inst1')

  it('saves dry-run matches for review without reporting', async () => {
    const { conn, rules } = setup('review', true)
    const fileReport = vi.fn()
    const n = await m.processor.processStatus(conn, rules, spamStatus('1'), { fileReport, budget: new m.processor.ReportBudget() })
    expect(n).toEqual(rules.map((r) => r.id))
    expect(fileReport).not.toHaveBeenCalled()
    expect(posts()).toMatchObject([{
      state: 'pending', status_id: '1', account_acct: 's@bad.example', text_snapshot: 'look share.google/x',
      rules: [{ rule_name: 'share.google', matched_group: 0 }, { rule_name: 'mentions', matched_group: 0 }],
    }])
  })

  it('files one report per post, and one per account a day', async () => {
    const { conn, rules } = setup('report', true)
    const fileReport = vi.fn().mockResolvedValue({ id: 'r1' })
    const opts = { fileReport, budget: new m.processor.ReportBudget() }
    await m.processor.processStatus(conn, rules, spamStatus('1'), opts)
    expect(fileReport).toHaveBeenCalledTimes(1)
    expect(fileReport).toHaveBeenCalledWith(conn, {
      account_id: 'acc1', status_ids: ['1'], comment: 'auto-report: sharegoogle-spam', category: 'spam', forward: false,
    })
    expect(posts()).toMatchObject([{ state: 'reported', report_id: 'r1', report_rule_id: rules[0].id, reported_at: expect.any(Number) }])

    // An edit doesn't report again, and the same account isn't reported again for a day.
    await m.processor.processStatus(conn, rules, spamStatus('1'), opts)
    await m.processor.processStatus(conn, rules, spamStatus('2'), opts)
    expect(fileReport).toHaveBeenCalledTimes(1)
    expect(posts().map((p) => p.state)).toEqual(['duplicate', 'reported'])
    await m.processor.processStatus(conn, rules, spamStatus('3', 'acc2'), opts)
    expect(fileReport).toHaveBeenCalledTimes(2)
  })

  it('leaves a failed report for review, and stops at the hourly cap', async () => {
    const { conn, rules } = setup('report')
    const fileReport = vi.fn().mockRejectedValue(new Error('HTTP 422'))
    await m.processor.processStatus(conn, rules, spamStatus('1'), { fileReport, budget: new m.processor.ReportBudget(() => 1) })
    expect(posts()[0]).toMatchObject({ state: 'failed', error: 'HTTP 422' })
    expect(m.store.countPosts('inst1', 'review')).toBe(1)

    let limit = 1
    const budget = new m.processor.ReportBudget(() => limit)
    const ok = vi.fn().mockResolvedValue({ id: 'r' })
    await m.processor.processStatus(conn, rules, spamStatus('2', 'a2'), { fileReport: ok, budget })
    await m.processor.processStatus(conn, rules, spamStatus('3', 'a3'), { fileReport: ok, budget })
    expect(ok).toHaveBeenCalledTimes(1)
    expect(posts()[0]).toMatchObject({ state: 'failed', error: 'Hourly report limit (1) reached' })
    // A raised limit applies to the next report at once.
    limit = 2
    await m.processor.processStatus(conn, rules, spamStatus('4', 'a4'), { fileReport: ok, budget })
    expect(ok).toHaveBeenCalledTimes(2)
  })

  it('leaves a report for review when the token can\'t file reports', async () => {
    const { conn, rules } = setup('report', false, READ_ONLY)
    const fileReport = vi.fn()
    await m.processor.processStatus(conn, rules, spamStatus('1'), { fileReport, budget: new m.processor.ReportBudget() })
    expect(fileReport).not.toHaveBeenCalled()
    expect(posts()[0]).toMatchObject({ state: 'failed', error: expect.stringContaining('@r\'s token has no permission to file reports') })
  })
})

// A stream that sends nothing and stays open until the supervisor closes it.
const idleStream = () => vi.fn(async (_b: string, _t: string, _scope: string, signal: AbortSignal) => (async function* () {
  if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
  yield new Uint8Array()
})())

type OpenStream = (b: string, t: string, scope: string, signal: AbortSignal) => Promise<AsyncIterable<Uint8Array>>
const deps = (openStream: OpenStream) => ({
  streamingBaseUrl: async (u: string) => u, openStream, fileReport: vi.fn(), canStream: () => true, log: () => {},
})

describe('TimelineScanSupervisor', () => {
  let m: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { m = await load() })

  const choose = (token = 'tok') => m.store.setTimelineScanAccount('inst1', m.signIn('r', { token }))

  it('streams enabled instances, records matches and deletes, and stops when switched off', async () => {
    choose()
    m.store.createRule('inst1', { name: 'r', enabled: true, mode: 'review', groups: spamRule, report_comment: 'c', forward: false }, 'u1')
    m.store.setTimelineScanEnabled('inst1', true, 'u1')

    const body = sse(['update', spamStatus('1')], ['update', { id: '2', content: 'hi', account: { id: 'x' } }], ['delete', '1'])
    const openStream = vi.fn(async (_base: string, _token: string, _scope: string, signal: AbortSignal) => (async function* () {
      yield new TextEncoder().encode(body)
      // Stay open like a live stream until the supervisor closes it.
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    })())
    const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
    sup.sync()
    const posts = () => m.store.listPosts('inst1')
    await vi.waitFor(() => expect(posts()[0]?.status_deleted_at).toEqual(expect.any(Number)))
    expect(openStream).toHaveBeenCalledWith(INSTANCE_URL, 'tok', 'all', expect.any(AbortSignal))
    expect(posts()).toHaveLength(1)
    expect(m.store.getTimelineScanConfig('inst1').stream_status).toBe('connected')

    m.store.setTimelineScanEnabled('inst1', false, 'u1')
    sup.sync()
    expect(sup.instanceIds).toEqual([])
    await vi.waitFor(() => expect(m.store.getTimelineScanConfig('inst1').stream_status).toBe('stopped'))
    expect(m.store.getTimelineScanConfig('inst1').posts_seen).toBe(2)
    expect(m.store.listRules('inst1')[0]).toMatchObject({ posts_checked: 2, posts_matched: 1 })
    await sup.stop()
  })

  it('reconnects with the new token when another account is chosen', async () => {
    choose('old')
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    const openStream = idleStream()
    const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
    sup.sync()
    await vi.waitFor(() => expect(openStream).toHaveBeenCalledTimes(1))
    m.store.setTimelineScanAccount('inst1', m.signIn('r2', { token: 'new' }))
    sup.sync()
    await vi.waitFor(() => expect(openStream).toHaveBeenCalledTimes(2))
    expect(openStream.mock.calls[1][1]).toBe('new')
    await sup.stop()
  })

  it('stops when the chosen token is deleted at sign-out', async () => {
    m.setEphemeral(true)
    const tok = m.signIn('r')
    m.store.setTimelineScanAccount('inst1', tok)
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    const sup = new m.supervisor.TimelineScanSupervisor(deps(idleStream()))
    sup.sync()
    expect(sup.instanceIds).toEqual(['inst1'])
    m.tokens.signOutToken(tok)
    sup.sync()
    expect(sup.instanceIds).toEqual([])
    await sup.stop()
  })

  it('reconnects to the other stream when the scope changes', async () => {
    choose()
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    const openStream = idleStream()
    const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
    sup.sync()
    await vi.waitFor(() => expect(openStream).toHaveBeenCalledTimes(1))
    sup.sync()
    m.store.setTimelineScanScope('inst1', 'remote')
    sup.sync()
    await vi.waitFor(() => expect(openStream).toHaveBeenCalledTimes(2))
    expect(openStream.mock.calls.map((c) => c[2])).toEqual(['all', 'remote'])
    // The replaced stream, ending after its replacement connected, leaves the status alone.
    await vi.waitFor(() => expect(m.store.getTimelineScanConfig('inst1').stream_status).toBe('connected'))
    await new Promise((r) => setTimeout(r, 20))
    expect(m.store.getTimelineScanConfig('inst1').stream_status).toBe('connected')
    await sup.stop()
  })

  it('stops when the plan stops allowing it', async () => {
    choose()
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    let subscribed = true
    const sup = new m.supervisor.TimelineScanSupervisor({ ...deps(idleStream()), canStream: () => subscribed })
    sup.sync()
    expect(sup.instanceIds).toEqual(['inst1'])
    subscribed = false
    sup.sync()
    expect(sup.instanceIds).toEqual([])
    await sup.stop()
  })

  describe('when the stream fails', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }) })
    afterEach(() => { vi.useRealTimers() })

    const config = () => m.store.getTimelineScanConfig('inst1')
    // A stream that stays open until aborted, then fails as fetch does.
    const openUntilAborted = (signal: AbortSignal): AsyncIterable<Uint8Array> => ({
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<Uint8Array>>((_, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        }),
      }),
    })

    it('marks a rejected token as an error, and waits ten minutes before trying it again', async () => {
      const { StreamHttpError } = await import('./stream.js')
      choose()
      m.store.setTimelineScanEnabled('inst1', true, 'u1')
      const openStream = vi.fn(async (): Promise<AsyncIterable<Uint8Array>> => { throw new StreamHttpError(401) })
      const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
      sup.sync()
      await vi.waitFor(() => expect(config().stream_status).toBe('error'))
      expect(config().stream_error).toMatch(/rejected @r's token/)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(openStream).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(openStream).toHaveBeenCalledTimes(2)
      await sup.stop()
    })

    it('reconnects after a network failure or the server closing, saying why', async () => {
      choose()
      m.store.setTimelineScanEnabled('inst1', true, 'u1')
      const openStream = vi.fn()
        .mockRejectedValueOnce(new Error('ECONNRESET'))
        .mockResolvedValueOnce((async function* () { yield new TextEncoder().encode(':thump\n\n') })())
        .mockImplementation(async (_b: string, _t: string, _s: string, signal: AbortSignal) => openUntilAborted(signal))
      const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
      sup.sync()
      await vi.waitFor(() => expect(config()).toMatchObject({ stream_status: 'reconnecting', stream_error: 'ECONNRESET' }))
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.waitFor(() => expect(config().stream_error).toBe('The streaming server closed the connection'))
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.waitFor(() => expect(config().stream_status).toBe('connected'))
      expect(openStream).toHaveBeenCalledTimes(3)
      await sup.stop()
    })

    // Instances inst2..inst{n+1}, each streaming with its own token.
    const enableMany = (n: number) => {
      for (let i = 2; i <= n + 1; i++) {
        const id = `inst${i}`
        m.db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(id, `https://${id}.example`, 'cid', 'csec')
        const tok = m.signIn(`r${i}`)
        m.db.prepare('UPDATE tokens SET instance_id = ? WHERE id = ?').run(id, tok)
        m.store.setTimelineScanAccount(id, tok)
        m.store.setTimelineScanEnabled(id, true, 'u1')
      }
    }

    it('spaces out the first connections after a restart', async () => {
      enableMany(30)
      const openStream = idleStream()
      const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
      sup.sync()
      await vi.advanceTimersByTimeAsync(0)
      expect(openStream).toHaveBeenCalledTimes(1)
      expect(m.store.getTimelineScanConfig('inst31').stream_status).toBe('connecting')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(openStream).toHaveBeenCalledTimes(1 + m.supervisor.CONNECTS_PER_SECOND)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(openStream).toHaveBeenCalledTimes(30)
      await sup.stop()
    })

    it('keeps the reason a stream dropped while it queues to reconnect', async () => {
      enableMany(30)
      const blip = new AbortController()
      const openStream = vi.fn(async (_b: string, _t: string, _s: string, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>> => ({
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<Uint8Array>>((_, reject) => {
            const fail = () => reject(new Error('Network blip'))
            if (blip.signal.aborted) { signal.addEventListener('abort', fail, { once: true }); return }
            blip.signal.addEventListener('abort', fail, { once: true })
          }),
        }),
      }))
      const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
      sup.sync()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(openStream).toHaveBeenCalledTimes(30)
      // Every stream drops at once and, with no jitter, retries at the same moment.
      vi.spyOn(Math, 'random').mockReturnValue(0)
      blip.abort()
      await vi.advanceTimersByTimeAsync(2_500)
      expect(openStream).toHaveBeenCalledTimes(31)
      expect(m.store.getTimelineScanConfig('inst31')).toMatchObject({ stream_status: 'reconnecting', stream_error: 'Network blip' })
      vi.mocked(Math.random).mockRestore()
      await sup.stop()
    })

    it('stops a stream still waiting its turn without connecting it', async () => {
      enableMany(30)
      const openStream = idleStream()
      const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
      sup.sync()
      await vi.advanceTimersByTimeAsync(0)
      await sup.stop()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(openStream).toHaveBeenCalledTimes(1)
    })

    it("gives up its turn without connecting when its token is replaced while it waits, and doesn't hold up the rest", async () => {
      enableMany(30)
      const openStream = idleStream()
      const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
      sup.sync()
      await vi.advanceTimersByTimeAsync(0)
      expect(m.store.getTimelineScanConfig('inst31').stream_status).toBe('connecting')
      // Another account chosen while it waits, before anything tells the supervisor.
      const replacement = m.signIn('r31b')
      m.db.prepare("UPDATE tokens SET instance_id = 'inst31' WHERE id = ?").run(replacement)
      m.store.setTimelineScanAccount('inst31', replacement)
      await vi.advanceTimersByTimeAsync(3_000)
      const urls = openStream.mock.calls.map((c) => c[0])
      expect(urls).not.toContain('https://inst31.example')
      expect(urls).toHaveLength(29)
      await sup.stop()
    })

    it('drops a connection that sends nothing for a minute', async () => {
      choose()
      m.store.setTimelineScanEnabled('inst1', true, 'u1')
      const openStream = vi.fn(async (_b: string, _t: string, _s: string, signal: AbortSignal) => openUntilAborted(signal))
      const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
      sup.sync()
      await vi.waitFor(() => expect(config().stream_status).toBe('connected'))
      // The watchdog checks every quarter of the timeout, so it gives up at 75s, then waits 5s to reconnect.
      await vi.advanceTimersByTimeAsync(m.supervisor.IDLE_TIMEOUT_MS + 16_000)
      expect(config()).toMatchObject({ stream_status: 'reconnecting', stream_error: 'No data from the streaming server for a minute' })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(openStream).toHaveBeenCalledTimes(2)
      await sup.stop()
    })
  })

  it('counts a post it can\'t parse as seen, and carries on', async () => {
    choose()
    m.store.createRule('inst1', { name: 'r', enabled: true, mode: 'review', groups: spamRule, report_comment: 'c', forward: false }, 'u1')
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    const body = sse(['update', '{not json'], ['update', spamStatus('2')])
    const openStream = vi.fn(async (_b: string, _t: string, _s: string, signal: AbortSignal) => (async function* () {
      yield new TextEncoder().encode(body)
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    })())
    const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
    sup.sync()
    await vi.waitFor(() => expect(m.store.listPosts('inst1')).toHaveLength(1))
    await sup.stop()
    expect(m.store.getTimelineScanConfig('inst1').posts_seen).toBe(2)
  })

  it('doesn\'t start with a token that can\'t be read', async () => {
    choose()
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    // Malformed ciphertext, as after a key change: stored, but not readable.
    m.db.prepare("UPDATE tokens SET access_token = substr(access_token, 1, length(access_token) - 4) || 'AAA='").run()
    const openStream = idleStream()
    const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
    sup.sync()
    expect(sup.instanceIds).toEqual([])
    expect(openStream).not.toHaveBeenCalled()
    await sup.stop()
  })

  it('shares one report budget per instance across replaced streams', async () => {
    choose()
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    const sup = new m.supervisor.TimelineScanSupervisor(deps(idleStream()))
    sup.sync()
    const first = m.supervisor.budgetFor('inst1')
    m.store.setTimelineScanScope('inst1', 'remote')
    sup.sync()
    expect(m.supervisor.budgetFor('inst1')).toBe(first)
    await sup.stop()
  })

  it('stops an instance\'s stream at once for deletion', async () => {
    choose()
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    const sup = new m.supervisor.TimelineScanSupervisor(deps(idleStream()))
    sup.start()
    expect(sup.instanceIds).toEqual(['inst1'])
    await m.supervisor.stopTimelineScanStream('inst1')
    expect(sup.instanceIds).toEqual([])
    await sup.stop()
  })
})

describe('connection pacing', () => {
  it('gives each caller the next free turn', async () => {
    const { ConnectGate } = await import('./supervisor.js')
    const gate = new ConnectGate(100)
    expect([gate.reserve(1000), gate.reserve(1000), gate.reserve(1050)].map(t => t.wait)).toEqual([0, 100, 150])
    // Once the queue has drained, the next caller goes at once.
    expect(gate.reserve(5000).wait).toBe(0)
  })

  it('gives released turns back, so new callers do not queue behind stopped streams', async () => {
    const { ConnectGate } = await import('./supervisor.js')
    const gate = new ConnectGate(100)
    const turns = [gate.reserve(1000), gate.reserve(1000), gate.reserve(1000)]
    for (const t of turns.slice(1)) t.release()
    // Only the first turn (at 1000) still holds the queue.
    expect(gate.reserve(1000).wait).toBe(100)
  })

  it('jitters a backoff to between half and all of it', async () => {
    const { jittered } = await import('./supervisor.js')
    expect(jittered(10_000, () => 0)).toBe(5_000)
    expect(jittered(10_000, () => 0.999)).toBe(9_995)
  })
})

describe('timeline scan daily totals', () => {
  let m: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { m = await load() })

  const today = () => m.store.sumDailyStats('inst1', 1)
  const post = (statusId: string, acct = 's@bad.example') => m.store.upsertPost(
    { instanceId: 'inst1', statusId, statusUrl: null, accountId: `a${statusId}`, accountAcct: acct, text: 't' },
    [{ rule_id: 'r1', rule_name: 'r', matched_group: 0 }],
  )!

  it('counts a match once, however often the post is edited', () => {
    post('1')
    post('1')
    post('2')
    expect(today().posts_matched).toBe(2)
    // A post filed from a test run wasn't a stream match.
    m.store.upsertPost({ instanceId: 'inst1', statusId: '3', statusUrl: null, accountId: 'a3', accountAcct: 'x', text: 't' }, [], { countMatch: false })
    expect(today().posts_matched).toBe(2)
  })

  it('counts automatic and manual reports apart, and dismissals', () => {
    m.store.setPostState('inst1', post('1').id, { state: 'reported', reportId: 'x', reportRuleId: 'r1' })
    m.store.setPostState('inst1', post('2').id, { state: 'reported', reportId: 'y', decidedBy: 'u1' })
    m.store.setPostState('inst1', post('3').id, { state: 'reported', reportId: 'z' })
    m.store.setPostState('inst1', post('4').id, { state: 'dismissed', decidedBy: 'u1' })
    m.store.setPostState('inst1', post('5').id, { state: 'failed', error: 'e' })
    expect(today()).toMatchObject({ reports_auto: 1, reports_manual: 2, dismissed: 1 })
  })

  it('sums over a window of UTC days, and across instances by day', () => {
    const now = Date.UTC(2026, 10, 22, 12) / 1000
    m.db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run('inst2', 'https://b.example', 'c', 's')
    m.store.addDailyStats('inst1', { posts_seen: 10 }, now)
    m.store.addDailyStats('inst1', { posts_seen: 5, reports_auto: 1 }, now - 86400)
    m.store.addDailyStats('inst1', { posts_seen: 100 }, now - 7 * 86400)
    m.store.addDailyStats('inst2', { posts_seen: 1 }, now)
    expect(m.store.sumDailyStats('inst1', 7, now)).toMatchObject({ posts_seen: 15, reports_auto: 1 })
    expect(m.store.sumDailyStats('inst1', 30, now).posts_seen).toBe(115)
    expect(m.store.dailyStatsAllInstances(2, now)).toMatchObject([
      { date: '2026-11-21', instances: 1, posts_seen: 5 },
      { date: '2026-11-22', instances: 2, posts_seen: 11 },
    ])
    // Quiet days are there as zeros, so a chart keeps its spacing.
    expect(m.store.dailyStatsAllInstances(9, now).map((d) => d.posts_seen)).toEqual([0, 100, 0, 0, 0, 0, 0, 5, 11])
  })

  it('records nothing for an instance that no longer exists', () => {
    m.store.addDailyStats('gone', { posts_seen: 3 })
    expect(m.db.prepare('SELECT COUNT(*) FROM timeline_scan_daily_stats').pluck().get()).toBe(0)
  })

  it('groups reports by the server they went to', () => {
    m.store.setPostState('inst1', post('1', 'a@Spam.example').id, { state: 'reported', reportId: 'x', reportRuleId: 'r1' })
    m.store.setPostState('inst1', post('2', 'b@spam.example').id, { state: 'reported', reportId: 'y', decidedBy: 'u1' })
    m.store.setPostState('inst1', post('3', 'local').id, { state: 'reported', reportId: 'z', reportRuleId: 'r1' })
    m.store.setPostState('inst1', post('4', 'c@other.example').id, { state: 'dismissed', decidedBy: 'u1' })
    m.store.setPostState('inst1', post('5', '').id, { state: 'reported', reportId: 'w', decidedBy: 'u1' })
    expect(m.store.reportsByDestination(30)).toEqual([
      { kind: 'remote', domain: 'spam.example', reports_auto: 1, reports_manual: 1, instances: 1 },
      { kind: 'local', domain: null, reports_auto: 1, reports_manual: 0, instances: 1 },
      { kind: 'unknown', domain: null, reports_auto: 0, reports_manual: 1, instances: 1 },
    ])
  })

  it('counts a state change once, and nothing for a post that is gone', () => {
    const p = post('1')
    m.store.setPostState('inst1', p.id, { state: 'dismissed', decidedBy: 'u1' })
    m.store.setPostState('inst1', p.id, { state: 'dismissed', decidedBy: 'u1' })
    m.store.setPostState('inst1', 9999, { state: 'reported', reportId: 'x' })
    expect(today()).toMatchObject({ posts_matched: 1, dismissed: 1, reports_manual: 0 })
  })

  it('counts a dismissed post back in review as a new match', () => {
    const p = post('1')
    m.store.setPostState('inst1', p.id, { state: 'dismissed', decidedBy: 'u1' })
    m.store.upsertPost(
      { instanceId: 'inst1', statusId: '1', statusUrl: null, accountId: 'a1', accountAcct: 's@bad.example', text: 'edited' },
      [{ rule_id: 'r2', rule_name: 'other', matched_group: 0 }],
    )
    m.store.setPostState('inst1', p.id, { state: 'dismissed', decidedBy: 'u1' })
    expect(today()).toMatchObject({ posts_matched: 2, dismissed: 2 })
  })

  it('lists every switched-on instance\'s status in one go', () => {
    m.db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run('inst2', 'https://b.example', 'c', 's')
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    m.store.setTimelineScanEnabled('inst2', true, 'u1')
    post('1')
    m.store.setPostState('inst1', post('2').id, { state: 'dismissed', decidedBy: 'u1' })
    m.store.addDailyStats('inst1', { posts_seen: 9 })
    const rows = m.store.listTimelineScanStatus()
    expect(rows.map((r) => [r.config.instance_id, r.instance_url, r.review_count, r.at_match_limit, r.stats_7d.posts_seen])).toEqual([
      ['inst1', INSTANCE_URL, 1, false, 9],
      ['inst2', 'https://b.example', 0, false, 0],
    ])
    expect(rows[0].stats_7d).toMatchObject({ posts_matched: 2, dismissed: 1 })
  })

  it('works out each instance\'s account state in one go', () => {
    m.db.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run('inst2', 'https://b.example', 'c', 's')
    m.store.setTimelineScanAccount('inst1', m.signIn('r'))
    m.store.setTimelineScanEnabled('inst2', true, 'u1')
    expect(Object.fromEntries([...m.store.timelineScanAccountDetails(['inst1', 'inst2', 'nope'])].map(([id, d]) => [id, d.state])))
      .toEqual({ inst1: 'ok', inst2: 'no_account', nope: 'no_account' })
  })

  it('prunes daily totals after 400 days', () => {
    const now = Date.UTC(2026, 10, 22, 12) / 1000
    m.store.addDailyStats('inst1', { posts_seen: 1 }, now - 401 * 86400)
    m.store.addDailyStats('inst1', { posts_seen: 2 }, now - 399 * 86400)
    m.store.pruneTimelineScanDailyStats(now)
    expect(m.db.prepare('SELECT posts_seen FROM timeline_scan_daily_stats').pluck().all()).toEqual([2])
  })

  it('tells what became of each rule\'s recent matches', () => {
    m.store.setPostState('inst1', post('1').id, { state: 'dismissed', decidedBy: 'u1' })
    m.store.setPostState('inst1', post('2').id, { state: 'reported', reportId: 'x', reportRuleId: 'r1' })
    post('3')
    m.store.setPostState('inst1', post('4').id, { state: 'duplicate' })
    expect(m.store.ruleOutcomes('inst1', 7)).toEqual([{ rule_id: 'r1', matched: 4, reported: 1, duplicate: 1, dismissed: 1, pending: 1 }])
  })

  it('counts posts skipped at the hourly report limit', async () => {
    m.store.setTimelineScanAccount('inst1', m.signIn('r'))
    m.store.createRule('inst1', { name: 'r', enabled: true, mode: 'report', groups: spamRule, report_comment: 'c', forward: false }, 'u1')
    const conn = m.store.getConnection('inst1')!
    const opts = { fileReport: vi.fn().mockResolvedValue({ id: 'r' }), budget: new m.processor.ReportBudget(() => 1) }
    const rules = m.store.listRules('inst1')
    await m.processor.processStatus(conn, rules, spamStatus('1', 'a1'), opts)
    await m.processor.processStatus(conn, rules, spamStatus('2', 'a2'), opts)
    expect(today()).toMatchObject({ posts_matched: 2, reports_auto: 1, report_limit_hits: 1 })
  })

  it('has the supervisor rate posts only once connected, writing the rate only when it changes', async () => {
    m.store.setTimelineScanAccount('inst1', m.signIn('r'))
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    let connect!: () => void
    const connected = new Promise<void>((resolve) => { connect = resolve })
    const openStream = vi.fn(async (_b: string, _t: string, _s: string, signal: AbortSignal) => {
      await connected
      return (async function* () {
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
        yield new Uint8Array()
      })()
    })
    const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
    sup.sync()
    await vi.waitFor(() => expect(openStream).toHaveBeenCalled())
    // Still connecting: no rate yet, rather than one diluted by the wait.
    sup.sync()
    expect(m.store.getTimelineScanConfig('inst1').stream_posts_per_minute).toBeNull()

    connect()
    await vi.waitFor(() => expect(m.store.getTimelineScanConfig('inst1').stream_status).toBe('connected'))
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 30_000)
    sup.sync()
    expect(m.store.getTimelineScanConfig('inst1').stream_posts_per_minute).toBe(0)
    // Unchanged at the next sync, so it isn't written again.
    m.store.setStreamRate('inst1', 99)
    clock.mockReturnValue(start + 60_000)
    sup.sync()
    expect(m.store.getTimelineScanConfig('inst1').stream_posts_per_minute).toBe(99)
    clock.mockRestore()
    await sup.stop()
  })

  it('has the supervisor count posts seen and check in for its streams', async () => {
    m.store.setTimelineScanAccount('inst1', m.signIn('r'))
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    const body = sse(['update', { id: '1', content: 'hi', account: { id: 'x' } }], ['update', { id: '2', content: 'yo', account: { id: 'y' } }])
    const openStream = vi.fn(async (_b: string, _t: string, _s: string, signal: AbortSignal) => (async function* () {
      yield new TextEncoder().encode(body)
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    })())
    const sup = new m.supervisor.TimelineScanSupervisor(deps(openStream))
    sup.sync()
    expect(m.store.getTimelineScanConfig('inst1').stream_heartbeat_at).toEqual(expect.any(Number))
    await vi.waitFor(() => expect(m.store.getTimelineScanConfig('inst1').stream_status).toBe('connected'))
    // Ten connected seconds pass before the next sync flushes them.
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 10_500)
    sup.sync()
    expect(today().connected_seconds).toBe(10)
    clock.mockRestore()
    expect(m.store.getTimelineScanConfig('inst1').stream_posts_per_minute).toEqual(expect.any(Number))
    await sup.stop()
    expect(today().posts_seen).toBe(2)
    // A stopped stream has no current rate.
    expect(m.store.getTimelineScanConfig('inst1').stream_posts_per_minute).toBeNull()
  })
})

describe('timelineScanBlocker', () => {
  let m: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { m = await load() })

  it('names the first reason timeline scan can\'t run, or null when it can', async () => {
    const { timelineScanBlocker, timelineScanRunnable } = await import('./runnable.js')
    const { setEntitlementsHook, getScannerEntitlements } = await import('../entitlements-hooks.js')
    expect(timelineScanBlocker('inst1')).toBe('off')
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    expect(timelineScanBlocker('inst1')).toBe('no_account')
    const token = m.signIn('r', { signedIn: false })
    m.store.setTimelineScanAccount('inst1', token)
    m.store.setTimelineScanEnabled('inst1', true, 'u1')
    m.setEphemeral(true)
    expect(timelineScanBlocker('inst1')).toBe('not_signed_in')
    m.setEphemeral(false)
    expect(timelineScanRunnable('inst1')).toBe(true)
    // One that won't decrypt passes the read-only check, but not the runnable one.
    const stored = m.db.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(token)
    m.db.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run('enc:v1:not-ciphertext', token)
    expect(timelineScanBlocker('inst1')).toBeNull()
    expect(timelineScanRunnable('inst1')).toBe(false)
    m.db.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run(stored, token)
    // Chosen, but the token was erased: waiting for them to sign in again.
    m.db.prepare("UPDATE tokens SET access_token = ? WHERE id = ?").run(m.tokens.ERASED_CREDENTIAL, token)
    expect(timelineScanBlocker('inst1')).toBe('not_signed_in')
    const defaults = getScannerEntitlements('inst1')
    setEntitlementsHook(() => ({ ...defaults, timelineScanEnabled: false }))
    expect(timelineScanBlocker('inst1')).toBe('plan')
    setEntitlementsHook(null)
  })
})
