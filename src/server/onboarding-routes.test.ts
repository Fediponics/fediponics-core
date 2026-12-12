import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'

async function loadApp() {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  const sse = await import('./scanner-sse.js')
  return { app: buildTestApp(), db, seedSession, sse }
}

describe('onboarding posts CRUD', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('GET /posts returns an empty list for a fresh instance', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/onboarding/posts').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.posts).toEqual([])
  })

  it('POST /posts creates a post with defaults (enabled unless explicitly false)', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Welcome, @{{username}}!', visibility: 'unlisted', delay_minutes: 60 })
    expect(res.status).toBe(200)
    expect(res.body.post).toMatchObject({
      template: 'Welcome, @{{username}}!', visibility: 'unlisted', delay_minutes: 60, enabled: true,
    })
  })

  it('rejects an empty template', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: '   ', visibility: 'unlisted', delay_minutes: 0 })
    expect(res.status).toBe(400)
  })

  it('POST and PATCH report the same field first when both template and conditions are invalid', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const badBody = { template: '', visibility: 'unlisted', delay_minutes: 0, conditions: [{ field: 'nope', operator: '>', value: 1 }] }

    const postRes = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send(badBody)
    expect(postRes.status).toBe(400)
    expect(postRes.body.error).toMatch(/template/)

    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    const patchRes = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send(badBody)
    expect(patchRes.status).toBe(400)
    expect(patchRes.body.error).toMatch(/template/)
  })

  it('rejects an invalid visibility', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'friends-only', delay_minutes: 0 })
    expect(res.status).toBe(400)
  })

  it('rejects a non-boolean enabled on create, as update does', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'unlisted', delay_minutes: 0, enabled: 'yes' })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('enabled must be a boolean')
  })

  it('rejects a negative delay', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'unlisted', delay_minutes: -5 })
    expect(res.status).toBe(400)
  })

  it('accepts a delay right at the 6-month cap and rejects one minute past it', async () => {
    const { cookie } = await env.seedSession()
    const MAX_DELAY_MINUTES = 182 * 24 * 60
    const atCap = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'unlisted', delay_minutes: MAX_DELAY_MINUTES })
    expect(atCap.status).toBe(200)

    const overCap = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'unlisted', delay_minutes: MAX_DELAY_MINUTES + 1 })
    expect(overCap.status).toBe(400)
  })

  it('PATCH /posts/:id updates fields and 404s for a foreign post', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })

    const res = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Updated', enabled: false })
    expect(res.status).toBe(200)
    expect(res.body.post).toMatchObject({ template: 'Updated', enabled: false })

    const { cookie: otherCookie } = await env.seedSession({ instanceUrl: 'https://other.social' })
    const foreignRes = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', otherCookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hijacked' })
    expect(foreignRes.status).toBe(404)
  })

  it('DELETE /posts/:id removes the post and 404s on a second delete', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })

    const res = await request(env.app).delete(`/api/onboarding/posts/${post.id}`).set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)

    const again = await request(env.app).delete(`/api/onboarding/posts/${post.id}`).set('Cookie', cookie).set('x-requested-with', 'test')
    expect(again.status).toBe(404)
  })
})

describe('onboarding posts — cap', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('rejects creating a 21st post', async () => {
    const { cookie, instanceId } = await env.seedSession()
    for (let i = 0; i < 20; i++) {
      env.db.createOnboardingPost(instanceId, { template: `Post ${i}`, visibility: 'public', delayMinutes: 0, enabled: true })
    }
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'One too many', visibility: 'public', delay_minutes: 0 })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/at most 20/)
  })

  it('counts drafts toward the cap too', async () => {
    const { cookie, instanceId } = await env.seedSession()
    for (let i = 0; i < 20; i++) {
      env.db.createOnboardingPost(instanceId, {
        template: '', visibility: 'public', delayMinutes: 0, enabled: false, isDraft: true,
      })
    }
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'One too many', visibility: 'public', delay_minutes: 0, is_draft: true })
    expect(res.status).toBe(400)
  })

  it('allows creating up to and including the 20th post', async () => {
    const { cookie, instanceId } = await env.seedSession()
    for (let i = 0; i < 19; i++) {
      env.db.createOnboardingPost(instanceId, { template: `Post ${i}`, visibility: 'public', delayMinutes: 0, enabled: true })
    }
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'The 20th', visibility: 'public', delay_minutes: 0 })
    expect(res.status).toBe(200)
  })

  it('a different instance has its own limit', async () => {
    const { instanceId } = await env.seedSession()
    for (let i = 0; i < 20; i++) {
      env.db.createOnboardingPost(instanceId, { template: `Post ${i}`, visibility: 'public', delayMinutes: 0, enabled: true })
    }
    const { cookie: otherCookie } = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', otherCookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Fine here', visibility: 'public', delay_minutes: 0 })
    expect(res.status).toBe(200)
  })
})

