import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'

// Each test gets a fresh in-memory DB and freshly-imported app. The import
// order matters: routes capture the DB module at import time, so we MUST
// reset modules and re-import everything from inside beforeEach.
async function loadApp() {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), db, seedSession }
}

describe('POST /api/scanner/config — ephemeral mode invariant', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('forces interval_enabled=false when ephemeral_token_mode is enabled', async () => {
    const { cookie, instanceId } = await env.seedSession()

    // Baseline: interval is on, ephemeral off
    env.db.updateScannerConfig(instanceId, { interval_enabled: true, ephemeral_token_mode: false })
    expect(env.db.getOrCreateScannerConfig(instanceId).interval_enabled).toBe(true)

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ephemeral_token_mode: true })

    expect(res.status).toBe(200)
    const after = env.db.getOrCreateScannerConfig(instanceId)
    expect(after.ephemeral_token_mode).toBe(true)
    expect(after.interval_enabled).toBe(false)
  })

  it('leaves interval_enabled alone when ephemeral_token_mode stays false', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { interval_enabled: true, ephemeral_token_mode: false })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ephemeral_token_mode: false })

    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).interval_enabled).toBe(true)
  })

  it('forces enabled=false when ephemeral_token_mode is enabled', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { enabled: true, ephemeral_token_mode: false })
    expect(env.db.getOrCreateScannerConfig(instanceId).enabled).toBe(true)

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ephemeral_token_mode: true })

    expect(res.status).toBe(200)
    const after = env.db.getOrCreateScannerConfig(instanceId)
    expect(after.ephemeral_token_mode).toBe(true)
    expect(after.enabled).toBe(false)
  })

  it('refuses to flip enabled=true while ephemeral_token_mode is already on', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { enabled: false, ephemeral_token_mode: true })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ enabled: true })

    expect(res.status).toBe(200)
    // Server-side invariant forces enabled back to false even though the
    // patch tried to set it true. Protects the API against UI bugs that
    // bypass the disabled toggle.
    expect(env.db.getOrCreateScannerConfig(instanceId).enabled).toBe(false)
  })

  it('saves ephemeral_token_mode=false without throwing (regression: NULL on NOT NULL column)', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ephemeral_token_mode: false })
    // Pre-fix this would crash with a SQLite NOT NULL constraint violation,
    // surfaced as a 500. The fix routes the value around applyBool/stored().
    expect(res.status).toBe(200)
  })
})

describe('POST /api/scanner/config — auto-clear orphans on enable', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('clears existing orphan tokens when ephemeral mode flips false→true', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    // Insert a sibling token with no session — that's an orphan.
    const orphan = rawDb.prepare(
      'INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'orphan-token', 'Bearer', 'admin:read').lastInsertRowid as number
    expect(env.db.countOrphanTokensForInstance(instanceId)).toBe(1)

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ephemeral_token_mode: true })

    expect(res.status).toBe(200)
    expect(env.db.countOrphanTokensForInstance(instanceId)).toBe(0)
    // The caller's own token must survive
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)).toBeDefined()
    // The orphan must be gone
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(orphan)).toBeUndefined()
  })

  it('does NOT re-clear when ephemeral mode stays true across saves', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })

    const rawDb = (await import('./db/index.js')).default
    // After the toggle, the user adds (somehow) a stale token. We should NOT
    // wipe it on the next config save — only the false→true transition does that.
    const stale = rawDb.prepare(
      'INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'stale-token', 'Bearer', 'admin:read').lastInsertRowid as number

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ephemeral_token_mode: true, max_account_age_days: 5 })

    expect(res.status).toBe(200)
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(stale)).toBeDefined()
    // The user would then see the orphan warning surface elsewhere (banner,
    // /bot-scanner/run warnings) and clear it manually.
    expect(env.db.countOrphanTokensForInstance(instanceId)).toBe(1)
  })
})

