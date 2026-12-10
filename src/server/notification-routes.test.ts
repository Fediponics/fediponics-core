import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// All dispatch paths in these tests stub the SSRF helper + fetch so no real
// network or DNS calls happen.
vi.mock('./ssrf.js', async () => {
  const actual = await vi.importActual<typeof import('./ssrf.js')>('./ssrf.js')
  return { ...actual, assertPublicHostname: vi.fn().mockResolvedValue(undefined) }
})

async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), db, seedSession }
}

describe('POST /api/notifications/channels — validation', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('rejects non-https webhook URLs', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ kind: 'slack', label: 'x', webhook_url: 'http://hooks.slack.com/services/X' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/https/i)
  })

  it('rejects unknown kinds', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ kind: 'irc', label: 'x', webhook_url: 'https://hooks.slack.com/services/X' })
    expect(res.status).toBe(400)
  })

  it('rejects empty labels', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ kind: 'slack', label: '   ', webhook_url: 'https://hooks.slack.com/services/X' })
    expect(res.status).toBe(400)
  })

  it('creates a channel and returns the preview, not the raw URL', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ kind: 'slack', label: 'mod-log', webhook_url: 'https://hooks.slack.com/services/T/B/SECRET' })
    expect(res.status).toBe(200)
    expect(res.body.channel.label).toBe('mod-log')
    expect(res.body.channel.webhook_url_preview).not.toContain('SECRET')
    expect('webhook_url' in res.body.channel).toBe(false)
    expect(res.body.channel.events).toEqual(['scanner_action'])
  })

  it('creates a channel subscribed to account_registered only', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ kind: 'slack', label: 'signups', webhook_url: 'https://hooks.slack.com/services/X', events: ['account_registered'] })
    expect(res.status).toBe(200)
    expect(res.body.channel.events).toEqual(['account_registered'])
  })

  it('rejects an empty events array', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ kind: 'slack', label: 'x', webhook_url: 'https://hooks.slack.com/services/X', events: [] })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/events/i)
  })

  it('rejects an unknown event kind', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ kind: 'slack', label: 'x', webhook_url: 'https://hooks.slack.com/services/X', events: ['literally_anything'] })
    expect(res.status).toBe(400)
  })
})

describe('PATCH /api/notifications/channels — validation', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('rejects non-https webhook URLs on update too', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')

    const res = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ webhook_url: 'http://hooks.slack.com/services/X' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/https/i)

    // And the stored URL was NOT replaced.
    const dispatch = await env.db.listEnabledNotificationChannelsForDispatch(instanceId, 'scanner_action')
    expect(dispatch[0].webhook_url).toBe('https://hooks.slack.com/services/X')
  })

  it('updates the events subscription', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')

    const res = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ events: ['scanner_action', 'account_registered'] })
    expect(res.status).toBe(200)
    expect(res.body.channel.events.sort()).toEqual(['account_registered', 'scanner_action'])
  })

  it('rejects an empty events array on update', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')

    const res = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ events: [] })
    expect(res.status).toBe(400)
  })
})

describe('PATCH/DELETE /api/notifications/channels — cross-tenant safety', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 404 when one instance attempts to PATCH another instance\'s channel', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    const created = await env.db.addNotificationChannel(b.instanceId, 'slack', 'theirs', 'https://hooks.slack.com/services/B')

    const res = await request(env.app)
      .patch(`/api/notifications/channels/${created.id}`)
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')
      .send({ label: 'hijacked' })
    expect(res.status).toBe(404)

    // And the target channel is untouched.
    const stillTheirs = (await env.db.listNotificationChannels(b.instanceId))[0]
    expect(stillTheirs.label).toBe('theirs')
  })

  it('returns 404 when one instance attempts to DELETE another instance\'s channel', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    const created = await env.db.addNotificationChannel(b.instanceId, 'slack', 'theirs', 'https://hooks.slack.com/services/B')

    const res = await request(env.app)
      .delete(`/api/notifications/channels/${created.id}`)
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')
    expect(res.status).toBe(404)
    expect(await env.db.listNotificationChannels(b.instanceId)).toHaveLength(1)
  })

  it('returns 404 when one instance attempts to /test another instance\'s channel', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    const created = await env.db.addNotificationChannel(b.instanceId, 'slack', 'theirs', 'https://hooks.slack.com/services/B')

    const res = await request(env.app)
      .post(`/api/notifications/channels/${created.id}/test`)
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')
    expect(res.status).toBe(404)
  })
})

describe('GET /api/notifications/channels', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns an empty array for a fresh instance', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/notifications/channels').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.channels).toEqual([])
  })

  it('does not include webhook_url in the list response', async () => {
    const { cookie, instanceId } = await env.seedSession()
    await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/SECRET')
    const res = await request(env.app).get('/api/notifications/channels').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect('webhook_url' in res.body.channels[0]).toBe(false)
  })

  it('does not leak channels from other instances', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    await env.db.addNotificationChannel(a.instanceId, 'slack', 'mine', 'https://hooks.slack.com/services/A')
    await env.db.addNotificationChannel(b.instanceId, 'discord', 'theirs', 'https://discord.com/api/webhooks/B/Y')

    const res = await request(env.app).get('/api/notifications/channels').set('Cookie', a.cookie)
    expect(res.status).toBe(200)
    expect(res.body.channels).toHaveLength(1)
    expect(res.body.channels[0].label).toBe('mine')
  })
})

