import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'

const onboardAccountNowSpy = vi.fn()
vi.mock('./onboarding-scanner.js', async () => {
  const actual = await vi.importActual<typeof import('./onboarding-scanner.js')>('./onboarding-scanner.js')
  return { ...actual, onboardAccountNow: onboardAccountNowSpy }
})

async function loadApp() {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), db, rawDb: db.default, seedSession }
}

type Env = Awaited<ReturnType<typeof loadApp>>

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

describe('onboarding post images', () => {
  let env: Env
  let cookie: string
  let postId: number
  beforeEach(async () => {
    env = await loadApp()
    const seeded = await env.seedSession()
    cookie = seeded.cookie
    postId = env.db.createOnboardingPost(seeded.instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true }).id
  })

  const upload = (id: number | string, file: { data: Buffer; type: string } | null, fields: Record<string, string> = {}, as = cookie) => {
    let req = request(env.app).post(`/api/onboarding/posts/${id}/media`).set('Cookie', as).set('x-requested-with', 'test')
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v)
    if (file) req = req.attach('file', file.data, { filename: 'img', contentType: file.type })
    return req
  }

  it('stores an uploaded image with its alt text and serves it back with its type', async () => {
    const res = await upload(postId, { data: PNG, type: 'image/png' }, { alt_text: '  A seedling  ' })
    expect(res.status).toBe(200)
    expect(res.body.post.media_alt_text).toBe('A seedling')

    const img = await request(env.app).get(`/api/onboarding/posts/${postId}/media`).set('Cookie', cookie).buffer(true)
    expect(img.status).toBe(200)
    expect(img.headers['content-type']).toBe('image/png')
    expect(img.headers['cache-control']).toBe('private, max-age=60')
    expect(Buffer.compare(img.body as Buffer, PNG)).toBe(0)
  })

  it.each(['image/svg+xml', 'text/html', 'application/octet-stream'])('refuses a %s upload', async (type) => {
    const res = await upload(postId, { data: Buffer.from('<svg onload="alert(1)"/>'), type })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/JPEG, PNG, GIF, or WebP/)
    const img = await request(env.app).get(`/api/onboarding/posts/${postId}/media`).set('Cookie', cookie)
    expect(img.status).toBe(404)
  })

  it('refuses an image over 5MB', async () => {
    const res = await upload(postId, { data: Buffer.alloc(5 * 1024 * 1024 + 1), type: 'image/png' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/5MB or smaller/)
  })

  it('refuses alt text over the limit', async () => {
    const { MAX_ALT_TEXT_LENGTH } = await import('../shared/onboarding-limits.js')
    const res = await upload(postId, { data: PNG, type: 'image/png' }, { alt_text: 'x'.repeat(MAX_ALT_TEXT_LENGTH + 1) })
    expect(res.status).toBe(400)
  })

  it('re-describes an existing image with alt text alone', async () => {
    await upload(postId, { data: PNG, type: 'image/png' }, { alt_text: 'Old' })
    const res = await upload(postId, null, { alt_text: 'New' })
    expect(res.status).toBe(200)
    expect(res.body.post.media_alt_text).toBe('New')
  })

  it('needs a file or alt text, and alt text alone needs an image to describe', async () => {
    expect((await upload(postId, null)).status).toBe(400)
    expect((await upload(postId, null, { alt_text: 'No image yet' })).status).toBe(404)
  })

  it('removes the image', async () => {
    await upload(postId, { data: PNG, type: 'image/png' })
    const res = await request(env.app).delete(`/api/onboarding/posts/${postId}/media`).set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect((await request(env.app).get(`/api/onboarding/posts/${postId}/media`).set('Cookie', cookie)).status).toBe(404)
  })

  it('keeps one instance out of another\'s post images', async () => {
    await upload(postId, { data: PNG, type: 'image/png' })
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })

    expect((await request(env.app).get(`/api/onboarding/posts/${postId}/media`).set('Cookie', other.cookie)).status).toBe(404)
    expect((await upload(postId, { data: PNG, type: 'image/gif' }, {}, other.cookie)).status).toBe(404)
    expect((await request(env.app).delete(`/api/onboarding/posts/${postId}/media`).set('Cookie', other.cookie).set('x-requested-with', 'test')).status).toBe(404)
    // Still the owner's image, untouched.
    const img = await request(env.app).get(`/api/onboarding/posts/${postId}/media`).set('Cookie', cookie)
    expect(img.headers['content-type']).toBe('image/png')
  })

  it.each(['get', 'post', 'delete'] as const)('rejects an invalid post id (%s)', async (method) => {
    const res = await request(env.app)[method]('/api/onboarding/posts/abc/media').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(400)
  })
})

describe('POST /queue/:id/onboard-now', () => {
  let env: Env
  beforeEach(async () => { env = await loadApp(); onboardAccountNowSpy.mockReset() })

  async function queued() {
    const seeded = await env.seedSession()
    env.db.enqueueOnboardingSignup(seeded.instanceId, { accountId: 'acct-1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
    const { id } = env.rawDb.prepare("SELECT id FROM onboarding_signup_queue WHERE account_id = 'acct-1'").get() as { id: number }
    return { ...seeded, queueId: id }
  }
  const onboardNow = (queueId: number, cookie: string, body: object = {}) =>
    request(env.app).post(`/api/onboarding/queue/${queueId}/onboard-now`).set('Cookie', cookie).set('x-requested-with', 'test').send(body)

  it('sends this account\'s posts now, without forcing re-sends unless asked', async () => {
    const { cookie, instanceId, queueId } = await queued()
    onboardAccountNowSpy.mockResolvedValue({ ok: true, sent: 2, skipReason: null })

    const res = await onboardNow(queueId, cookie)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, sent: 2, skip_reason: null })
    expect(onboardAccountNowSpy).toHaveBeenCalledWith(instanceId, 'acct-1', { force: false })
  })

  it('forces re-sends only for a literal true', async () => {
    const { cookie, instanceId, queueId } = await queued()
    onboardAccountNowSpy.mockResolvedValue({ ok: true, sent: 1, skipReason: null })

    await onboardNow(queueId, cookie, { force: 'true' })
    expect(onboardAccountNowSpy).toHaveBeenLastCalledWith(instanceId, 'acct-1', { force: false })
    await onboardNow(queueId, cookie, { force: true })
    expect(onboardAccountNowSpy).toHaveBeenLastCalledWith(instanceId, 'acct-1', { force: true })
  })

  it('reports a failure with its status and how many went out', async () => {
    const { cookie, queueId } = await queued()
    onboardAccountNowSpy.mockResolvedValue({ ok: false, error: 'Rate limited mid-send; some posts may not have gone out.', sent: 1 })

    const res = await onboardNow(queueId, cookie)

    expect(res.status).toBe(429)
    expect(res.body).toEqual({ error: 'Rate limited mid-send; some posts may not have gone out.', sent: 1 })
  })

  it('won\'t onboard another instance\'s signup', async () => {
    const { queueId } = await queued()
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })

    const res = await onboardNow(queueId, other.cookie)

    expect(res.status).toBe(404)
    expect(onboardAccountNowSpy).not.toHaveBeenCalled()
  })
})