describe('GET /api/scanner/config — orphan_token_count', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 0 when ephemeral mode is off, regardless of orphan tokens', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'orphan-1', 'Bearer', 'admin:read')

    const res = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.orphan_token_count).toBe(0)
    expect(res.body.ephemeral_token_mode).toBe(false)
  })

  it('returns the live count when ephemeral mode is on', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'orphan-a', 'Bearer', 'admin:read')
    rawDb.prepare('INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'orphan-b', 'Bearer', 'admin:read')

    const res = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.orphan_token_count).toBe(2)
  })
})

describe('POST /api/scanner/clear-orphan-tokens', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('removes orphan tokens for the caller\'s instance, preserves the caller\'s token', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    const rawDb = (await import('./db/index.js')).default
    const orphan = rawDb.prepare('INSERT INTO tokens (instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'orphan-x', 'Bearer', 'admin:read').lastInsertRowid as number

    const res = await request(env.app)
      .post('/api/scanner/clear-orphan-tokens')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, removed: 1 })
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(tokenId)).toBeDefined()
    expect(rawDb.prepare('SELECT id FROM tokens WHERE id = ?').get(orphan)).toBeUndefined()
  })

  it('returns 401 without a session', async () => {
    const res = await request(env.app)
      .post('/api/scanner/clear-orphan-tokens')
      .set('x-requested-with', 'test')
    expect(res.status).toBe(401)
  })

  it('returns 403 without the x-requested-with CSRF guard', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/clear-orphan-tokens')
      .set('Cookie', cookie)
    expect(res.status).toBe(403)
  })
})

describe('IP reputation settings via POST /config', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('GET /config defaults vendor=ipqs and both enabled flags=true', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.ip_reputation_vendor).toBe('ipqs')
    expect(res.body.ipqs_enabled).toBe(true)
    expect(res.body.abuseipdb_enabled).toBe(true)
  })

  it('POST /config persists ip_reputation_vendor, ipqs_enabled, abuseipdb_enabled', async () => {
    const { cookie } = await env.seedSession()
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ip_reputation_vendor: 'abuseipdb', ipqs_enabled: false, abuseipdb_enabled: false })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.ip_reputation_vendor).toBe('abuseipdb')
    expect(get.body.ipqs_enabled).toBe(false)
    expect(get.body.abuseipdb_enabled).toBe(false)
  })

  it('POST /config rejects invalid ip_reputation_vendor with 400 and persists nothing', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ip_reputation_vendor: 'gibberish', ipqs_enabled: false })
    expect(res.status).toBe(400)
    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    // Vendor untouched, AND the sibling ipqs_enabled write was never applied.
    expect(get.body.ip_reputation_vendor).toBe('ipqs')
    expect(get.body.ipqs_enabled).toBe(true)
  })
})