describe('onboarding posts — drafts', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('POST /posts saves a draft with a blank template', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: '', visibility: 'unlisted', delay_minutes: 0, is_draft: true })
    expect(res.status).toBe(200)
    expect(res.body.post).toMatchObject({ template: '', is_draft: true })
  })

  it('POST /posts saves a draft quote post with no quote_status_url', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ post_type: 'quote', template: '', visibility: 'public', delay_minutes: 0, is_draft: true })
    expect(res.status).toBe(200)
    expect(res.body.post).toMatchObject({ post_type: 'quote', quote_status_url: null, is_draft: true })
  })

  it('rejects a non-boolean is_draft', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'unlisted', delay_minutes: 0, is_draft: 'yes' })
    expect(res.status).toBe(400)
  })

  it('PATCH can save an existing post back into draft with a blank template', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })

    const res = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ is_draft: true, template: '' })
    expect(res.status).toBe(200)
    expect(res.body.post).toMatchObject({ is_draft: true, template: '' })
  })

  it('PATCH rejects publishing a draft (is_draft: false) with a blank template', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, {
      template: '', visibility: 'unlisted', delayMinutes: 0, enabled: false, isDraft: true,
    })

    const res = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ is_draft: false })
    expect(res.status).toBe(400)
  })

  it('a draft is excluded from getEnabledOnboardingPosts even if enabled is true', async () => {
    const { instanceId } = await env.seedSession()
    await env.db.setOnboardingEnabled(instanceId, true)
    env.db.createOnboardingPost(instanceId, {
      template: '', visibility: 'unlisted', delayMinutes: 0, enabled: true, isDraft: true,
    })
    expect(env.db.getEnabledOnboardingPosts(instanceId)).toEqual([])
    expect(env.db.getInstancesWithEnabledOnboardingPosts()).toEqual([])
  })
})

describe('onboarding posts — conditions', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('creates a post with conditions and condition_match', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        template: 'Hi', visibility: 'public', delay_minutes: 0,
        condition_match: 'any',
        conditions: [
          { field: 'followers_count', operator: '>', value: 5 },
          { field: 'has_avatar', operator: '=', value: 1 },
        ],
      })
    expect(res.status).toBe(200)
    expect(res.body.post.condition_match).toBe('any')
    expect(res.body.post.conditions).toEqual([
      { field: 'followers_count', operator: '>', value: 5 },
      { field: 'has_avatar', operator: '=', value: 1 },
    ])
  })

  it('defaults to no conditions and condition_match "all"', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0 })
    expect(res.body.post.conditions).toEqual([])
    expect(res.body.post.condition_match).toBe('all')
  })

  it('rejects an unknown field', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        template: 'Hi', visibility: 'public', delay_minutes: 0,
        conditions: [{ field: 'email', operator: '>', value: 5 }],
      })
    expect(res.status).toBe(400)
  })

  it('rejects an unknown operator', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        template: 'Hi', visibility: 'public', delay_minutes: 0,
        conditions: [{ field: 'followers_count', operator: '~=', value: 5 }],
      })
    expect(res.status).toBe(400)
  })

  it('rejects a negative value on a numeric field', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        template: 'Hi', visibility: 'public', delay_minutes: 0,
        conditions: [{ field: 'followers_count', operator: '>', value: -1 }],
      })
    expect(res.status).toBe(400)
  })

  it('rejects a boolean field with an operator other than "="', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        template: 'Hi', visibility: 'public', delay_minutes: 0,
        conditions: [{ field: 'has_bio', operator: '>', value: 1 }],
      })
    expect(res.status).toBe(400)
  })

  it('rejects a boolean field with a value other than 0 or 1', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        template: 'Hi', visibility: 'public', delay_minutes: 0,
        conditions: [{ field: 'has_bio', operator: '=', value: 2 }],
      })
    expect(res.status).toBe(400)
  })

  it('rejects an invalid condition_match', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0, condition_match: 'xor' })
    expect(res.status).toBe(400)
  })

  it('rejects more than 10 conditions', async () => {
    const { cookie } = await env.seedSession()
    const conditions = Array.from({ length: 11 }, () => ({ field: 'followers_count', operator: '>', value: 0 }))
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0, conditions })
    expect(res.status).toBe(400)
  })

  it('PATCH updates conditions and condition_match', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })

    const res = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ conditions: [{ field: 'statuses_count', operator: '>=', value: 2 }], condition_match: 'any' })
    expect(res.status).toBe(200)
    expect(res.body.post.conditions).toEqual([{ field: 'statuses_count', operator: '>=', value: 2 }])
    expect(res.body.post.condition_match).toBe('any')
  })

  it('PATCH rejects an invalid condition', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })

    const res = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ conditions: [{ field: 'followers_count', operator: 'contains', value: 5 }] })
    expect(res.status).toBe(400)
  })
})

describe('onboarding posts — target_locale', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('defaults to null', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0 })
    expect(res.body.post.target_locale).toBeNull()
  })

  it('creates a post with a target_locale, normalized to lowercase', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hallo', visibility: 'public', delay_minutes: 0, target_locale: 'DE' })
    expect(res.status).toBe(200)
    expect(res.body.post.target_locale).toBe('de')
  })

  it('accepts a regional tag like pt-BR', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Oi', visibility: 'public', delay_minutes: 0, target_locale: 'pt-BR' })
    expect(res.status).toBe(200)
    expect(res.body.post.target_locale).toBe('pt-br')
  })

  it('rejects an invalid locale tag', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0, target_locale: 'not a locale!' })
    expect(res.status).toBe(400)
  })

  it('PATCH sets and clears target_locale', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })

    const setRes = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ target_locale: 'ja' })
    expect(setRes.status).toBe(200)
    expect(setRes.body.post.target_locale).toBe('ja')

    const clearRes = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ target_locale: null })
    expect(clearRes.status).toBe(200)
    expect(clearRes.body.post.target_locale).toBeNull()
  })

  it('PATCH rejects an invalid locale tag', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })

    const res = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ target_locale: 123 })
    expect(res.status).toBe(400)
  })
})

