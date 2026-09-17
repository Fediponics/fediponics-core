import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), db, seedSession }
}

describe('Webhook config routes', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => {
    env = await loadApp()
    delete process.env.APP_URL
  })
  afterEach(() => { delete process.env.APP_URL })

  it('GET /status returns webhook_active=false and no url when no secret is stored', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .get('/api/webhook/status')
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.webhook_active).toBe(false)
    expect(res.body.webhook_base_url_configured).toBe(false)
  })

  it('GET /status returns webhook_active=true after a secret has been saved', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.setInstanceSetting('https://test.social', 'webhook_secret', 'my-secret')
    const res = await request(env.app)
      .get('/api/webhook/status')
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.webhook_active).toBe(true)
    void instanceId
  })

  it('GET /status includes a webhook_url when APP_URL is configured', async () => {
    process.env.APP_URL = 'https://app.example.com'
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .get('/api/webhook/status')
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.webhook_base_url_configured).toBe(true)
    expect(res.body.webhook_url).toBe(`https://app.example.com/webhooks/${instanceId}`)
  })

  it('POST /secret saves the secret (encrypted) and returns ok', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/webhook/secret')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ secret: 'abc123' })
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(env.db.getInstanceSetting('https://test.social', 'webhook_secret')).toBe('abc123')
  })

  it('POST /secret returns 400 when secret is missing', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/webhook/secret')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({})
    expect(res.status).toBe(400)
  })

  it('POST /secret returns 400 when secret is empty or whitespace-only', async () => {
    const { cookie } = await env.seedSession()
    for (const secret of ['', '   ']) {
      const res = await request(env.app)
        .post('/api/webhook/secret')
        .set('Cookie', cookie).set('x-requested-with', 'test')
        .send({ secret })
      expect(res.status).toBe(400)
    }
  })

  it('POST /disable clears the webhook secret', async () => {
    const { cookie } = await env.seedSession()
    env.db.setInstanceSetting('https://test.social', 'webhook_secret', 'was-set')
    expect(env.db.getInstanceSetting('https://test.social', 'webhook_secret')).toBe('was-set')

    const res = await request(env.app)
      .post('/api/webhook/disable')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(env.db.getInstanceSetting('https://test.social', 'webhook_secret')).toBeNull()
  })

  it('GET /deliveries returns recorded deliveries for the session instance, newest first', async () => {
    const { cookie, instanceId } = await env.seedSession()
    await env.db.recordWebhookDelivery(instanceId, {
      event: 'account.created', username: 'alice', signaturePresent: true, signatureValid: true, outcome: 'processed',
    })
    await env.db.recordWebhookDelivery(instanceId, {
      event: null, username: null, signaturePresent: true, signatureValid: false, outcome: 'bad_signature',
    })
    const res = await request(env.app)
      .get('/api/webhook/deliveries')
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.deliveries).toHaveLength(2)
    expect(res.body.deliveries[0]).toMatchObject({ outcome: 'bad_signature' })
    expect(res.body.deliveries[1]).toMatchObject({ outcome: 'processed', username: 'alice' })
  })

  it('GET /deliveries is scoped per instance', async () => {
    const { instanceId: instanceIdA } = await env.seedSession({ instanceUrl: 'https://a.social' })
    await env.db.recordWebhookDelivery(instanceIdA, {
      event: 'account.created', username: 'alice', signaturePresent: true, signatureValid: true, outcome: 'processed',
    })
    const { cookie: cookieB } = await env.seedSession({ instanceUrl: 'https://b.social' })
    const res = await request(env.app)
      .get('/api/webhook/deliveries')
      .set('Cookie', cookieB)
    expect(res.status).toBe(200)
    expect(res.body.deliveries).toEqual([])
  })

  it('is scoped per instance', async () => {
    const { cookie: cookieA } = await env.seedSession({ instanceUrl: 'https://a.social' })
    await request(env.app)
      .post('/api/webhook/secret')
      .set('Cookie', cookieA).set('x-requested-with', 'test')
      .send({ secret: 'secret-a' })

    const { cookie: cookieB } = await env.seedSession({ instanceUrl: 'https://b.social' })
    const res = await request(env.app).get('/api/webhook/status').set('Cookie', cookieB)
    expect(res.body.webhook_active).toBe(false)
  })
})
