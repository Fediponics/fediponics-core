import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'

async function loadApp() {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('../test-helpers.js')
  const db = await import('../db/index.js')
  return { app: buildTestApp(), db, seedSession, rawDb: db.default }
}

async function seedAdminSession(env: Awaited<ReturnType<typeof loadApp>>) {
  const session = await env.seedSession()
  env.rawDb.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(session.appUserId, 'admin')
  return session
}

async function seedOwnerSession(env: Awaited<ReturnType<typeof loadApp>>) {
  const session = await env.seedSession()
  env.rawDb.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(session.appUserId, 'owner')
  return session
}

describe('POST /api/app/blocked — self-block prevention', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('signs the blocked user out and clears every tool choice of them', async () => {
    const session = await seedAdminSession(env)
    const mallory = await env.seedSession({ instanceUrl: 'https://mallory.social' })
    env.rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('mallory', mallory.tokenId)
    env.db.setScannerPreferredToken(mallory.instanceId, mallory.tokenId)
    await env.db.setOnboardingPreferredToken(mallory.instanceId, mallory.tokenId)

    const res = await request(env.app)
      .post('/api/app/blocked')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: mallory.tokenId })

    expect(res.status).toBe(200)
    expect(env.rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(mallory.tokenId)).toBe(env.db.ERASED_CREDENTIAL)
    expect(env.rawDb.prepare('SELECT 1 FROM sessions WHERE token_id = ?').get(mallory.tokenId)).toBeUndefined()
    expect(env.db.getScannerPreferredTokenId(mallory.instanceId)).toBeNull()
    expect((await env.db.getOnboardingConfig(mallory.instanceId)).preferred_token_id).toBeNull()
  })

  it('returns 400 when an admin tries to block themselves', async () => {
    const session = await seedAdminSession(env)
    env.rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('alice', session.tokenId)

    const res = await request(env.app)
      .post('/api/app/blocked')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: session.tokenId })

    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Cannot block yourself')
  })

  it('returns 400 when blocking another account linked to the same app user', async () => {
    const session = await seedAdminSession(env)
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    env.rawDb.prepare('UPDATE tokens SET username = ?, app_user_id = ? WHERE id = ?').run('alice', session.appUserId, other.tokenId)

    const res = await request(env.app)
      .post('/api/app/blocked')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: other.tokenId })

    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Cannot block yourself')
  })

  it('returns 400 when token_id is missing', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app)
      .post('/api/app/blocked')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({})
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('token_id required')
  })

  it('returns 404 for an unknown token_id', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app)
      .post('/api/app/blocked')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: 'nope' })
    expect(res.status).toBe(404)
  })

  it('returns 403 when caller is not an admin or owner', async () => {
    const { cookie } = await env.seedSession() // default 'user' role
    const res = await request(env.app)
      .post('/api/app/blocked')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: 'whatever' })
    expect(res.status).toBe(403)
  })

  it("blocks the user on their own instance, not the caller's", async () => {
    const session = await seedAdminSession(env)
    // Same username on the caller's instance: must be left alone.
    const bystander = await env.seedSession({ instanceUrl: 'https://bystander.social' })
    env.rawDb.prepare('UPDATE tokens SET instance_id = ?, username = ? WHERE id = ?').run(session.instanceId, 'alex', bystander.tokenId)
    const target = await env.seedSession({ instanceUrl: 'https://bad.example' })
    env.rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('alex', target.tokenId)

    const res = await request(env.app)
      .post('/api/app/blocked')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ token_id: target.tokenId })

    expect(res.status).toBe(200)
    const blocks = env.rawDb.prepare('SELECT username, instance_url FROM blocked_app_users').all()
    expect(blocks).toEqual([{ username: 'alex', instance_url: 'https://bad.example' }])
    expect(env.rawDb.prepare('SELECT 1 FROM sessions WHERE token_id = ?').get(target.tokenId)).toBeUndefined()
    expect(env.rawDb.prepare('SELECT 1 FROM sessions WHERE token_id = ?').get(bystander.tokenId)).toBeDefined()  })
})

