import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

const syncTimelineScanNow = vi.fn()
vi.mock('./timeline-scan/supervisor.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./timeline-scan/supervisor.js')>(),
  syncTimelineScanNow: () => syncTimelineScanNow(),
}))

async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  // An instance administrator, who alone may change token storage.
  const seedAdmin = async () => {
    const s = await seedSession()
    db.default.prepare('UPDATE tokens SET is_instance_admin = 1 WHERE id = ?').run(s.tokenId)
    return s
  }
  return { app: buildTestApp(), db, seedSession, seedAdmin }
}

describe('/api/token-storage', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  const put = (cookie: string, ephemeral: unknown) =>
    request(env.app).put('/api/token-storage').set('Cookie', cookie).set('x-requested-with', 'test').send({ ephemeral })

  it('says whether the instance is Ephemeral and whether the caller may change it', async () => {
    const admin = await env.seedAdmin()
    expect((await request(env.app).get('/api/token-storage').set('Cookie', admin.cookie)).body)
      .toEqual({ ephemeral: false, can_change: true, orphan_token_count: 0 })
    const mod = await env.seedSession({ instanceUrl: 'https://mod.social' })
    expect((await request(env.app).get('/api/token-storage').set('Cookie', mod.cookie)).body.can_change).toBe(false)
  })

  it('refuses anyone but an instance administrator', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const res = await put(cookie, true)
    expect(res.status).toBe(403)
    expect(env.db.isEphemeralInstance(instanceId)).toBe(false)
  })

  it('rejects a non-boolean', async () => {
    const { cookie } = await env.seedAdmin()
    expect((await put(cookie, 'yes')).status).toBe(400)
  })

  it("switching to Ephemeral turns off unattended scanning and signs out every token nobody is signed in with, keeping the caller's and every tool's choice", async () => {
    const { cookie, instanceId, tokenId } = await env.seedAdmin()
    env.db.updateScannerConfig(instanceId, { enabled: true, interval_enabled: true })
    const insert = env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'tok', 'Bearer', 'admin:read', ?)")
    const orphan = crypto.randomUUID()
    const onboarding = crypto.randomUUID()
    insert.run(orphan, instanceId, 'old')
    insert.run(onboarding, instanceId, 'welcome-bot')
    await env.db.setOnboardingPreferredToken(instanceId, onboarding)

    const res = await put(cookie, true)

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ephemeral: true, orphan_token_count: 0 })
    expect(env.db.getOrCreateScannerConfig(instanceId)).toMatchObject({ ephemeral_token_mode: true, enabled: false, interval_enabled: false })
    expect(env.db.isUsableToken(instanceId, tokenId)).toBe(true)
    // Nothing sends unattended in Ephemeral mode, so the onboarding token isn't kept,
    // but onboarding still runs as that person once they sign in again.
    expect(env.db.isUsableToken(instanceId, onboarding)).toBe(false)
    expect((await env.db.getOnboardingConfig(instanceId)).preferred_token_id).toBe(onboarding)
    expect(env.db.default.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(orphan)).toBe('')
  })

  it("clears onboarding's saved warnings on switching to Ephemeral, since unattended sends stop", async () => {
    const { cookie, instanceId } = await env.seedAdmin()
    await env.db.setOnboardingLastSendWarning(instanceId, 'old send warning')
    await env.db.setOnboardingBudgetWarning(instanceId, 'old budget warning')
    await put(cookie, true)
    expect(await env.db.getOnboardingConfig(instanceId)).toMatchObject({ last_send_warning: null, last_budget_warning: null })
  })

  it("clears timeline scan's migration notice on switching to Ephemeral, since it says tokens are stored", async () => {
    const { cookie, instanceId } = await env.seedAdmin()
    const ts = await import('./db/timeline-scan.js')
    env.db.default.prepare('INSERT INTO timeline_scan_config (instance_id, storage_notice) VALUES (?, 1)').run(instanceId)
    expect(ts.getTimelineScanConfig(instanceId).storage_notice).toBe(true)
    await put(cookie, true)
    expect(ts.getTimelineScanConfig(instanceId).storage_notice).toBe(false)
  })

  it('counts leftover tokens only in Ephemeral mode, where they are leaks', async () => {
    const { cookie, instanceId } = await env.seedAdmin()
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, 'tok', 'Bearer', 'admin:read')")
      .run(crypto.randomUUID(), instanceId)
    expect((await request(env.app).get('/api/token-storage').set('Cookie', cookie)).body.orphan_token_count).toBe(0)
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    expect((await request(env.app).get('/api/token-storage').set('Cookie', cookie)).body.orphan_token_count).toBe(1)
  })

  it('switching back to stored tokens leaves the scanner off, to be switched on again', async () => {
    const { cookie, instanceId } = await env.seedAdmin()
    await put(cookie, true)
    const res = await put(cookie, false)
    expect(res.body.ephemeral).toBe(false)
    expect(env.db.getOrCreateScannerConfig(instanceId)).toMatchObject({ ephemeral_token_mode: false, enabled: false })
  })

  it("resyncs timeline scan's stream at once on each change, since it may now need to stop or start", async () => {
    const { cookie } = await env.seedAdmin()
    syncTimelineScanNow.mockClear()
    await put(cookie, true)
    expect(syncTimelineScanNow).toHaveBeenCalledTimes(1)
    await put(cookie, false)
    expect(syncTimelineScanNow).toHaveBeenCalledTimes(2)
    await put(cookie, false)
    expect(syncTimelineScanNow).toHaveBeenCalledTimes(2)
  })

  it('does nothing when the mode is unchanged', async () => {
    const { cookie, instanceId } = await env.seedAdmin()
    await put(cookie, true)
    const stale = crypto.randomUUID()
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, 'tok', 'Bearer', 'admin:read')").run(stale, instanceId)
    await put(cookie, true)
    expect(env.db.countOrphanTokensForInstance(instanceId)).toBe(1)
  })
})