describe('AbuseIPDB key routes', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  // A plausible-looking 80-char AbuseIPDB key (content arbitrary, length matters)
  const VALID_KEY = 'a'.repeat(80)

  it('GET /abuseipdb-key returns has_key=false on a fresh instance', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .get('/api/scanner/abuseipdb-key')
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ has_key: false, masked_key: null })
  })

  it('POST /abuseipdb-key stores a valid key and returns it masked', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/abuseipdb-key')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ api_key: VALID_KEY })
    expect(res.status).toBe(200)
    expect(res.body.has_key).toBe(true)
    expect(res.body.masked_key).toMatch(/^•+aaaa$/)
    expect(res.body.masked_key).not.toContain(VALID_KEY.slice(0, 60))
  })

  it('POST /abuseipdb-key with api_key=null clears the stored key', async () => {
    const { cookie } = await env.seedSession()
    await request(env.app)
      .post('/api/scanner/abuseipdb-key')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ api_key: VALID_KEY })

    const res = await request(env.app)
      .post('/api/scanner/abuseipdb-key')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ api_key: null })
    expect(res.status).toBe(200)
    expect(res.body.has_key).toBe(false)
    expect(res.body.masked_key).toBeNull()
  })

  // Regression guard: the endpoint must reject obvious paste errors. A real
  // AbuseIPDB key is 80 hex chars; we accept 40–200 as a sane envelope.
  it('POST /abuseipdb-key rejects a too-short key with 400', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/abuseipdb-key')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ api_key: 'short' })
    expect(res.status).toBe(400)
  })

  it('POST /abuseipdb-key rejects a too-long key with 400', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/abuseipdb-key')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ api_key: 'a'.repeat(500) })
    expect(res.status).toBe(400)
  })

  // Regression guard: the `enabled` flag used to live on this endpoint and was
  // moved to POST /config. The endpoint must silently ignore it now — no write,
  // no 400, and no leakage in the response shape.
  it('POST /abuseipdb-key ignores an enabled field in the body', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const instance = env.db.getInstanceById(instanceId)!
    env.db.setInstanceSetting(instance.instance_url, 'abuseipdb_enabled', '1')

    const res = await request(env.app)
      .post('/api/scanner/abuseipdb-key')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ enabled: false })
    expect(res.status).toBe(200)
    expect(res.body).not.toHaveProperty('enabled')
    expect(env.db.getInstanceSetting(instance.instance_url, 'abuseipdb_enabled')).toBe('1')
  })
})

describe('IPQS key routes', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  // Regression guard: same as the abuseipdb sibling above — `enabled` moved
  // to POST /config, this endpoint manages only the key.
  it('POST /ipqs-key ignores an enabled field in the body', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const instance = env.db.getInstanceById(instanceId)!
    env.db.setInstanceSetting(instance.instance_url, 'ipqs_enabled', '1')

    const res = await request(env.app)
      .post('/api/scanner/ipqs-key')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ enabled: false })
    expect(res.status).toBe(200)
    expect(res.body).not.toHaveProperty('enabled')
    expect(env.db.getInstanceSetting(instance.instance_url, 'ipqs_enabled')).toBe('1')
  })
})

describe('POST /api/scanner/config — action messages', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('stores a custom action message trimmed of surrounding whitespace', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ silence_action_message: '   please appeal at example.com   ' })
    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).silence_action_message)
      .toBe('please appeal at example.com')
  })

  it('normalizes a whitespace-only message to null (so the default applies)', async () => {
    const { cookie, instanceId } = await env.seedSession()
    // Seed a custom value first so we can prove the null write happens.
    env.db.updateScannerConfig(instanceId, { silence_action_message: 'old custom' })
    expect(env.db.getOrCreateScannerConfig(instanceId).silence_action_message).toBe('old custom')

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ silence_action_message: '   \n\t  ' })
    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).silence_action_message).toBeNull()
  })

  it('normalizes an empty string to null', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { freeze_action_message: 'old custom' })
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ freeze_action_message: '' })
    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).freeze_action_message).toBeNull()
  })

  it('accepts an explicit null to clear a custom message', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { suspend_action_message: 'old custom' })
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ suspend_action_message: null })
    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).suspend_action_message).toBeNull()
  })

  it('rejects a non-string, non-null value with 400 and persists nothing', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { silence_action_message: 'preserved' })
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ silence_action_message: 123 })
    expect(res.status).toBe(400)
    expect(env.db.getOrCreateScannerConfig(instanceId).silence_action_message).toBe('preserved')
  })

  it('rejects a message over the length cap with 400', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const tooLong = 'x'.repeat(1001)
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ freeze_action_message: tooLong })
    expect(res.status).toBe(400)
    expect(env.db.getOrCreateScannerConfig(instanceId).freeze_action_message).toBeNull()
  })

  it('accepts a message at exactly the length cap', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const atCap = 'y'.repeat(1000)
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ freeze_action_message: atCap })
    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).freeze_action_message).toBe(atCap)
  })
})