describe('POST /api/app/claim-owner', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 409 when an owner already exists', async () => {
    // First session claims ownership.
    const first = await env.seedSession()
    env.rawDb.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(first.appUserId, 'owner')

    // Second session tries to claim — should be rejected.
    const second = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app)
      .post('/api/app/claim-owner')
      .set('Cookie', second.cookie)
      .set('x-requested-with', 'test')
      .send({})

    expect(res.status).toBe(409)
    expect(res.body.error).toBe('An owner already exists')
  })

  it('succeeds when no owner exists yet', async () => {
    const { cookie, appUserId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/app/claim-owner')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({})

    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    const row = env.rawDb.prepare("SELECT role FROM app_user_roles WHERE app_user_id = ?").get(appUserId) as { role: string } | undefined
    expect(row?.role).toBe('owner')
  })
})

describe('DELETE /api/app/sessions/:tokenId — self-revocation prevention', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 400 when an admin tries to revoke their own session', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app)
      .delete(`/api/app/sessions/${session.tokenId}`)
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Cannot revoke your own session')
  })
})

describe('PUT /api/app/roles', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 400 when an owner tries to change their own role', async () => {
    const session = await seedOwnerSession(env)
    const res = await request(env.app)
      .put('/api/app/roles')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ app_user_id: session.appUserId, role: 'admin' })

    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Cannot change your own role')
  })

  it('returns 403 when caller is not the owner', async () => {
    const session = await seedAdminSession(env) // admin but not owner
    const res = await request(env.app)
      .put('/api/app/roles')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ app_user_id: 999, role: 'admin' })

    expect(res.status).toBe(403)
    expect(res.body.error).toBe('Only the owner can manage roles')
  })

  it('returns 400 for an invalid role value', async () => {
    const session = await seedOwnerSession(env)
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app)
      .put('/api/app/roles')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ app_user_id: other.appUserId, role: 'superuser' })

    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/Role must be/)
  })

  it('returns 400 when app_user_id or role is missing', async () => {
    const session = await seedOwnerSession(env)
    const res = await request(env.app)
      .put('/api/app/roles')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ role: 'admin' })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('app_user_id and role required')
  })

  it('promotes another user to the given role', async () => {
    const session = await seedOwnerSession(env)
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app)
      .put('/api/app/roles')
      .set('Cookie', session.cookie)
      .set('x-requested-with', 'test')
      .send({ app_user_id: other.appUserId, role: 'admin' })
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    const row = env.rawDb.prepare('SELECT role FROM app_user_roles WHERE app_user_id = ?').get(other.appUserId) as { role: string }
    expect(row.role).toBe('admin')
  })
})

describe('POST /api/app/claim-owner — no app user on session', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 400 when the token has no app_user_id', async () => {
    const { cookie, tokenId } = await env.seedSession()
    env.rawDb.prepare('UPDATE tokens SET app_user_id = NULL WHERE id = ?').run(tokenId)
    const res = await request(env.app)
      .post('/api/app/claim-owner')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({})
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('No app user on session')
  })
})

