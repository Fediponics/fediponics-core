import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.MASTO_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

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
  })
})

describe('PATCH /api/notifications/channels — validation', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('rejects non-https webhook URLs on update too', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')

    const res = await request(env.app)
      .patch(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ webhook_url: 'http://hooks.slack.com/services/X' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/https/i)

    // And the stored URL was NOT replaced.
    const dispatch = env.db.listEnabledNotificationChannelsForDispatch(instanceId)
    expect(dispatch[0].webhook_url).toBe('https://hooks.slack.com/services/X')
  })
})

describe('PATCH/DELETE /api/notifications/channels — cross-tenant safety', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 404 when one instance attempts to PATCH another instance\'s channel', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    const created = env.db.addNotificationChannel(b.instanceId, 'slack', 'theirs', 'https://hooks.slack.com/services/B')

    const res = await request(env.app)
      .patch(`/api/notifications/channels/${created.id}`)
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')
      .send({ label: 'hijacked' })
    expect(res.status).toBe(404)

    // And the target channel is untouched.
    const stillTheirs = env.db.listNotificationChannels(b.instanceId)[0]
    expect(stillTheirs.label).toBe('theirs')
  })

  it('returns 404 when one instance attempts to DELETE another instance\'s channel', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    const created = env.db.addNotificationChannel(b.instanceId, 'slack', 'theirs', 'https://hooks.slack.com/services/B')

    const res = await request(env.app)
      .delete(`/api/notifications/channels/${created.id}`)
      .set('Cookie', a.cookie)
      .set('x-requested-with', 'test')
    expect(res.status).toBe(404)
    expect(env.db.listNotificationChannels(b.instanceId)).toHaveLength(1)
  })

  it('returns 404 when one instance attempts to /test another instance\'s channel', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    const created = env.db.addNotificationChannel(b.instanceId, 'slack', 'theirs', 'https://hooks.slack.com/services/B')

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
    env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/SECRET')
    const res = await request(env.app).get('/api/notifications/channels').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect('webhook_url' in res.body.channels[0]).toBe(false)
  })

  it('does not leak channels from other instances', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    env.db.addNotificationChannel(a.instanceId, 'slack', 'mine', 'https://hooks.slack.com/services/A')
    env.db.addNotificationChannel(b.instanceId, 'discord', 'theirs', 'https://discord.com/api/webhooks/B/Y')

    const res = await request(env.app).get('/api/notifications/channels').set('Cookie', a.cookie)
    expect(res.status).toBe(200)
    expect(res.body.channels).toHaveLength(1)
    expect(res.body.channels[0].label).toBe('mine')
  })
})

describe('GET /api/notifications/channels/:id', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns the full webhook_url to the owner', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const ch = env.db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/T/B/SECRET')
    const res = await request(env.app)
      .get(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.channel.webhook_url).toBe('https://hooks.slack.com/services/T/B/SECRET')
  })

  it('returns 404 for another instance\'s channel', async () => {
    const a = await env.seedSession({ instanceUrl: 'https://a.test' })
    const b = await env.seedSession({ instanceUrl: 'https://b.test' })
    const ch = env.db.addNotificationChannel(b.instanceId, 'slack', 'theirs', 'https://hooks.slack.com/services/B')
    const res = await request(env.app)
      .get(`/api/notifications/channels/${ch.id}`)
      .set('Cookie', a.cookie)
    expect(res.status).toBe(404)
  })
})