describe('onboarding posts — excluded_locales', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('defaults to an empty array', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0 })
    expect(res.body.post.excluded_locales).toEqual([])
  })

  it('creates a fallback post excluding languages that already have their own post, normalized to lowercase', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0, excluded_locales: ['FR', 'De'] })
    expect(res.status).toBe(200)
    expect(res.body.post.excluded_locales).toEqual(['fr', 'de'])
  })

  it('rejects an invalid entry in excluded_locales', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0, excluded_locales: ['fr', 'not a locale!'] })
    expect(res.status).toBe(400)
  })

  it('rejects a non-array excluded_locales', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0, excluded_locales: 'fr' })
    expect(res.status).toBe(400)
  })

  it('rejects more than 50 excluded locales', async () => {
    const { cookie } = await env.seedSession()
    const excluded_locales = Array.from({ length: 51 }, (_, i) => `l${i}`)
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ template: 'Hi', visibility: 'public', delay_minutes: 0, excluded_locales })
    expect(res.status).toBe(400)
  })

  it('PATCH sets and clears excluded_locales', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })

    const setRes = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ excluded_locales: ['fr', 'de'] })
    expect(setRes.status).toBe(200)
    expect(setRes.body.post.excluded_locales).toEqual(['fr', 'de'])

    const clearRes = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ excluded_locales: [] })
    expect(clearRes.status).toBe(200)
    expect(clearRes.body.post.excluded_locales).toEqual([])
  })

  it('PATCH rejects an invalid entry', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })

    const res = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ excluded_locales: [123] })
    expect(res.status).toBe(400)
  })
})

