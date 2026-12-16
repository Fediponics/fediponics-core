import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'

async function loadApp(hooks: import('./create-app.js').CoreAppHooks = {}) {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(hooks), db, seedSession }
}

async function setRole(db: Awaited<ReturnType<typeof loadApp>>['db'], appUserId: string, role: string) {
  const rawDb = (await import('./db/index.js')).default
  rawDb.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(appUserId, role)
  void db
}

describe('DELETE /auth/credentials/user', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('works when a tool has chosen the account, and leaves that tool with no account', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    const { db } = env
    db.setScannerPreferredToken(instanceId, tokenId)
    await db.setOnboardingPreferredToken(instanceId, tokenId)

    const res = await request(env.app).delete('/auth/credentials/user').set('Cookie', cookie).set('x-requested-with', 'test')

    expect(res.status).toBe(200)
    expect(db.getScannerPreferredTokenId(instanceId)).toBeNull()
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
  })

  it('returns 401 without a session', async () => {
    const res = await request(env.app).delete('/auth/credentials/user').set('x-requested-with', 'test')
    expect(res.status).toBe(401)
  })

  it('deletes the token and session, and clears the cookie', async () => {
    const { cookie, tokenId, sessionId } = await env.seedSession()
    const res = await request(env.app).delete('/auth/credentials/user').set('Cookie', cookie).set('x-requested-with', 'test')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true })
    expect(res.headers['set-cookie'][0]).toMatch(/^session=;/)

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)).toBeUndefined()
    expect(rawDb.prepare('SELECT id FROM sessions WHERE id = ?').get((await import('./db/index.js')).hashSessionId(sessionId))).toBeUndefined()
  })

  it('removes the app_user_roles row once it was the only token for that app user', async () => {
    const { cookie, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')

    await request(env.app).delete('/auth/credentials/user').set('Cookie', cookie).set('x-requested-with', 'test')

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT * FROM app_user_roles WHERE app_user_id = ?').get(appUserId)).toBeUndefined()
  })

  it('keeps the app_user_roles row when other tokens remain for that app user', async () => {
    const { cookie, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')
    // A second linked instance/token under the same app user.
    await env.seedSession({ instanceUrl: 'https://other.social', appUserId })

    await request(env.app).delete('/auth/credentials/user').set('Cookie', cookie).set('x-requested-with', 'test')

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(appUserId)).toEqual({ role: 'owner' })
  })
})

describe('DELETE /auth/credentials/token/:token_id', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 401 without a session', async () => {
    const res = await request(env.app).delete('/auth/credentials/token/1').set('x-requested-with', 'test')
    expect(res.status).toBe(401)
  })

  it('returns 404 for an unknown token id', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).delete('/auth/credentials/token/nope').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('Token not found')
  })

  it('returns 404 when the token does not belong to this app user', async () => {
    const { cookie } = await env.seedSession()
    const other = await env.seedSession({ instanceUrl: 'https://someone-else.social' })
    const res = await request(env.app).delete(`/auth/credentials/token/${other.tokenId}`).set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(404)
  })

  it('deletes a linked (non-current) token, keeps the session logged in', async () => {
    const { cookie, appUserId } = await env.seedSession()
    const linked = await env.seedSession({ instanceUrl: 'https://linked.social', appUserId })

    const res = await request(env.app).delete(`/auth/credentials/token/${linked.tokenId}`).set('Cookie', cookie).set('x-requested-with', 'test')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, logged_out: false })
    expect(res.headers['set-cookie']).toBeUndefined()

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(linked.tokenId)).toBeUndefined()
  })

  it('deletes the current token, logs out, and clears the cookie', async () => {
    const { cookie, tokenId, appUserId } = await env.seedSession()
    await env.seedSession({ instanceUrl: 'https://other.social', appUserId })

    const res = await request(env.app).delete(`/auth/credentials/token/${tokenId}`).set('Cookie', cookie).set('x-requested-with', 'test')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, logged_out: true })
    expect(res.headers['set-cookie'][0]).toMatch(/^session=;/)
  })

  it('clears instance credentials once the last token for that instance is removed', async () => {
    const { cookie, tokenId, instanceId } = await env.seedSession()
    await request(env.app).delete(`/auth/credentials/token/${tokenId}`).set('Cookie', cookie).set('x-requested-with', 'test')

    const rawDb = (await import('./db/index.js')).default
    const instance = rawDb.prepare('SELECT client_id, client_secret FROM instances WHERE id = ?').get(instanceId) as { client_id: string; client_secret: string }
    expect(instance.client_id).toBe('')
    expect(instance.client_secret).toBe('')
  })

  it('removes the app_user_roles row once the last token for that app user is removed', async () => {
    const { cookie, tokenId, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'admin')

    await request(env.app).delete(`/auth/credentials/token/${tokenId}`).set('Cookie', cookie).set('x-requested-with', 'test')

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT * FROM app_user_roles WHERE app_user_id = ?').get(appUserId)).toBeUndefined()
  })
})