describe('GET /api/app/sessions', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 403 for a non-admin caller', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/app/sessions').set('Cookie', cookie)
    expect(res.status).toBe(403)
  })

  it('marks the caller\'s own session with is_self:true', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app).get('/api/app/sessions').set('Cookie', session.cookie)
    expect(res.status).toBe(200)
    const own = res.body.sessions.find((s: { token_id: string }) => s.token_id === session.tokenId)
    expect(own.is_self).toBe(true)
  })

  it('reports has_owner:false when no owner role exists yet', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app).get('/api/app/sessions').set('Cookie', session.cookie)
    expect(res.body.has_owner).toBe(false)
  })

  it('reports has_owner:true once an owner exists', async () => {
    const session = await seedOwnerSession(env)
    const res = await request(env.app).get('/api/app/sessions').set('Cookie', session.cookie)
    expect(res.body.has_owner).toBe(true)
  })

  it('filters sessions by q against username or instance_url', async () => {
    const session = await seedAdminSession(env)
    env.rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('findme', session.tokenId)
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    env.rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('someone-else', other.tokenId)

    const res = await request(env.app).get('/api/app/sessions?q=findme').set('Cookie', session.cookie)
    expect(res.body.sessions).toHaveLength(1)
    expect(res.body.sessions[0].username).toBe('findme')
  })

  it('filters sessions by q case-insensitively', async () => {
    const session = await seedAdminSession(env)
    env.rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('FindMe', session.tokenId)

    const res = await request(env.app).get('/api/app/sessions?q=findme').set('Cookie', session.cookie)
    expect(res.body.sessions).toHaveLength(1)
    expect(res.body.sessions[0].username).toBe('FindMe')
  })

  // Regression guard: SQLite's LOWER() only folds ASCII, while
  // .toLowerCase() is Unicode-aware. Pre-lowering `q` in JS and comparing
  // against SQL LOWER(column) would fail to match an exact-case search
  // containing a non-ASCII uppercase letter.
  it('matches an exact-case search containing non-ASCII characters', async () => {
    const session = await seedAdminSession(env)
    env.rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('Émile', session.tokenId)

    const res = await request(env.app).get('/api/app/sessions?q=Émile').set('Cookie', session.cookie)
    expect(res.body.sessions).toHaveLength(1)
    expect(res.body.sessions[0].username).toBe('Émile')
  })

  it('paginates with page/limit', async () => {
    const session = await seedAdminSession(env)
    for (let i = 0; i < 3; i++) {
      await env.seedSession({ instanceUrl: `https://extra${i}.social` })
    }
    const res = await request(env.app).get('/api/app/sessions?limit=2&page=0').set('Cookie', session.cookie)
    expect(res.body.limit).toBe(2)
    expect(res.body.sessions.length).toBeLessThanOrEqual(2)
    expect(res.body.total_groups).toBeGreaterThanOrEqual(4)
  })

  it('does not merge distinct no-app_user_id (ephemeral) tokens that would have collided under the old integer sentinel', async () => {
    // The grouping key for a no-app_user_id token used to be -token_id, a
    // sentinel unique for integer ids. Under UUIDs, SQLite's unary minus
    // on TEXT coerces any non-digit-leading UUID to 0 — these two ids
    // reproduce that collision and must NOT be merged.
    const session = await seedAdminSession(env)
    const tokenA = 'aaaaaaaa-0000-0000-0000-000000000001'
    const tokenB = 'bbbbbbbb-0000-0000-0000-000000000002'
    env.rawDb.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, username, app_user_id) VALUES (?, ?, ?, ?, NULL)'
    ).run(tokenA, session.instanceId, 'tokA', 'ephemeral-a')
    env.rawDb.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, username, app_user_id) VALUES (?, ?, ?, ?, NULL)'
    ).run(tokenB, session.instanceId, 'tokB', 'ephemeral-b')
    env.rawDb.prepare('INSERT INTO sessions (id, token_id, last_used_at) VALUES (?, ?, unixepoch())').run('sess-a', tokenA)
    env.rawDb.prepare('INSERT INTO sessions (id, token_id, last_used_at) VALUES (?, ?, unixepoch())').run('sess-b', tokenB)

    const res = await request(env.app).get('/api/app/sessions').set('Cookie', session.cookie)
    const usernames = res.body.sessions.map((s: { username: string }) => s.username)
    expect(usernames).toContain('ephemeral-a')
    expect(usernames).toContain('ephemeral-b')
    // The real symptom of the collision: total_groups (used for pagination)
    // undercounts collided sentinels as a single group. 3 distinct groups here:
    // the admin's own token, plus the two ephemeral tokens.
    expect(res.body.total_groups).toBe(3)
  })
})

describe('DELETE /api/app/sessions/:tokenId', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 404 for an unknown token id', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app)
      .delete('/api/app/sessions/not-a-number')
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(404)
  })

  it('revokes a session on a different instance', async () => {
    const session = await seedAdminSession(env)
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app)
      .delete(`/api/app/sessions/${other.tokenId}`)
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(env.rawDb.prepare('SELECT 1 FROM sessions WHERE token_id = ?').get(other.tokenId)).toBeUndefined()
  })

  it('revokes another session on the same instance', async () => {
    const session = await seedAdminSession(env)
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    // Force the second token onto the same instance as the admin session.
    env.rawDb.prepare('UPDATE tokens SET instance_id = ? WHERE id = ?').run(session.instanceId, other.tokenId)
    const res = await request(env.app)
      .delete(`/api/app/sessions/${other.tokenId}`)
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    const remaining = env.rawDb.prepare('SELECT 1 FROM sessions WHERE token_id = ?').get(other.tokenId)
    expect(remaining).toBeUndefined()
  })

  it('returns 403 for a non-admin caller', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .delete('/api/app/sessions/1')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(403)
  })
})