describe('GET /api/notifications/channels/:id', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('never returns the saved webhook_url', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/T/B/SECRET')
    const res = await request(env.app)
      .get(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.channel.label).toBe('x')
    expect(JSON.stringify(res.body)).not.toContain('SECRET')
  })

  it('returns 404 for another instance\'s channel', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    const ch = await env.db.addNotificationChannel(b.instanceId, 'slack', 'theirs', 'https://hooks.slack.com/services/B')
    const res = await request(env.app)
      .get(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', a.cookie)
    expect(res.status).toBe(404)
  })
})

describe('matrix channels', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  const hs = 'https://matrix.example.org'

  it('rejects a matrix channel with a missing/invalid room ID', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ kind: 'matrix', label: 'mods', webhook_url: hs, room: '#alias:example.org', token: 'syt_x' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/room/i)
  })

  it('rejects a matrix channel with no token', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ kind: 'matrix', label: 'mods', webhook_url: hs, room: '!abc:example.org' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/token/i)
  })

  it('creates a matrix channel and never leaks the token in list/preview', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ kind: 'matrix', label: 'mods', webhook_url: hs, room: '!abc:example.org', token: 'syt_secret' })
    expect(res.status).toBe(200)
    expect(res.body.channel.matrix_room).toBe('!abc:example.org')
    expect(JSON.stringify(res.body.channel)).not.toContain('syt_secret')

    const list = await request(env.app).get('/api/notifications/channels').set('Cookie', cookie)
    expect(JSON.stringify(list.body)).not.toContain('syt_secret')

    const one = await request(env.app).get(`/api/notifications/channels/${res.body.channel.id}`).set('Cookie', cookie)
    expect(one.body.channel.matrix_room).toBe('!abc:example.org')
    expect(JSON.stringify(one.body)).not.toContain('syt_secret')

    // Sanity: the stored token round-trips through the DB layer too.
    const stored = (await env.db.getNotificationChannel(res.body.channel.id, instanceId))!
    expect(stored.config).toEqual({ room: '!abc:example.org', token: 'syt_secret' })
  })

  it('merges a partial room-only edit onto the existing config', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'matrix', 'mods', hs, { room: '!old:example.org', token: 'syt_keep' })
    const res = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ room: '!new:example.org' })
    expect(res.status).toBe(200)
    const stored = (await env.db.getNotificationChannel(ch.id, instanceId))!
    expect(stored.config).toEqual({ room: '!new:example.org', token: 'syt_keep' })
  })

  it('refuses a homeserver change without the token, so the saved one is never sent elsewhere', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'matrix', 'mods', hs, { room: '!abc:example.org', token: 'syt_keep' })
    const refused = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ webhook_url: 'https://attacker.example' })
    expect(refused.status).toBe(400)
    expect((await env.db.getNotificationChannel(ch.id, instanceId))!.webhook_url).toBe(hs)

    const ok = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ webhook_url: 'https://matrix.other.org', token: 'syt_new' })
    expect(ok.status).toBe(200)
    expect((await env.db.getNotificationChannel(ch.id, instanceId))!.config?.token).toBe('syt_new')
  })

  it('rejects room/token edits on a non-matrix channel', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
    const res = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ room: '!abc:example.org' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/can only be set on a Matrix channel/i)
  })

  it('trims whitespace from room and token on POST', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/notifications/channels')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ kind: 'matrix', label: 'mods', webhook_url: hs, room: '!abc:example.org', token: '  syt_secret  ' })
    expect(res.status).toBe(200)
    const stored = (await env.db.getNotificationChannel(res.body.channel.id, instanceId))!
    expect(stored.config?.token).toBe('syt_secret')
  })

  it('trims whitespace from token on PATCH', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'matrix', 'mods', hs, { room: '!abc:example.org', token: 'syt_original' })
    const res = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ token: '  syt_new  ' })
    expect(res.status).toBe(200)
    const stored = (await env.db.getNotificationChannel(ch.id, instanceId))!
    expect(stored.config?.token).toBe('syt_new')
  })

  it('returns 400 with a config-specific error when a Matrix channel has null config', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'matrix', 'mods', hs, { room: '!abc:example.org', token: 'syt_x' })
    env.db.default.prepare('UPDATE notification_channels SET config = NULL WHERE id = ?').run(ch.id)
    const res = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ room: '!new:example.org' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/missing|re-add/i)
    expect(res.body.error).not.toMatch(/can only be set/i)
  })

  it('returns 500 when the Matrix channel config ciphertext is corrupt', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = await env.db.addNotificationChannel(instanceId, 'matrix', 'mods', hs, { room: '!abc:example.org', token: 'syt_x' })
    env.db.default.prepare('UPDATE notification_channels SET config = ? WHERE id = ?').run('not-valid-ciphertext', ch.id)
    const res = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ room: '!new:example.org' })
    expect(res.status).toBe(500)
    expect(res.body.error).toMatch(/Failed to read channel data/i)
  })
})