describe('PATCH /auth/credentials/token/:token_id/color', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 401 without a session', async () => {
    const res = await request(env.app).patch('/auth/credentials/token/1/color').set('x-requested-with', 'test').send({ color: '#abcdef' })
    expect(res.status).toBe(401)
  })

  it('rejects a malformed color', async () => {
    const { cookie, tokenId } = await env.seedSession()
    const res = await request(env.app)
      .patch(`/auth/credentials/token/${tokenId}/color`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ color: 'red' })
    expect(res.status).toBe(400)
  })

  it('returns 404 for a token that does not belong to this app user', async () => {
    const { cookie } = await env.seedSession()
    const other = await env.seedSession({ instanceUrl: 'https://someone-else.social' })
    const res = await request(env.app)
      .patch(`/auth/credentials/token/${other.tokenId}/color`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ color: '#ABCDEF' })
    expect(res.status).toBe(404)
  })

  it('sets and lowercases a valid hex color', async () => {
    const { cookie, tokenId } = await env.seedSession()
    const res = await request(env.app)
      .patch(`/auth/credentials/token/${tokenId}/color`)
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ color: '#ABCDEF' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, color: '#abcdef' })
    const rawDb = (await import('./db/index.js')).default
    expect((rawDb.prepare('SELECT color FROM tokens WHERE id = ?').get(tokenId) as { color: string }).color).toBe('#abcdef')
  })

  it('clears the color when given null', async () => {
    const { cookie, tokenId } = await env.seedSession()
    await request(env.app).patch(`/auth/credentials/token/${tokenId}/color`).set('Cookie', cookie).set('x-requested-with', 'test').send({ color: '#abcdef' })
    const res = await request(env.app).patch(`/auth/credentials/token/${tokenId}/color`).set('Cookie', cookie).set('x-requested-with', 'test').send({ color: null })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, color: null })
  })
})