describe('DELETE /api/app/tokens/:tokenId', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 400 when clearing your own token', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app)
      .delete(`/api/app/tokens/${session.tokenId}`)
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Cannot clear your own token')
  })

  it('returns 404 for an unknown token id', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app)
      .delete('/api/app/tokens/nope')
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(404)
  })

  it('clears a token on a different instance', async () => {
    const session = await seedAdminSession(env)
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app)
      .delete(`/api/app/tokens/${other.tokenId}`)
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(env.rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(other.tokenId)).toBe(env.db.ERASED_CREDENTIAL)
  })

  it('erases the token and its sessions but keeps the row, so re-auth is the same app user', async () => {
    const session = await seedAdminSession(env)
    const other = await env.seedSession({ instanceUrl: 'https://clearme.social' })
    env.rawDb.prepare('UPDATE tokens SET instance_id = ? WHERE id = ?').run(session.instanceId, other.tokenId)
    env.db.setScannerPreferredToken(session.instanceId, other.tokenId)
    const res = await request(env.app)
      .delete(`/api/app/tokens/${other.tokenId}`)
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(env.rawDb.prepare('SELECT app_user_id, access_token FROM tokens WHERE id = ?').get(other.tokenId))
      .toEqual({ app_user_id: other.appUserId, access_token: env.db.ERASED_CREDENTIAL })
    expect(env.rawDb.prepare('SELECT 1 FROM sessions WHERE token_id = ?').get(other.tokenId)).toBeUndefined()
    expect(env.db.getScannerPreferredTokenId(session.instanceId)).toBeNull()
  })

  it('drops the last staff confirmation, so nothing held through the token outlasts it', async () => {
    const session = await seedAdminSession(env)
    const other = await env.seedSession({ instanceUrl: 'https://staff.social' })
    env.rawDb.prepare('UPDATE tokens SET staff_verified_at = ? WHERE id = ?').run(Math.floor(Date.now() / 1000), other.tokenId)
    await request(env.app)
      .delete(`/api/app/tokens/${other.tokenId}`)
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(env.rawDb.prepare('SELECT staff_verified_at FROM tokens WHERE id = ?').pluck().get(other.tokenId)).toBeNull()
  })
})

describe('GET/DELETE /api/app/blocked', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('GET returns 403 for a non-admin caller', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/app/blocked').set('Cookie', cookie)
    expect(res.status).toBe(403)
  })

  it('GET returns blocked users from every instance', async () => {
    const session = await seedAdminSession(env)
    const instanceUrl = env.rawDb.prepare('SELECT instance_url FROM instances WHERE id = ?').get(session.instanceId) as { instance_url: string }
    env.rawDb.prepare('INSERT INTO blocked_app_users (id, username, instance_url) VALUES (?, ?, ?)').run(env.db.newId(), 'spammer', instanceUrl.instance_url)
    env.rawDb.prepare('INSERT INTO blocked_app_users (id, username, instance_url) VALUES (?, ?, ?)').run(env.db.newId(), 'other-instance-user', 'https://other.social')

    const res = await request(env.app).get('/api/app/blocked').set('Cookie', session.cookie)
    expect(res.status).toBe(200)
    expect(res.body.map((b: { username: string }) => b.username).sort()).toEqual(['other-instance-user', 'spammer'])
  })

  it('POST blocking a user deletes their existing sessions', async () => {
    const session = await seedAdminSession(env)
    const target = await env.seedSession({ instanceUrl: 'https://target.social' })
    env.rawDb.prepare('UPDATE tokens SET instance_id = ?, username = ? WHERE id = ?').run(session.instanceId, 'blockme', target.tokenId)

    const res = await request(env.app)
      .post('/api/app/blocked')
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
      .send({ token_id: target.tokenId })
    expect(res.status).toBe(200)
    const remaining = env.rawDb.prepare('SELECT 1 FROM sessions WHERE token_id = ?').get(target.tokenId)
    expect(remaining).toBeUndefined()
  })

  it('DELETE returns 404 for an id that doesn\'t match any row', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app)
      .delete('/api/app/blocked/nope')
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(404)
  })

  it('DELETE returns 404 when the row does not exist', async () => {
    const session = await seedAdminSession(env)
    const res = await request(env.app)
      .delete('/api/app/blocked/999999')
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(404)
  })

  it('DELETE removes an existing block on another instance', async () => {
    const session = await seedAdminSession(env)
    const id = env.db.newId()
    env.rawDb.prepare('INSERT INTO blocked_app_users (id, username, instance_url) VALUES (?, ?, ?)').run(id, 'toremove', 'https://other.social')
    const res = await request(env.app)
      .delete(`/api/app/blocked/${id}`)
      .set('Cookie', session.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
  })
})

