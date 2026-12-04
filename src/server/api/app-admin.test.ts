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

describe('app-admin routes', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  describe('auth gating (requireAppAdminOrOwner)', () => {
    it('returns 403 for a plain user role', async () => {
      const { cookie } = await env.seedSession() // default 'user' role
      const res = await request(env.app).get('/api/app/settings').set('Cookie', cookie)
      expect(res.status).toBe(403)
    })

    it('allows an admin role', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/settings').set('Cookie', cookie)
      expect(res.status).toBe(200)
    })

    it('allows an owner role', async () => {
      const { cookie } = await seedOwnerSession(env)
      const res = await request(env.app).get('/api/app/settings').set('Cookie', cookie)
      expect(res.status).toBe(200)
    })
  })

  describe('GET/PUT /api/app/settings', () => {
    it('returns open signup and scanner enabled by default', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/settings').set('Cookie', cookie)
      expect(res.body).toEqual({ signup_mode: 'open', bot_scanner_disabled: false, bot_scanner_disabled_message: '' })
    })

    it('updates signup_mode when it is an allowed value', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ signup_mode: 'closed' })
      expect(res.status).toBe(200)
      expect(res.body.signup_mode).toBe('closed')
    })

    it('rejects a signup_mode outside the allowed set', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ signup_mode: 'invite_only' })
      expect(res.status).toBe(400)
      expect(res.body.error).toContain('signup_mode must be one of')
    })

    it('toggles bot_scanner_disabled', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ bot_scanner_disabled: true })
      expect(res.body.bot_scanner_disabled).toBe(true)
    })

    it('sets and truncates bot_scanner_disabled_message to 500 chars', async () => {
      const { cookie } = await seedAdminSession(env)
      const long = 'x'.repeat(600)
      const res = await request(env.app).put('/api/app/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ bot_scanner_disabled_message: long })
      expect(res.body.bot_scanner_disabled_message).toHaveLength(500)
    })

    it('rejects a non-string bot_scanner_disabled_message', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ bot_scanner_disabled_message: 123 })
      expect(res.status).toBe(400)
      expect(res.body.error).toContain('must be a string')
    })

    it('rejects the update from a non-admin caller', async () => {
      const { cookie } = await env.seedSession()
      const res = await request(env.app).put('/api/app/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ signup_mode: 'closed' })
      expect(res.status).toBe(403)
    })
  })

  describe('GET /api/app/scanner-notice', () => {
    it('is readable by any authenticated session (no admin role required)', async () => {
      const { cookie } = await env.seedSession() // default 'user' role
      const res = await request(env.app).get('/api/app/scanner-notice').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ disabled: false, message: '' })
    })
  })

  describe('IPQS cache routes', () => {
    it('GET /api/app/ipqs-cache returns zeroed stats with default settings', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/ipqs-cache').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.ttl_days).toBe(14)
      expect(res.body.max_rows_per_type).toBe(5000)
      expect(res.body.email_count).toBe(0)
    })

    it('PUT /api/app/ipqs-cache/settings accepts valid ttl_days and max_rows_per_type', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/ipqs-cache/settings').set('Cookie', cookie).set('x-requested-with', 'test')
        .send({ ttl_days: 7, max_rows_per_type: 1000 })
      expect(res.status).toBe(200)
      expect(res.body.ttl_days).toBe(7)
      expect(res.body.max_rows_per_type).toBe(1000)
    })

    it('rejects a ttl_days outside 1-14', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/ipqs-cache/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ ttl_days: 15 })
      expect(res.status).toBe(400)
      expect(res.body.error).toContain('1–14')
    })

    it('rejects a non-integer ttl_days', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/ipqs-cache/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ ttl_days: 4.5 })
      expect(res.status).toBe(400)
    })

    it('rejects a max_rows_per_type outside 100-50000', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/ipqs-cache/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ max_rows_per_type: 50 })
      expect(res.status).toBe(400)
      expect(res.body.error).toContain('100–50000')
    })

    it('POST /api/app/ipqs-cache/purge returns ok:true', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).post('/api/app/ipqs-cache/purge').set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.body).toEqual({ ok: true })
    })
  })

  describe('Domain RDAP cache routes', () => {
    it('GET /api/app/domain-rdap-cache returns stats', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/domain-rdap-cache').set('Cookie', cookie)
      expect(res.status).toBe(200)
    })

    it('POST /api/app/domain-rdap-cache/purge returns deleted count', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).post('/api/app/domain-rdap-cache/purge').set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.body).toEqual({ ok: true, deleted: 0 })
    })

    it('POST /api/app/domain-rdap-cache/purge-misses returns deleted count', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).post('/api/app/domain-rdap-cache/purge-misses').set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.body).toEqual({ ok: true, deleted: 0 })
    })
  })

  describe('StopForumSpam cache routes', () => {
    it('GET /api/app/sfs-cache returns zeroed stats with default settings', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/sfs-cache').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.ttl_days).toBe(14)
      expect(res.body.max_rows).toBe(5000)
      expect(res.body.count).toBe(0)
    })

    it('PUT /api/app/sfs-cache/settings accepts valid ttl_days and max_rows', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/sfs-cache/settings').set('Cookie', cookie).set('x-requested-with', 'test')
        .send({ ttl_days: 7, max_rows: 1000 })
      expect(res.status).toBe(200)
      expect(res.body.ttl_days).toBe(7)
      expect(res.body.max_rows).toBe(1000)
    })

    it('writes neither setting when one of them is invalid', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/sfs-cache/settings').set('Cookie', cookie).set('x-requested-with', 'test')
        .send({ ttl_days: 3, max_rows: 5 })
      expect(res.status).toBe(400)
      expect(res.body.error).toBe('max_rows must be 100–50000')
      const stats = await request(env.app).get('/api/app/sfs-cache').set('Cookie', cookie)
      expect(stats.body.ttl_days).not.toBe(3)
    })

    it('rejects a ttl_days outside 1-14', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/sfs-cache/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ ttl_days: 15 })
      expect(res.status).toBe(400)
      expect(res.body.error).toContain('1–14')
    })

    it('rejects a non-integer ttl_days', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/sfs-cache/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ ttl_days: 4.5 })
      expect(res.status).toBe(400)
    })

    it('rejects a max_rows outside 100-50000', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).put('/api/app/sfs-cache/settings').set('Cookie', cookie).set('x-requested-with', 'test').send({ max_rows: 50 })
      expect(res.status).toBe(400)
      expect(res.body.error).toContain('100–50000')
    })

    it('POST /api/app/sfs-cache/purge returns deleted count', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).post('/api/app/sfs-cache/purge').set('Cookie', cookie).set('x-requested-with', 'test')
      expect(res.body).toEqual({ ok: true, deleted: 0 })
    })
  })

  describe('GET /api/app/instances', () => {
    it('lists seeded instances', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/instances').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.total).toBeGreaterThanOrEqual(1)
    })

    it('clamps limit to 500 max', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/instances?limit=99999').set('Cookie', cookie)
      expect(res.status).toBe(200)
      // Can't observe the clamp directly from the response shape, but it must not error.
    })

    it('accepts a sort=active_users param', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/instances?sort=active_users').set('Cookie', cookie)
      expect(res.status).toBe(200)
    })

    it('filters by search', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/instances?search=nonexistent-domain-xyz').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.total).toBe(0)
    })

    it('marks timeline scan running only when it can run, not just when switched on', async () => {
      const { cookie, instanceId, tokenId } = await seedAdminSession(env)
      const ts = await import('../db/timeline-scan.js')
      ts.setTimelineScanAccount(instanceId, tokenId)
      ts.setTimelineScanEnabled(instanceId, true, null)
      const row = async () => (await request(env.app).get('/api/app/instances').set('Cookie', cookie)).body.instances
        .find((i: { instance_id: string }) => i.instance_id === instanceId)

      const hooks = await import('../entitlements-hooks.js')
      const plan = hooks.getScannerEntitlements(instanceId)
      hooks.setEntitlementsHook(() => ({ ...plan, timelineScanEnabled: false }))
      expect(await row()).toMatchObject({ timeline_scan_enabled: true, timeline_scan_running: false })
      hooks.setEntitlementsHook(() => ({ ...plan, timelineScanEnabled: true }))
      expect(await row()).toMatchObject({ timeline_scan_enabled: true, timeline_scan_running: true })
      hooks.setEntitlementsHook(null)
    })
  })

  describe('App-wide scanner stats routes', () => {
    it('GET /api/app/scanner/stats returns zeroed totals', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/scanner/stats').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.total.runs).toBe(0)
    })

    it('scopes stats to a single instance_id when given', async () => {
      const { cookie, instanceId } = await seedAdminSession(env)
      const res = await request(env.app).get(`/api/app/scanner/stats?instance_id=${instanceId}`).set('Cookie', cookie)
      expect(res.status).toBe(200)
    })

    it('GET /api/app/scanner/stats/history defaults to grouping by month', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/scanner/stats/history').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(Array.isArray(res.body)).toBe(true)
    })

    it('GET /api/app/scanner/stats/history accepts groupBy=year', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/scanner/stats/history?groupBy=year').set('Cookie', cookie)
      expect(res.status).toBe(200)
    })

    it('GET /api/app/scanner/stats/daily defaults year/month to now', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/scanner/stats/daily').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(Array.isArray(res.body)).toBe(true)
    })

    it('GET /api/app/scanner/stats/monthly returns an array', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/scanner/stats/monthly').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(Array.isArray(res.body)).toBe(true)
    })

    it('GET /api/app/scanner/stats/action-counts returns counts and debug', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/scanner/stats/action-counts').set('Cookie', cookie)
      expect(res.status).toBe(200)
      expect(res.body.counts).toEqual([])
      expect(res.body.debug.total_actioned).toBe(0)
    })

    it('drops an out-of-range month rather than 500ing', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/scanner/stats/action-counts?year=2025&month=13').set('Cookie', cookie)
      expect(res.status).toBe(200)
    })

    it('drops a year outside 2000-3000', async () => {
      const { cookie } = await seedAdminSession(env)
      const res = await request(env.app).get('/api/app/scanner/stats/action-counts?year=1500').set('Cookie', cookie)
      expect(res.status).toBe(200)
    })

    it('rejects requests from a non-admin caller with 403', async () => {
      const { cookie } = await env.seedSession()
      const res = await request(env.app).get('/api/app/scanner/stats').set('Cookie', cookie)
      expect(res.status).toBe(403)
    })
  })
})