describe('DELETE /auth/credentials/instance', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 401 without a session', async () => {
    const res = await request(env.app).delete('/auth/credentials/instance').set('x-requested-with', 'test')
    expect(res.status).toBe(401)
  })

  it('returns 403 for a plain user role', async () => {
    const { cookie, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'user')
    const res = await request(env.app).delete('/auth/credentials/instance').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(403)
  })

  it('deletes all instance data for an owner and clears the cookie', async () => {
    const { cookie, instanceId, appUserId, tokenId, sessionId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')

    const res = await request(env.app).delete('/auth/credentials/instance').set('Cookie', cookie).set('x-requested-with', 'test')

    expect(res.status).toBe(200)
    expect(res.headers['set-cookie'][0]).toMatch(/^session=;/)

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM instances WHERE id = ?').get(instanceId)).toBeUndefined()
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)).toBeUndefined()
    expect(rawDb.prepare('SELECT id FROM sessions WHERE id = ?').get((await import('./db/index.js')).hashSessionId(sessionId))).toBeUndefined()
  })

  it('deletes recorded webhook deliveries for the instance', async () => {
    const { cookie, instanceId, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')
    await env.db.recordWebhookDelivery(instanceId, {
      event: null, username: null, signaturePresent: false, signatureValid: false, outcome: 'missing_signature',
    })
    expect(await env.db.listWebhookDeliveries(instanceId)).toHaveLength(1)

    await request(env.app).delete('/auth/credentials/instance').set('Cookie', cookie).set('x-requested-with', 'test')

    expect(await env.db.listWebhookDeliveries(instanceId)).toEqual([])
  })

  it('allows an admin (not just owner) to delete the instance', async () => {
    const { cookie, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'admin')
    const res = await request(env.app).delete('/auth/credentials/instance').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
  })

  it('deletes an instance that has scan history, leaving no rows behind', async () => {
    const { cookie, instanceId, appUserId, tokenId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')
    const rawDb = (await import('./db/index.js')).default
    const { instance_url } = rawDb.prepare('SELECT instance_url FROM instances WHERE id = ?').get(instanceId) as { instance_url: string }

    rawDb.prepare("INSERT INTO scanner_actions (instance_id, account_id, action) VALUES (?, 'a1', 'suspend')").run(instanceId)
    rawDb.prepare("INSERT INTO account_scan_results (instance_id, account_id, scan_run_id, score, raw_score, predicted_action) VALUES (?, 'a1', 1, 90, 90, 'suspend')").run(instanceId)
    rawDb.prepare("INSERT INTO scanner_daily_stats (instance_id, date) VALUES (?, '2026-01-01')").run(instanceId)
    rawDb.prepare("INSERT INTO notification_channels (instance_id, kind, label, webhook_url) VALUES (?, 'slack', 'l', 'u')").run(instanceId)
    // Both configs pin the token, as a running scanner and onboarding do.
    rawDb.prepare(`INSERT INTO bot_scanner_config (instance_id, preferred_token_id) VALUES (?, ?)
      ON CONFLICT(instance_id) DO UPDATE SET preferred_token_id = excluded.preferred_token_id`).run(instanceId, tokenId)
    rawDb.prepare('INSERT INTO onboarding_config (instance_id, preferred_token_id) VALUES (?, ?)').run(instanceId, tokenId)
    const { lastInsertRowid: postId } = rawDb.prepare("INSERT INTO onboarding_posts (instance_id, template) VALUES (?, 't')").run(instanceId)
    rawDb.prepare("INSERT INTO onboarding_post_sends (onboarding_post_id, instance_id, account_id) VALUES (?, ?, 'a1')").run(postId, instanceId)
    rawDb.prepare("INSERT INTO onboarding_signup_queue (instance_id, account_id, account_username, account_created_at, discovered_via) VALUES (?, 'a1', 'u', 1, 'webhook')").run(instanceId)
    rawDb.prepare("INSERT INTO ipqs_cache (type, key, result, instance_url) VALUES ('ip', 'k', '{}', ?)").run(instance_url)

    const res = await request(env.app).delete('/auth/credentials/instance').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)

    // Any table keyed to the instance, so a table added later is covered too.
    const tables = rawDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    const leftovers: string[] = []
    for (const { name } of tables) {
      const cols = (rawDb.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]).map((c) => c.name)
      if (cols.includes('instance_id') && rawDb.prepare(`SELECT 1 FROM "${name}" WHERE instance_id = ?`).get(instanceId)) leftovers.push(name)
      if (cols.includes('instance_url') && rawDb.prepare(`SELECT 1 FROM "${name}" WHERE instance_url = ?`).get(instance_url)) leftovers.push(name)
    }
    expect(leftovers).toEqual([])
  })

  it('invokes the onDeleteInstance hook', async () => {
    const onDeleteInstance = vi.fn()
    env = await loadApp({ onDeleteInstance })
    const { cookie, instanceId, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')

    await request(env.app).delete('/auth/credentials/instance').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(onDeleteInstance).toHaveBeenCalledWith(instanceId)
  })

  it('invokes the onInstanceDeleted hook after the deletion commits', async () => {
    const seenInstanceRows: number[] = []
    // SaaS hangs billing teardown off this; it must run once the instance
    // row is actually gone, not inside the deletion transaction.
    const onInstanceDeleted = vi.fn((id: string) => {
      const row = env.db.default.prepare('SELECT COUNT(*) AS c FROM instances WHERE id = ?').get(id) as { c: number }
      seenInstanceRows.push(row.c)
    })
    env = await loadApp({ onInstanceDeleted })
    const { cookie, instanceId, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')

    await request(env.app).delete('/auth/credentials/instance').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(onInstanceDeleted).toHaveBeenCalledWith(instanceId)
    expect(seenInstanceRows).toEqual([0])
  })

  it('still reports a successful deletion when onInstanceDeleted fails', async () => {
    // The data is already gone at that point — a billing hiccup must not
    // tell the caller their deletion failed.
    const onInstanceDeleted = vi.fn(async () => { throw new Error('billing provider down') })
    env = await loadApp({ onInstanceDeleted })
    const { cookie, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')

    const res = await request(env.app).delete('/auth/credentials/instance').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(onInstanceDeleted).toHaveBeenCalled()
  })
})

describe('DELETE /auth/credentials/instance/:token_id', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 401 without a session', async () => {
    const res = await request(env.app).delete('/auth/credentials/instance/1').set('x-requested-with', 'test')
    expect(res.status).toBe(401)
  })

  it('returns 403 for a plain user role', async () => {
    const { cookie, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'user')
    const res = await request(env.app).delete('/auth/credentials/instance/999').set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(403)
  })

  it('returns 404 when the target token is not linked to this app user', async () => {
    const { cookie, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')
    const other = await env.seedSession({ instanceUrl: 'https://someone-else.social' })

    const res = await request(env.app).delete(`/auth/credentials/instance/${other.tokenId}`).set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(404)
  })

  it('deletes a linked instance and reports logged_out: false when it is not the current instance', async () => {
    const { cookie, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')
    const linked = await env.seedSession({ instanceUrl: 'https://linked.social', appUserId })

    const res = await request(env.app).delete(`/auth/credentials/instance/${linked.tokenId}`).set('Cookie', cookie).set('x-requested-with', 'test')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, logged_out: false })
    expect(res.headers['set-cookie']).toBeUndefined()

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM instances WHERE id = ?').get(linked.instanceId)).toBeUndefined()
  })

  it('deletes the current instance, logs out, and clears the cookie', async () => {
    const { cookie, tokenId, instanceId, appUserId } = await env.seedSession()
    await setRole(env.db, appUserId, 'owner')

    const res = await request(env.app).delete(`/auth/credentials/instance/${tokenId}`).set('Cookie', cookie).set('x-requested-with', 'test')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, logged_out: true })
    expect(res.headers['set-cookie'][0]).toMatch(/^session=;/)

    const rawDb = (await import('./db/index.js')).default
    expect(rawDb.prepare('SELECT id FROM instances WHERE id = ?').get(instanceId)).toBeUndefined()
  })
})