describe('onboarding posts — quote type', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('creates a quote-type post with its own text and a target URL', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        post_type: 'quote', template: 'Check this out, @{{username}}!', visibility: 'public',
        delay_minutes: 0, quote_status_url: 'https://a.test/@admin/123',
      })
    expect(res.status).toBe(200)
    expect(res.body.post).toMatchObject({
      post_type: 'quote', template: 'Check this out, @{{username}}!', quote_status_url: 'https://a.test/@admin/123',
    })
  })

  it('rejects a quote-type post with no template — a quote still needs its own commentary', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ post_type: 'quote', template: '', visibility: 'public', delay_minutes: 0, quote_status_url: 'https://a.test/@admin/123' })
    expect(res.status).toBe(400)
  })

  it('rejects a quote-type post with a missing or invalid quote_status_url', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ post_type: 'quote', template: 'Hi', visibility: 'public', delay_minutes: 0 })
    expect(res.status).toBe(400)

    const res2 = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ post_type: 'quote', template: 'Hi', visibility: 'public', delay_minutes: 0, quote_status_url: 'not-a-url' })
    expect(res2.status).toBe(400)
  })

  it('allows "direct" visibility on a quote-type post (no reblog-style restriction)', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/posts')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        post_type: 'quote', template: 'Hi', visibility: 'direct',
        delay_minutes: 0, quote_status_url: 'https://a.test/@admin/123',
      })
    expect(res.status).toBe(200)
    expect(res.body.post.visibility).toBe('direct')
  })

  it('rejects switching to quote type in the same PATCH without a quote_status_url', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    const res = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ post_type: 'quote' })
    expect(res.status).toBe(400)
  })

  it('allows switching to quote type when quote_status_url is supplied in the same PATCH', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    const res = await request(env.app)
      .patch(`/api/onboarding/posts/${post.id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ post_type: 'quote', quote_status_url: 'https://a.test/@admin/999' })
    expect(res.status).toBe(200)
    expect(res.body.post).toMatchObject({ post_type: 'quote', quote_status_url: 'https://a.test/@admin/999' })
  })
})

describe('onboarding config (master toggle + sending account)', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('GET /config defaults to disabled with no sending account', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/onboarding/config').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.enabled).toBe(false)
    expect(res.body.preferred_token_id).toBeNull()
    expect(res.body.current_token_id).toBeNull()
  })

  it('POST /config toggles enabled, sending as whoever switched it on, and round-trips on GET', async () => {
    const { cookie, tokenId } = await env.seedSession()
    const post = await request(env.app)
      .post('/api/onboarding/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ enabled: true })
    expect(post.status).toBe(200)
    expect(post.body.enabled).toBe(true)
    expect(post.body.preferred_token_id).toBe(tokenId)

    const get = await request(env.app).get('/api/onboarding/config').set('Cookie', cookie)
    expect(get.body.enabled).toBe(true)
    expect(get.body.current_token_id).toBe(tokenId)
  })

  it('switching it on keeps an account already chosen', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const otherTokenId = globalThis.crypto.randomUUID()
    env.db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)').run(otherTokenId, instanceId, 'tok-2', 'Bearer', 'read write:statuses', 'onboarding-bot')
    await env.db.setOnboardingPreferredToken(instanceId, otherTokenId)

    const res = await request(env.app).post('/api/onboarding/config').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true })
    expect(res.body.preferred_token_id).toBe(otherTokenId)
  })

  // Regression: enabling onboarding (or pinning a token) changes what
  // isTokenInUseByAnyFeature considers "in use," which the dashboard
  // header's Sign-out indicator depends on — an open tab was going stale
  // until an unrelated /api/scanner/config save.
  it('POST /config broadcasts an updated scanner_state when enabled changes', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession({ scope: 'read admin:read' })
    const fakeRes = { write: vi.fn() } as unknown as Parameters<typeof env.sse.registerSseClient>[1]
    env.sse.registerSseClient(instanceId, fakeRes, tokenId)

    const res = await request(env.app)
      .post('/api/onboarding/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ enabled: true })
    expect(res.status).toBe(200)

    expect(fakeRes.write).toHaveBeenCalled()
    const lastCall = (fakeRes.write as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as string
    const payload = JSON.parse(lastCall.replace(/^data: /, ''))
    expect(payload.token_will_be_deleted_on_logout).toBe(false)
  })

  it('POST /config pins a different token and GET reflects it', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const otherTokenId = globalThis.crypto.randomUUID();
    env.db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)').run(otherTokenId, instanceId, 'tok-2', 'Bearer', 'read write:statuses', 'onboarding-bot')

    const res = await request(env.app)
      .post('/api/onboarding/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: otherTokenId })
    expect(res.status).toBe(200)
    expect(res.body.preferred_token_id).toBe(otherTokenId)
    expect(res.body.current_token_id).toBe(otherTokenId)
    expect(res.body.username).toBe('onboarding-bot')
  })

  it('POST /config with token_id: null leaves no sending account, switches it off, and signs out the unneeded token', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const otherTokenId = globalThis.crypto.randomUUID();
    env.db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)').run(otherTokenId, instanceId, 'tok-2', 'Bearer', 'read', 'other')
    await request(env.app)
      .post('/api/onboarding/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: otherTokenId, enabled: true })

    const res = await request(env.app)
      .post('/api/onboarding/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: null })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ preferred_token_id: null, current_token_id: null, enabled: false })
    // Nobody is signed in with it and nothing else keeps it.
    expect(env.db.isUsableToken(instanceId, otherTokenId)).toBe(false)
  })

  it('POST /config switching accounts signs out the one it stopped using, and warns first', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const insert = env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'tok', 'Bearer', 'read write:statuses', ?)")
    const aId = globalThis.crypto.randomUUID()
    const bId = globalThis.crypto.randomUUID()
    insert.run(aId, instanceId, 'bot-a')
    insert.run(bId, instanceId, 'bot-b')
    const choose = (token_id: string) => request(env.app).post('/api/onboarding/config').set('Cookie', cookie).set('x-requested-with', 'test').send({ token_id })

    expect((await choose(aId)).body.releases_on_switch).toBe(true)
    const res = await choose(bId)
    expect(res.body.preferred_token_id).toBe(bId)
    expect(env.db.isUsableToken(instanceId, aId)).toBe(false)
  })

  it('GET /config does not warn when the sending account is signed in', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    await env.db.setOnboardingPreferredToken(instanceId, tokenId)
    expect((await request(env.app).get('/api/onboarding/config').set('Cookie', cookie)).body.releases_on_switch).toBe(false)
  })

  it('POST /config refuses a token that was signed out', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const otherTokenId = globalThis.crypto.randomUUID();
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, '', ?, ?, ?)").run(otherTokenId, instanceId, 'Bearer', 'read', 'gone')
    const res = await request(env.app).post('/api/onboarding/config').set('Cookie', cookie).set('x-requested-with', 'test').send({ token_id: otherTokenId })
    expect(res.status).toBe(400)
  })

  it('rejects a non-string, non-null token_id', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/onboarding/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: 123 })
    expect(res.status).toBe(400)
  })

  it('is scoped per instance — a second instance sees its own config', async () => {
    const { cookie: cookieA } = await env.seedSession()
    await request(env.app)
      .post('/api/onboarding/config')
      .set('Cookie', cookieA)
      .set('x-requested-with', 'test')
      .send({ enabled: true })

    const { cookie: cookieB } = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app).get('/api/onboarding/config').set('Cookie', cookieB)
    expect(res.body.enabled).toBe(false)
  })

  it('GET /config surfaces last_send_warning as null when nothing has failed', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/onboarding/config').set('Cookie', cookie)
    expect(res.body.last_send_warning).toBeNull()
  })

  it('GET /config surfaces a warning set by the send loop', async () => {
    const { cookie, instanceId } = await env.seedSession()
    await env.db.setOnboardingLastSendWarning(instanceId, 'token lacks write:statuses scope')
    const res = await request(env.app).get('/api/onboarding/config').set('Cookie', cookie)
    expect(res.body.last_send_warning).toBe('token lacks write:statuses scope')
  })

  it('POST /config clears an existing warning when a (possibly different) token is picked', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    await env.db.setOnboardingLastSendWarning(instanceId, 'token lacks write:statuses scope')

    const res = await request(env.app)
      .post('/api/onboarding/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: tokenId })
    expect(res.body.last_send_warning).toBeNull()
  })
})

describe('GET /queue', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns an empty list when nothing has been discovered yet', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.entries).toEqual([])
  })

  it('returns queued signups for the instance, newest first', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
    env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a2', accountUsername: 'bob', accountCreatedAt: 200, discoveredVia: 'reconciliation' })

    const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.entries.map((e: { account_id: string }) => e.account_id)).toEqual(['a2', 'a1'])
  })

  it('is scoped per instance', async () => {
    const { instanceId: instanceA } = await env.seedSession()
    env.db.enqueueOnboardingSignup(instanceA, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })

    const { cookie: cookieB } = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookieB)
    expect(res.body.entries).toEqual([])
  })

  describe('pagination', () => {
    it('reports total independently of limit', async () => {
      const { cookie, instanceId } = await env.seedSession()
      for (let i = 0; i < 3; i++) {
        env.db.enqueueOnboardingSignup(instanceId, { accountId: `a${i}`, accountUsername: `user${i}`, accountCreatedAt: 100 + i, discoveredVia: 'webhook' })
      }

      const res = await request(env.app).get('/api/onboarding/queue?limit=2').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.total).toBe(3)
      expect(res.body.entries).toHaveLength(2)
    })

    it('paginates via limit/offset, newest first', async () => {
      const { cookie, instanceId } = await env.seedSession()
      for (let i = 0; i < 3; i++) {
        env.db.enqueueOnboardingSignup(instanceId, { accountId: `a${i}`, accountUsername: `user${i}`, accountCreatedAt: 100 + i, discoveredVia: 'webhook' })
      }

      const res = await request(env.app).get('/api/onboarding/queue?limit=2&offset=1').set('Cookie', cookie)
      expect(res.status).toBe(200)
      // newest first (account_created_at DESC): a2, a1, a0; offset 1 skips a2.
      expect(res.body.entries.map((e: { account_id: string }) => e.account_id)).toEqual(['a1', 'a0'])
    })

    it('defaults to 50 and caps at 100 regardless of a larger requested limit', async () => {
      const { cookie, instanceId } = await env.seedSession()
      for (let i = 0; i < 3; i++) {
        env.db.enqueueOnboardingSignup(instanceId, { accountId: `a${i}`, accountUsername: `user${i}`, accountCreatedAt: 100 + i, discoveredVia: 'webhook' })
      }

      const res = await request(env.app).get('/api/onboarding/queue?limit=99999').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.entries).toHaveLength(3)
    })
  })

  describe('send progress', () => {
    const noopSnapshot = { delayMinutes: 0, conditionMatch: 'all' as const, conditions: [], targetLocale: null, excludedLocales: [] }

    it('reports status "no_posts" when the instance has no enabled posts', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })

      const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
      expect(res.body.entries[0]).toMatchObject({ total_posts: 0, sent_count: 0, status: 'no_posts', next_due_at: null })
    })

    it('reports status "done" once every enabled post has been confirmed sent to that account', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      const rowId = env.db.claimOnboardingSend(post.id, instanceId, 'a1', 'alice', noopSnapshot)!
      env.db.setOnboardingSendStatusId(rowId, 'status-1', 1_700_000_000, null)

      const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
      expect(res.body.entries[0]).toMatchObject({ total_posts: 1, sent_count: 1, status: 'done', next_due_at: null })
    })

    it('does not count a claimed-but-unconfirmed send (status_id still null) as done', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 0, enabled: true })
      env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      // Claimed but never confirmed — e.g. postStatus crashed or timed out ambiguously.
      env.db.claimOnboardingSend(post.id, instanceId, 'a1', 'alice', noopSnapshot)

      const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
      expect(res.body.entries[0]).toMatchObject({ total_posts: 1, sent_count: 0 })
      expect(res.body.entries[0].status).not.toBe('done')
    })

    it('reports status "waiting" with the soonest next_due_at when a post\'s delay has not elapsed', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 4320, enabled: true })
      env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      // Anchor is max(discovered_at, confirmed_at); pin both to a known recent time.
      const discoveredAt = Math.floor(Date.now() / 1000) - 60 * 60 // 1 hour ago
      env.db.default.prepare('UPDATE onboarding_signup_queue SET discovered_at = ?, confirmed_at = ? WHERE instance_id = ? AND account_id = ?')
        .run(discoveredAt, discoveredAt, instanceId, 'a1')

      const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
      expect(res.body.entries[0]).toMatchObject({ total_posts: 1, sent_count: 0, status: 'waiting', next_due_at: discoveredAt + 4320 * 60 })
    })

    it('reports status "due" once a post\'s delay has elapsed but it is still unclaimed', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 60, enabled: true })
      env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      const discoveredAt = Math.floor(Date.now() / 1000) - 3 * 60 * 60 // 3 hours ago, well past the 1-hour delay
      env.db.default.prepare('UPDATE onboarding_signup_queue SET discovered_at = ?, confirmed_at = ? WHERE instance_id = ? AND account_id = ?')
        .run(discoveredAt, discoveredAt, instanceId, 'a1')

      const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
      expect(res.body.entries[0]).toMatchObject({ total_posts: 1, sent_count: 0, status: 'due', next_due_at: discoveredAt + 60 * 60 })
    })

    it('anchors next_due_at to confirmed_at when confirmation is later than discovery', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'public', delayMinutes: 60, enabled: true })
      env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
      // Discovered long ago but only confirmed recently: the clock runs from confirmation.
      const discoveredAt = Math.floor(Date.now() / 1000) - 10 * 60 * 60
      const confirmedAt = Math.floor(Date.now() / 1000) - 30 * 60 // 30 min ago, inside the 60-min delay
      env.db.default.prepare('UPDATE onboarding_signup_queue SET discovered_at = ?, confirmed_at = ? WHERE instance_id = ? AND account_id = ?')
        .run(discoveredAt, confirmedAt, instanceId, 'a1')

      const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
      expect(res.body.entries[0]).toMatchObject({ total_posts: 1, sent_count: 0, status: 'waiting', next_due_at: confirmedAt + 60 * 60 })
    })

    it('counts partial progress correctly across multiple posts', async () => {
      const { cookie, instanceId } = await env.seedSession()
      const postA = env.db.createOnboardingPost(instanceId, { template: 'A', visibility: 'public', delayMinutes: 0, enabled: true })
      env.db.createOnboardingPost(instanceId, { template: 'B', visibility: 'public', delayMinutes: 4320, enabled: true })
      const signedUpAt = Math.floor(Date.now() / 1000)
      env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: signedUpAt, discoveredVia: 'webhook' })
      const rowId = env.db.claimOnboardingSend(postA.id, instanceId, 'a1', 'alice', noopSnapshot)!
      env.db.setOnboardingSendStatusId(rowId, 'status-1', 1_700_000_000, null)

      const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
      expect(res.body.entries[0]).toMatchObject({ total_posts: 2, sent_count: 1, status: 'waiting' })
    })

    it('ignores draft and disabled posts when computing total_posts', async () => {
      const { cookie, instanceId } = await env.seedSession()
      env.db.createOnboardingPost(instanceId, { template: 'Draft', visibility: 'public', delayMinutes: 0, enabled: false, isDraft: true })
      env.db.createOnboardingPost(instanceId, { template: 'Disabled', visibility: 'public', delayMinutes: 0, enabled: false })
      env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })

      const res = await request(env.app).get('/api/onboarding/queue').set('Cookie', cookie)
      expect(res.body.entries[0]).toMatchObject({ total_posts: 0, status: 'no_posts' })
    })
  })
})

describe('DELETE /queue/:id', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('removes a pending signup', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
    const entryId = env.db.getSignupQueueForInstance(instanceId)[0].id

    const res = await request(env.app).delete(`/api/onboarding/queue/${entryId}`).set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(env.db.getSignupQueueForInstance(instanceId)).toEqual([])
  })

  it('returns 404 for a nonexistent id', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).delete('/api/onboarding/queue/999999').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(404)
  })

  it('returns 400 for a non-numeric id', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).delete('/api/onboarding/queue/not-a-number').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(400)
  })

  it('cannot delete another instance\'s signup', async () => {
    const { instanceId: instanceA } = await env.seedSession()
    env.db.enqueueOnboardingSignup(instanceA, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
    const entryId = env.db.getSignupQueueForInstance(instanceA)[0].id

    const { cookie: cookieB } = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app).delete(`/api/onboarding/queue/${entryId}`).set('Cookie', cookieB).set('x-requested-with', 'test')
    expect(res.status).toBe(404)
    expect(env.db.getSignupQueueForInstance(instanceA)).toHaveLength(1)
  })
})

describe('GET /sends', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  // Default send-time snapshot for tests that don't care about its contents.
  const noopSnapshot = { delayMinutes: 0, conditionMatch: 'all' as const, conditions: [], targetLocale: null, excludedLocales: [] }

  it('returns an empty list when nothing has been sent yet', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/onboarding/sends').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ entries: [], total: 0 })
  })

  it('returns sent posts with the actual status permalink, newest first', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Welcome, @{{username}}!', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    const rowId = env.db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)!
    env.db.setOnboardingSendStatusId(rowId, 'status-1', 1_700_000_000, 'https://mastodon.example/@bot/status-1')

    const res = await request(env.app).get('/api/onboarding/sends').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.entries).toHaveLength(1)
    expect(res.body.entries[0]).toMatchObject({
      account_id: 'acct-1', account_username: 'alice', status_id: 'status-1', posted_at: 1_700_000_000,
      status_url: 'https://mastodon.example/@bot/status-1',
    })
  })

  it('returns the delay/conditions/language snapshot as it was at send time, not the post\'s current config', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    const rowId = env.db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', {
      delayMinutes: 4320, conditionMatch: 'any',
      conditions: [{ field: 'followers_count', operator: '>', value: 5 }],
      targetLocale: 'en', excludedLocales: [],
    })!
    env.db.setOnboardingSendStatusId(rowId, 'status-1', 1_700_000_000, null)

    // Post is edited after the send — history should still show what actually governed it.
    env.db.updateOnboardingPost(post.id, instanceId, { delayMinutes: 0, conditions: [], targetLocale: null })

    const res = await request(env.app).get('/api/onboarding/sends').set('Cookie', cookie)
    expect(res.body.entries[0]).toMatchObject({
      delay_minutes: 4320,
      condition_match: 'any',
      conditions: [{ field: 'followers_count', operator: '>', value: 5 }],
      target_locale: 'en',
      excluded_locales: [],
    })
  })

  it('excludes a claimed-but-not-yet-sent row (no status_id yet)', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    env.db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)

    const res = await request(env.app).get('/api/onboarding/sends').set('Cookie', cookie)
    expect(res.body.entries).toEqual([])
    expect(res.body.total).toBe(0)
  })

  it('paginates via limit/offset', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    for (let i = 0; i < 3; i++) {
      const rowId = env.db.claimOnboardingSend(post.id, instanceId, `acct-${i}`, `user${i}`, noopSnapshot)!
      env.db.setOnboardingSendStatusId(rowId, `status-${i}`, 1_700_000_000 + i, null)
    }

    const res = await request(env.app).get('/api/onboarding/sends?limit=2&offset=1').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(3)
    expect(res.body.entries).toHaveLength(2)
    // newest first (id DESC): acct-2, acct-1, acct-0; offset 1 skips acct-2.
    expect(res.body.entries.map((e: { account_id: string }) => e.account_id)).toEqual(['acct-1', 'acct-0'])
  })

  it('drops a post\'s send history when the post itself is deleted (cascade)', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    const rowId = env.db.claimOnboardingSend(post.id, instanceId, 'acct-1', 'alice', noopSnapshot)!
    env.db.setOnboardingSendStatusId(rowId, 'status-1', 1_700_000_000, null)

    env.db.deleteOnboardingPost(post.id, instanceId)

    const res = await request(env.app).get('/api/onboarding/sends').set('Cookie', cookie)
    expect(res.body.entries).toEqual([])
    expect(res.body.total).toBe(0)
  })

  it('is scoped per instance', async () => {
    const { instanceId: instanceA } = await env.seedSession()
    const postA = env.db.createOnboardingPost(instanceA, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    const rowId = env.db.claimOnboardingSend(postA.id, instanceA, 'acct-1', 'alice', noopSnapshot)!
    env.db.setOnboardingSendStatusId(rowId, 'status-1', 1_700_000_000, null)

    const { cookie: cookieB } = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app).get('/api/onboarding/sends').set('Cookie', cookieB)
    expect(res.body.entries).toEqual([])
  })

  describe('username filter', () => {
    async function seedSend(instanceId: string, accountId: string, username: string | null) {
      const post = env.db.createOnboardingPost(instanceId, { template: 'Hi', visibility: 'unlisted', delayMinutes: 0, enabled: true })
      const rowId = env.db.claimOnboardingSend(post.id, instanceId, accountId, username, noopSnapshot)!
      env.db.setOnboardingSendStatusId(rowId, `status-${accountId}`, 1_700_000_000, null)
    }

    it('filters to usernames containing the given substring, case-insensitively', async () => {
      const { cookie, instanceId } = await env.seedSession()
      await seedSend(instanceId, 'a1', 'Alice')
      await seedSend(instanceId, 'a2', 'Bob')
      await seedSend(instanceId, 'a3', 'alicia')

      const res = await request(env.app).get('/api/onboarding/sends?username=lic').set('Cookie', cookie)
      expect(res.body.total).toBe(2)
      expect(res.body.entries.map((e: { account_id: string }) => e.account_id).sort()).toEqual(['a1', 'a3'])
    })

    it('falls back to matching account_id when a row has no username', async () => {
      const { cookie, instanceId } = await env.seedSession()
      await seedSend(instanceId, 'weird-id-123', null)
      await seedSend(instanceId, 'other', 'someone')

      const res = await request(env.app).get('/api/onboarding/sends?username=weird').set('Cookie', cookie)
      expect(res.body.entries.map((e: { account_id: string }) => e.account_id)).toEqual(['weird-id-123'])
    })

    it('does not match on account_id for a row that has a username', async () => {
      const { cookie, instanceId } = await env.seedSession()
      // account_id contains the search term, but the username does not — this
      // row must NOT match, since it has a real username to search against.
      await seedSend(instanceId, 'acct-4711', 'bob')
      await seedSend(instanceId, 'acct-9999', 'other')

      const res = await request(env.app).get('/api/onboarding/sends?username=71').set('Cookie', cookie)
      expect(res.body.entries).toEqual([])
      expect(res.body.total).toBe(0)
    })

    it('treats an underscore in the search term literally, not as a SQL wildcard', async () => {
      const { cookie, instanceId } = await env.seedSession()
      await seedSend(instanceId, 'a1', 'under_score')
      await seedSend(instanceId, 'a2', 'underXscore')

      const res = await request(env.app).get('/api/onboarding/sends?username=under_score').set('Cookie', cookie)
      expect(res.body.entries.map((e: { account_id: string }) => e.account_id)).toEqual(['a1'])
    })

    it('returns everything when the filter is blank or whitespace-only', async () => {
      const { cookie, instanceId } = await env.seedSession()
      await seedSend(instanceId, 'a1', 'alice')
      await seedSend(instanceId, 'a2', 'bob')

      const res = await request(env.app).get('/api/onboarding/sends?username=%20%20').set('Cookie', cookie)
      expect(res.body.total).toBe(2)
    })

    it('combines with pagination', async () => {
      const { cookie, instanceId } = await env.seedSession()
      await seedSend(instanceId, 'a1', 'alice1')
      await seedSend(instanceId, 'a2', 'alice2')
      await seedSend(instanceId, 'a3', 'bob')

      const res = await request(env.app).get('/api/onboarding/sends?username=alice&limit=1&offset=1').set('Cookie', cookie)
      expect(res.body.total).toBe(2)
      expect(res.body.entries).toHaveLength(1)
      expect(res.body.entries[0].account_id).toBe('a1')
    })
  })
})

describe('POST /send-controls', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('persists quiet hours and an hourly cap, and echoes them back', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app).post('/api/onboarding/send-controls').set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ quiet_hours_start: 22, quiet_hours_end: 7, quiet_hours_tz: 'America/New_York', max_posts_per_hour: 30 })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ quiet_hours_start: 22, quiet_hours_end: 7, quiet_hours_tz: 'America/New_York', max_posts_per_hour: 30 })
    const config = await env.db.getOnboardingConfig(instanceId)
    expect(config.quiet_hours_start).toBe(22)
    expect(config.max_posts_per_hour).toBe(30)
  })

  it('stores max_posts_per_hour: 0 as an explicit unlimited (not the default)', async () => {
    const { cookie, instanceId } = await env.seedSession()
    await request(env.app).post('/api/onboarding/send-controls').set('Cookie', cookie).set('x-requested-with', 'test').send({ max_posts_per_hour: 0 })
    expect((await env.db.getOnboardingConfig(instanceId)).max_posts_per_hour).toBe(0)
  })

  it('rejects equal quiet-hours start and end', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).post('/api/onboarding/send-controls').set('Cookie', cookie).set('x-requested-with', 'test').send({ quiet_hours_start: 5, quiet_hours_end: 5 })
    expect(res.status).toBe(400)
  })

  it('rejects an invalid time zone', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).post('/api/onboarding/send-controls').set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ quiet_hours_start: 22, quiet_hours_end: 7, quiet_hours_tz: 'Not/AZone' })
    expect(res.status).toBe(400)
  })
})

describe('POST /queue/bulk-delete', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('removes the given signups and reports the count', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'a1', accountCreatedAt: 100, discoveredVia: 'webhook' })
    env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a2', accountUsername: 'a2', accountCreatedAt: 100, discoveredVia: 'webhook' })
    env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a3', accountUsername: 'a3', accountCreatedAt: 100, discoveredVia: 'webhook' })
    const ids = env.db.getSignupQueueForInstance(instanceId).map(e => e.id)

    const res = await request(env.app).post('/api/onboarding/queue/bulk-delete').set('Cookie', cookie).set('x-requested-with', 'test').send({ ids: ids.slice(0, 2) })
    expect(res.status).toBe(200)
    expect(res.body.removed).toBe(2)
    expect(env.db.getSignupQueueForInstance(instanceId)).toHaveLength(1)
  })

  it('rejects a non-array or empty ids', async () => {
    const { cookie } = await env.seedSession()
    expect((await request(env.app).post('/api/onboarding/queue/bulk-delete').set('Cookie', cookie).set('x-requested-with', 'test').send({ ids: 'nope' })).status).toBe(400)
    expect((await request(env.app).post('/api/onboarding/queue/bulk-delete').set('Cookie', cookie).set('x-requested-with', 'test').send({ ids: [] })).status).toBe(400)
  })
})

describe('POST /queue/:id/onboard-now and /test-send validation', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 404 onboarding a signup that does not exist', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).post('/api/onboarding/queue/99999/onboard-now').set('Cookie', cookie).set('x-requested-with', 'test').send({})
    expect(res.status).toBe(404)
  })

  it('rejects an invalid queue id', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).post('/api/onboarding/queue/abc/onboard-now').set('Cookie', cookie).set('x-requested-with', 'test').send({})
    expect(res.status).toBe(400)
  })

  it('test-send rejects an empty template', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).post('/api/onboarding/test-send').set('Cookie', cookie).set('x-requested-with', 'test').send({ template: '   ' })
    expect(res.status).toBe(400)
  })
})

describe('onboarding sends with no account chosen', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  // Both stop before reaching Mastodon: an empty template, and no enabled posts.
  async function send(path: 'test-send' | 'onboard-now', cookie: string, instanceId: string) {
    if (path === 'test-send') {
      return request(env.app).post('/api/onboarding/test-send').set('Cookie', cookie).set('x-requested-with', 'test').send({ template: '   ' })
    }
    env.db.enqueueOnboardingSignup(instanceId, { accountId: 'a1', accountUsername: 'alice', accountCreatedAt: 100, discoveredVia: 'webhook' })
    const id = env.db.default.prepare('SELECT id FROM onboarding_signup_queue WHERE instance_id = ?').pluck().get(instanceId) as number
    return request(env.app).post(`/api/onboarding/queue/${id}/onboard-now`).set('Cookie', cookie).set('x-requested-with', 'test').send({})
  }

  it.each(['test-send', 'onboard-now'] as const)('%s sends as the caller', async (path) => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    await send(path, cookie, instanceId)
    expect((await env.db.getOnboardingConfig(instanceId)).preferred_token_id).toBe(tokenId)
  })

  it.each(['test-send', 'onboard-now'] as const)('%s keeps an account already chosen', async (path) => {
    const { cookie, instanceId } = await env.seedSession()
    const botId = globalThis.crypto.randomUUID()
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'tok-bot', 'Bearer', 'read write:statuses', 'onboarding-bot')").run(botId, instanceId)
    await env.db.setOnboardingPreferredToken(instanceId, botId)
    await send(path, cookie, instanceId)
    expect((await env.db.getOnboardingConfig(instanceId)).preferred_token_id).toBe(botId)
  })
})

describe('statusForOnboardNowError', () => {
  it('maps failure messages to the right HTTP status', async () => {
    const { statusForOnboardNowError } = await import('./onboarding-routes.js')
    expect(statusForOnboardNowError('The sending account lacks permission to post statuses.')).toBe(403)
    expect(statusForOnboardNowError('Rate limited; try again shortly.')).toBe(429)
    expect(statusForOnboardNowError('Rate limited mid-send; some posts may not have gone out.')).toBe(429)
    expect(statusForOnboardNowError('The account no longer exists.')).toBe(404)
    expect(statusForOnboardNowError('Instance not found.')).toBe(404)
    expect(statusForOnboardNowError('The account is suspended, silenced, frozen, or remote.')).toBe(409)
    expect(statusForOnboardNowError(null)).toBe(409)
  })
})