describe('owners are protected from admins', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  async function seedAdminAndOwner() {
    const admin = await seedAdminSession(env)
    const instanceUrl = (env.rawDb.prepare('SELECT i.instance_url FROM instances i JOIN tokens t ON t.instance_id = i.id WHERE t.id = ?').get(admin.tokenId) as { instance_url: string }).instance_url
    const ownerAppUserId = env.db.newId()
    env.rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(ownerAppUserId)
    env.rawDb.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(ownerAppUserId, 'owner')
    const ownerTokenId = env.db.newId()
    const instanceId = (env.rawDb.prepare('SELECT instance_id FROM tokens WHERE id = ?').get(admin.tokenId) as { instance_id: string }).instance_id
    env.rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, app_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(ownerTokenId, instanceId, 'owner-token', 'Bearer', 'admin:read', 'theowner', ownerAppUserId)
    await env.db.createSession(ownerTokenId)
    return { admin, ownerTokenId, instanceUrl }
  }

  const ownerSessions = (tokenId: string) =>
    (env.rawDb.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_id = ?').get(tokenId) as { n: number }).n

  it('an admin cannot block the owner', async () => {
    const { admin, ownerTokenId } = await seedAdminAndOwner()
    const res = await request(env.app).post('/api/app/blocked').set('Cookie', admin.cookie).set('x-requested-with', 'test').send({ token_id: ownerTokenId })
    expect(res.status).toBe(403)
    expect(ownerSessions(ownerTokenId)).toBe(1)
    expect(env.rawDb.prepare("SELECT 1 FROM blocked_app_users WHERE username = 'theowner'").get()).toBeUndefined()
  })

  it("an admin cannot revoke the owner's sessions", async () => {
    const { admin, ownerTokenId } = await seedAdminAndOwner()
    const res = await request(env.app).delete(`/api/app/sessions/${ownerTokenId}`).set('Cookie', admin.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(403)
    expect(ownerSessions(ownerTokenId)).toBe(1)
  })

  it("an admin cannot clear the owner's token", async () => {
    const { admin, ownerTokenId } = await seedAdminAndOwner()
    const res = await request(env.app).delete(`/api/app/tokens/${ownerTokenId}`).set('Cookie', admin.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(403)
    expect(env.rawDb.prepare('SELECT 1 FROM tokens WHERE id = ?').get(ownerTokenId)).toBeDefined()
  })

  it('an admin can still act on ordinary users', async () => {
    const admin = await seedAdminSession(env)
    const instanceId = (env.rawDb.prepare('SELECT instance_id FROM tokens WHERE id = ?').get(admin.tokenId) as { instance_id: string }).instance_id
    const userTokenId = env.db.newId()
    env.rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userTokenId, instanceId, 'user-token', 'Bearer', 'admin:read', 'someuser')
    const res = await request(env.app).delete(`/api/app/tokens/${userTokenId}`).set('Cookie', admin.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
  })

  it('an owner can act on another owner', async () => {
    const { admin, ownerTokenId } = await seedAdminAndOwner()
    env.rawDb.prepare("UPDATE app_user_roles SET role = 'owner' WHERE app_user_id = ?").run(admin.appUserId)
    const res = await request(env.app).delete(`/api/app/sessions/${ownerTokenId}`).set('Cookie', admin.cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(ownerSessions(ownerTokenId)).toBe(0)
  })
})

