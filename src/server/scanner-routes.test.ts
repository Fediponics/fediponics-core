import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'node:crypto'
import { DEFAULT_MISC_SIGNALS, DEFAULT_USERNAME_SIGNALS } from '../shared/scanner-signal-configs.js'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// Each test gets a fresh in-memory DB and freshly-imported app. The import
// order matters: routes capture the DB module at import time, so we MUST
// reset modules and re-import everything from inside beforeEach.
async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  const { setEntitlementsHook } = await import('./entitlements-hooks.js')
  const sse = await import('./scanner-sse.js')
  return { app: buildTestApp(), db, seedSession, setEntitlementsHook, sse }
}

describe('POST /api/scanner/config — reject off', () => {
  it('saves "off" so a later activation does not turn reject back on', async () => {
    const env = await loadApp()
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ reject_enabled: false })
    expect(res.status).toBe(200)
    expect(env.db.enableRejectIfUnsaved(instanceId)).toBe(false)
    expect(env.db.getOrCreateScannerConfig(instanceId).reject_enabled).toBe(false)
  })
})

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
    const orphan = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)').run(orphan, instanceId, 'orphan-token', 'Bearer', 'admin:read')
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
    const stale = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)').run(stale, instanceId, 'stale-token', 'Bearer', 'admin:read')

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

describe('token_will_be_deleted_on_logout on GET/POST /api/scanner/config', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('is true in ephemeral mode', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })

    const res = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(res.body.token_will_be_deleted_on_logout).toBe(true)
  })

  it('is true in Store OAuth token mode when nothing uses this token', async () => {
    const { cookie } = await env.seedSession()

    const res = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(res.body.ephemeral_token_mode).toBe(false)
    expect(res.body.token_will_be_deleted_on_logout).toBe(true)
  })

  it('is false in Store OAuth token mode when this token is pinned for the bot scanner', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.setScannerPreferredToken(instanceId, tokenId)

    const res = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(res.body.token_will_be_deleted_on_logout).toBe(false)
  })

  it('is true in Store OAuth token mode when the scanner is enabled with no account chosen', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { enabled: true })

    const res = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(res.body.token_will_be_deleted_on_logout).toBe(true)
  })

  it('switching the scanner on with no account chosen makes it run as the caller, and keeps their token', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()

    const res = await request(env.app).post('/api/scanner/config').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true })
    expect(res.status).toBe(200)
    expect(env.db.getScannerPreferredTokenId(instanceId)).toBe(tokenId)
    expect(res.body.token_will_be_deleted_on_logout).toBe(false)
  })

  it('switching the scanner on keeps an account already chosen', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const otherTokenId = globalThis.crypto.randomUUID()
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'tok-2', 'Bearer', 'read', 'bot')").run(otherTokenId, instanceId)
    env.db.setScannerPreferredToken(instanceId, otherTokenId)

    await request(env.app).post('/api/scanner/config').set('Cookie', cookie).set('x-requested-with', 'test').send({ enabled: true })
    expect(env.db.getScannerPreferredTokenId(instanceId)).toBe(otherTokenId)
  })

  it('is reflected in the POST /config response too, after a save', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.setScannerPreferredToken(instanceId, tokenId)

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ max_account_age_days: 5 })

    expect(res.status).toBe(200)
    expect(res.body.token_will_be_deleted_on_logout).toBe(false)
  })

  it('never looks at accounts older than 7 days, whatever is sent or already stored', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const send = (days: number) => request(env.app).post('/api/scanner/config')
      .set('Cookie', cookie).set('x-requested-with', 'test').send({ max_account_age_days: days })

    await send(5)
    await send(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).max_account_age_days).toBe(5)

    // A value saved before the limit existed.
    env.db.default.prepare('UPDATE bot_scanner_config SET max_account_age_days = 365 WHERE instance_id = ?').run(instanceId)
    expect(env.db.getOrCreateScannerConfig(instanceId).max_account_age_days).toBe(7)
  })
})

describe('POST /api/scanner/clear-orphan-tokens', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('removes orphan tokens for the caller\'s instance, preserves the caller\'s token', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    const rawDb = (await import('./db/index.js')).default
    const orphan = globalThis.crypto.randomUUID()
    rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
      .run(orphan, instanceId, 'orphan-x', 'Bearer', 'admin:read')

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

  it('GET /config defaults sfs_region=global', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(res.body.sfs_region).toBe('global')
  })

  it('POST /config persists sfs_region', async () => {
    const { cookie } = await env.seedSession()
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ sfs_region: 'eu' })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.sfs_region).toBe('eu')
  })

  it('POST /config rejects invalid sfs_region with 400 and persists nothing', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ sfs_region: 'gibberish' })
    expect(res.status).toBe(400)
    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.sfs_region).toBe('global')
  })
})

describe('Unconfirmed email settings via POST /config', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('GET /config defaults to disabled with the single default band', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.misc_signals.unconfirmedEmail.enabled).toBe(false)
    expect(res.body.misc_signals.unconfirmedEmail.bands).toEqual([{ hours: 48, score: 15 }])
  })

  it('POST /config persists enabled and a multi-tier bands array', async () => {
    const { cookie } = await env.seedSession()
    const bands = [{ hours: 6, score: 5 }, { hours: 168, score: 30 }]
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { unconfirmedEmail: { enabled: true, bands } } })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.misc_signals.unconfirmedEmail.enabled).toBe(true)
    expect(get.body.misc_signals.unconfirmedEmail.bands).toEqual(bands)
  })

  it('ignores a bands array over the max tier count, persisting nothing (whole misc_signals blob rejected)', async () => {
    const { cookie } = await env.seedSession()
    const tooMany = Array.from({ length: 11 }, (_, i) => ({ hours: i + 1, score: 10 }))
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { unconfirmedEmail: { bands: tooMany } } })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.misc_signals.unconfirmedEmail.bands).toEqual([{ hours: 48, score: 15 }])
  })

  it('ignores a malformed band shape, persisting nothing (whole misc_signals blob rejected)', async () => {
    const { cookie } = await env.seedSession()
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { unconfirmedEmail: { bands: [{ hours: 'soon', score: 10 }] } } })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.misc_signals.unconfirmedEmail.bands).toEqual([{ hours: 48, score: 15 }])
  })

  // Behavior change from the flat unconfirmed_email_bands column, which
  // special-cased an empty array back to the default tier. The nested
  // misc_signals blob takes empty literally (the check never matches) —
  // an explicit [] is itself a meaningful "no tiers" choice.
  it('stores an empty bands array literally rather than reverting to the default', async () => {
    const { cookie } = await env.seedSession()
    await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { unconfirmedEmail: { enabled: true, bands: [{ hours: 6, score: 5 }] } } })

    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { unconfirmedEmail: { enabled: true, bands: [] } } })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.misc_signals.unconfirmedEmail.bands).toEqual([])
  })
})

// Regression: ipqs_email_signals/ipqs_ip_signals/misc_signals are each
// stored as one JSON column, but the validators accept a Partial<> body (a
// single sub-key). A naive "store the body verbatim" write would both (a)
// wipe out every sibling customization in that group the caller didn't
// mention, and (b) leave a sub-object like fraudScore/country/unconfirmedEmail
// missing its
// array field, which crashes scoring. POST /config now merges onto the
// previously-saved value instead.
describe('Partial nested-signal POST /config bodies merge instead of overwrite', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('a partial ipqs_email_signals body preserves sibling customizations', async () => {
    const { cookie } = await env.seedSession()
    await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ipqs_email_signals: { honeypot: { enabled: true, score: 77 }, disposable: { enabled: true, score: 40 } } })

    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ipqs_email_signals: { spamTrap: { enabled: true, score: 33 } } })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    // The new field applied...
    expect(get.body.ipqs_email_signals.spamTrap).toEqual({ enabled: true, score: 33 })
    // ...and the earlier customizations from the first save were not reset.
    expect(get.body.ipqs_email_signals.honeypot).toEqual({ enabled: true, score: 77 })
    expect(get.body.ipqs_email_signals.disposable).toEqual({ enabled: true, score: 40 })
  })

  it('a partial ipqs_ip_signals.country body without entries does not clear existing entries', async () => {
    const { cookie } = await env.seedSession()
    const entries = [{ code: 'RU', score: 15 }]
    await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ipqs_ip_signals: { country: { enabled: true, entries } } })

    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ipqs_ip_signals: { bot: { enabled: true, score: 40 } } })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.ipqs_ip_signals.bot).toEqual({ enabled: true, score: 40 })
    expect(get.body.ipqs_ip_signals.country).toEqual({ enabled: true, entries, defaultScore: null })
  })

  it('/preview with a partial nested body does not crash and preserves the base config', async () => {
    const { cookie } = await env.seedSession()
    await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ipqs_ip_signals: { country: { enabled: true, entries: [{ code: 'US', score: 10 }] } } })

    const preview = await request(env.app)
      .post('/api/scanner/preview')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ ipqs_ip_signals: { bot: { enabled: true, score: 25 } } })
    expect(preview.status).toBe(200)
  })
})

// A signal missing from a stored group reads as off, so saves must store
// whole groups and a partial body must never drop the checks it omits.
// A save stores only the checks it changed, so a check an admin never touched
// stays unstored and reads through to the baseline. That keeps "added after
// this instance existed" apart from "switched off by an admin".
describe('Signal saves store only the checks they change', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  function rawColumn(env: Awaited<ReturnType<typeof loadApp>>, instanceId: string, column: string): unknown {
    const row = env.db.default
      .prepare(`SELECT ${column} AS value FROM bot_scanner_config WHERE instance_id = ?`)
      .get(instanceId) as { value: string | null }
    return row.value === null ? null : JSON.parse(row.value)
  }
  const save = (cookie: string, body: object) =>
    request(env.app).post('/api/scanner/config').set('Cookie', cookie).set('x-requested-with', 'test').send(body)
  // An instance whose baseline predates `hex`, so it reads as off.
  const seedWithoutHex = async () => {
    const session = await env.seedSession()
    const { hex: _hex, ...older } = DEFAULT_USERNAME_SIGNALS
    env.db.default.prepare('UPDATE bot_scanner_config SET signal_baseline = ? WHERE instance_id = ?')
      .run(JSON.stringify({ username_signals: older }), session.instanceId)
    return session
  }

  it('saving one nested check stores only that check', async () => {
    const { cookie, instanceId } = await env.seedSession()
    await save(cookie, { ipqs_email_signals: { honeypot: { enabled: true, score: 77 } } })
    expect(rawColumn(env, instanceId, 'ipqs_email_signals')).toEqual({ honeypot: { enabled: true, score: 77 } })
  })

  it('a later save merges into what is stored', async () => {
    const { cookie, instanceId } = await env.seedSession()
    await save(cookie, { username_signals: { hex: { enabled: false, score: 30 } } })
    await save(cookie, { username_signals: { length: { enabled: false, score: 12 } } })
    expect(rawColumn(env, instanceId, 'username_signals')).toEqual({ hex: { enabled: false, score: 30 }, length: { enabled: false, score: 12 } })
    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(get.body.username_signals.trailingDigits).toEqual(DEFAULT_USERNAME_SIGNALS.trailingDigits)
  })

  it('an unrelated save, even one echoing the whole group, leaves a later signal unstored', async () => {
    const { cookie, instanceId } = await seedWithoutHex()
    const current = (await request(env.app).get('/api/scanner/config').set('Cookie', cookie)).body.username_signals
    expect(current.hex.enabled).toBe(false)
    await save(cookie, { username_signals: { ...current, length: { enabled: false, score: 12 } } })
    expect(rawColumn(env, instanceId, 'username_signals')).toEqual({ length: { enabled: false, score: 12 } })
  })

  it('an admin turning a later signal on and then off again is stored as their choice', async () => {
    const { cookie, instanceId } = await seedWithoutHex()
    await save(cookie, { username_signals: { hex: { enabled: true, score: 30 } } })
    await save(cookie, { username_signals: { hex: { enabled: false, score: 30 } } })
    expect(rawColumn(env, instanceId, 'username_signals')).toEqual({ hex: { enabled: false, score: 30 } })
  })

  it('a save over a corrupt group stores just the change; the rest reads from the baseline', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.default.prepare('UPDATE bot_scanner_config SET username_signals = ? WHERE instance_id = ?').run('{not json', instanceId)
    await save(cookie, { username_signals: { length: { enabled: false, score: 12 } } })
    expect(rawColumn(env, instanceId, 'username_signals')).toEqual({ length: { enabled: false, score: 12 } })
    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(get.body.username_signals).toEqual({ ...DEFAULT_USERNAME_SIGNALS, length: { enabled: false, score: 12 } })
  })
})

// Regression: isPartialSignalCheck only type-checked `score` as a number,
// dropping the 1-100 bound applyIntInRange used to enforce for these same
// fields before consolidation into a JSON blob.
describe('Nested-signal scores are range-checked like the old flat _score columns', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('rejects an out-of-range score, persisting nothing for that field', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { suspiciousTlds: { enabled: true, score: -500 } } })
    expect(post.status).toBe(200)

    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(get.body.misc_signals.suspiciousTlds.score).toBe(30) // code default, unchanged

    const row = env.db.default
      .prepare('SELECT misc_signals AS value FROM bot_scanner_config WHERE instance_id = ?')
      .get(instanceId) as { value: string | null }
    expect(row.value).toBeNull()
  })

  // Regression: this used to invalidate the whole misc_signals object (sanitizeX
  // used to be a whole-blob validator, not a field-level filter), so a valid
  // edit sent in the same request as an invalid one was silently dropped too.
  it('an invalid field does not block a valid field in the same request', async () => {
    const { cookie } = await env.seedSession()
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: {
        suspiciousTlds: { enabled: true, score: -500 }, // invalid: out of range
        nightSignup: { enabled: false, score: 60 },     // valid
      } })
    expect(post.status).toBe(200)

    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(get.body.misc_signals.nightSignup).toEqual({ enabled: false, score: 60 })
    expect(get.body.misc_signals.suspiciousTlds.score).toBe(30) // default, the bad field was dropped alone
  })

  // Regression: enabled and score on the same check used to be validated as one
  // atomic unit, so an out-of-range score in a POST body silently discarded a
  // valid, non-default `enabled` toggle sent in the same field.
  it('an out-of-range score does not discard a valid enabled toggle on the same check', async () => {
    const { cookie } = await env.seedSession()
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { nightSignup: { enabled: false, score: 999 } } })
    expect(post.status).toBe(200)

    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(get.body.misc_signals.nightSignup).toEqual({ enabled: false, score: 35 })
  })

  it('accepts a score at the boundary (1 and 100)', async () => {
    const { cookie } = await env.seedSession()
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { suspiciousTlds: { enabled: true, score: 100 } } })
    expect(post.status).toBe(200)

    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(get.body.misc_signals.suspiciousTlds.score).toBe(100)
  })
})

describe('Custom list fields via POST /config — empty array normalizes to null', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('POST /config with known_vps_host_keywords_custom: [] stores null, not an empty array', async () => {
    const { cookie } = await env.seedSession()
    // First set a real override so we can prove the empty-array POST clears it (rather
    // than just observing the already-null default).
    await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ known_vps_host_keywords_custom: ['acme cloud'] })
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ known_vps_host_keywords_custom: [] })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    // null (not []) means "fall back to the built-in default list" — an empty array would
    // make the knownVpsHost signal match nothing and silently go permanently inert.
    expect(get.body.known_vps_host_keywords_custom).toBeNull()
  })

  it('POST /config with known_vps_host_keywords_custom: [\'a\'] persists the override', async () => {
    const { cookie } = await env.seedSession()
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ known_vps_host_keywords_custom: ['acme cloud'] })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.known_vps_host_keywords_custom).toEqual(['acme cloud'])
  })

  it('POST /config persists asn_blocklist_custom and clears it with an empty array', async () => {
    const { cookie } = await env.seedSession()
    const save = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ asn_blocklist_custom: ['14061', '63949'] })
    expect(save.status).toBe(200)
    const afterSave = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(afterSave.body.asn_blocklist_custom).toEqual(['14061', '63949'])

    const clear = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ asn_blocklist_custom: [] })
    expect(clear.status).toBe(200)
    const afterClear = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(afterClear.body.asn_blocklist_custom).toBeNull()
  })
})

describe('Plan entitlement gates on POST/GET /api/scanner/config', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  const ungated = () => env.setEntitlementsHook(() => ({
    scanIntervalFloorMinutes: 60, actionLogRetentionDays: null, webhookScanningEnabled: false, customListsEnabled: false, onboardingEnabled: false,
      externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
  }))

  it('drops a custom list field when the caller\'s plan does not include custom lists', async () => {
    ungated()
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ known_vps_host_keywords_custom: ['acme cloud'] })
    expect(res.status).toBe(200)
    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(get.body.known_vps_host_keywords_custom).toBeNull()
  })

  it('drops misc_signals.mxCustomProviders when the caller\'s plan does not include custom lists, leaving other misc_signals fields alone', async () => {
    ungated()
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        misc_signals: {
          nightSignup: { enabled: false, score: 10 },
          mxCustomProviders: { enabled: true, entries: [{ host: 'evil.example', score: 50 }] },
        },
      })
    expect(res.status).toBe(200)
    const config = env.db.getOrCreateScannerConfig(instanceId)
    expect(config.misc_signals.mxCustomProviders).toEqual({ enabled: false, entries: [] })
    expect(config.misc_signals.nightSignup).toEqual({ enabled: false, score: 10 })
  })

  it('keeps stored mxCustomProviders entries through an ungated save, so an upgrade brings them back', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const saved = { enabled: true, entries: [{ host: 'mailgun.org', score: 20 }] }
    env.db.updateScannerConfig(instanceId, { misc_signals: { ...env.db.getOrCreateScannerConfig(instanceId).misc_signals, mxCustomProviders: saved } })
    ungated()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { nightSignup: { enabled: false, score: 10 } } })
    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).misc_signals.mxCustomProviders).toEqual(saved)
  })

  it('saves misc_signals.mxCustomProviders normally when the caller\'s plan includes custom lists', async () => {
    env.setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    }))
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ misc_signals: { mxCustomProviders: { enabled: true, entries: [{ host: 'trusted.example', score: 20 }] } } })
    expect(res.status).toBe(200)
    const config = env.db.getOrCreateScannerConfig(instanceId)
    expect(config.misc_signals.mxCustomProviders).toEqual({ enabled: true, entries: [{ host: 'trusted.example', score: 20 }] })
  })

  it('rejects an interval_minutes below the plan floor on save', async () => {
    ungated() // floor = 60
    const { cookie, instanceId } = await env.seedSession()
    const before = env.db.getOrCreateScannerConfig(instanceId).interval_minutes
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ interval_minutes: 5 })
    expect(res.status).toBe(200)
    // Below the floor: silently dropped, same convention as any other
    // out-of-range value — the stored value is unchanged.
    expect(env.db.getOrCreateScannerConfig(instanceId).interval_minutes).toBe(before)
  })

  it('GET /config reports the effective (floor-clamped) interval_minutes, not a stale stored value below the current floor', async () => {
    const { cookie, instanceId } = await env.seedSession()
    // Saved while entitled to a lower floor (simulates a value saved under a higher tier).
    env.db.updateScannerConfig(instanceId, { interval_minutes: 5 })

    ungated() // downgrade: floor is now 60
    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(get.body.interval_minutes).toBe(60)
    // The raw stored value is untouched by a GET — only the API's reported
    // value is corrected, until a save resubmits (and self-heals) it.
    expect(env.db.getOrCreateScannerConfig(instanceId).interval_minutes).toBe(5)
  })

  it('GET /config hides stale custom-list values after a downgrade, not just the score', async () => {
    const { cookie, instanceId } = await env.seedSession()
    // Saved while entitled to custom lists (simulates a value saved under a higher tier).
    env.db.updateScannerConfig(instanceId, {
      suspicious_tlds_custom: ['zzz'],
      commercial_keyword_lists: [{ code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy'] }],
      misc_signals: { ...DEFAULT_MISC_SIGNALS, nightSignup: { enabled: true, score: 35 }, mxCustomProviders: { enabled: true, entries: [{ host: 'evil.example', score: 50 }] } },
    })

    ungated() // downgrade: customListsEnabled is now false
    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    expect(get.body.suspicious_tlds_custom).toBeNull()
    // Not all-or-nothing: the built-in "en" list keeps its enable/score,
    // only its custom word override is forced back to null.
    expect(get.body.commercial_keyword_lists).toEqual([
      { code: 'en', label: 'English', enabled: true, score: 12, custom: null },
    ])
    expect(get.body.misc_signals.mxCustomProviders).toEqual({ enabled: false, entries: [] })
    // Unrelated misc_signals fields must survive the strip.
    expect(get.body.misc_signals.nightSignup).toEqual({ enabled: true, score: 35 })
    // The raw stored value is untouched by a GET — only the API's reported
    // value is corrected, mirroring the interval_minutes floor-clamp above.
    expect(env.db.getOrCreateScannerConfig(instanceId).suspicious_tlds_custom).toEqual(['zzz'])
  })

  it('POST /config\'s own response body also hides stale custom-list values after a downgrade, even for an unrelated save', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, { suspicious_tlds_custom: ['zzz'] })

    ungated() // downgrade: customListsEnabled is now false
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ enabled: true }) // unrelated field — doesn't touch custom lists at all
    expect(res.status).toBe(200)
    expect(res.body.config.suspicious_tlds_custom).toBeNull()
  })

  it('allows toggling a built-in commercial keyword list on/off and adjusting its score even without custom-list entitlement', async () => {
    ungated()
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ commercial_keyword_lists: [{ code: 'en', label: 'English', enabled: false, score: 30, custom: null }] })
    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).commercial_keyword_lists).toEqual([
      { code: 'en', label: 'English', enabled: false, score: 30, custom: null },
    ])
  })

  it('strips a custom word override on a built-in commercial keyword list, and drops a non-built-in one, without custom-list entitlement', async () => {
    ungated()
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        commercial_keyword_lists: [
          { code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] },
          { code: 'my-lang', label: 'Made Up', enabled: true, score: 12, custom: ['foo'] },
        ],
      })
    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).commercial_keyword_lists).toEqual([
      { code: 'en', label: 'English', enabled: true, score: 12, custom: null },
    ])
  })

  it('does not destroy an existing custom word override or a caller-added language when an ungated save only submits the restricted (GET) view', async () => {
    // Regression: buildPayload always resubmits the full array, even on an
    // unrelated save, but an ungated client only ever has the restricted
    // GET view in memory — trusting that submission as truth would delete
    // real custom content.
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, {
      commercial_keyword_lists: [
        { code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] },
        { code: 'es', label: 'Spanish', enabled: true, score: 12, custom: ['comprar'] },
      ],
    })

    ungated() // downgrade: customListsEnabled is now false
    const get = await request(env.app).get('/api/scanner/config').set('Cookie', cookie)
    // What the client's form state loads, and resubmits unchanged.
    expect(get.body.commercial_keyword_lists).toEqual([
      { code: 'en', label: 'English', enabled: true, score: 12, custom: null },
    ])

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        enabled: true, // unrelated field — the whole point is this save has nothing to do with keyword lists
        commercial_keyword_lists: get.body.commercial_keyword_lists,
      })
    expect(res.status).toBe(200)

    const stored = env.db.getOrCreateScannerConfig(instanceId).commercial_keyword_lists
    expect(stored).toEqual([
      { code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] },
      { code: 'es', label: 'Spanish', enabled: true, score: 12, custom: ['comprar'] },
    ])
  })

  it('does let an ungated save change a built-in list\'s enabled/score, without touching its stored custom override', async () => {
    const { cookie, instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, {
      commercial_keyword_lists: [
        { code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] },
      ],
    })

    ungated()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      // A locked list's custom:null submission must not clear the real stored override.
      .send({ commercial_keyword_lists: [{ code: 'en', label: 'English', enabled: false, score: 40, custom: null }] })
    expect(res.status).toBe(200)

    expect(env.db.getOrCreateScannerConfig(instanceId).commercial_keyword_lists).toEqual([
      { code: 'en', label: 'English', enabled: false, score: 40, custom: ['buy now'] },
    ])
  })

  it('saves a caller-added commercial keyword list (and a custom word override) normally when entitled', async () => {
    env.setEntitlementsHook(() => ({
      scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
        externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
    }))
    const { cookie, instanceId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({
        commercial_keyword_lists: [
          { code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] },
          { code: 'my-lang', label: 'Made Up', enabled: true, score: 12, custom: ['foo'] },
        ],
      })
    expect(res.status).toBe(200)
    expect(env.db.getOrCreateScannerConfig(instanceId).commercial_keyword_lists).toEqual([
      { code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy now'] },
      { code: 'my-lang', label: 'Made Up', enabled: true, score: 12, custom: ['foo'] },
    ])
  })
})

describe('Custom keyword groups via POST /config', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('persists a custom keyword group with a valid score', async () => {
    const { cookie } = await env.seedSession()
    const group = { id: 'promo', label: 'Promo', enabled: true, score: 15, words: ['deals'], targets: { displayName: true, bio: true, posts: true } }
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ custom_keyword_groups: [group] })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.custom_keyword_groups).toEqual([group])
  })

  it('persists a custom keyword group with wordBoundary: false', async () => {
    const { cookie } = await env.seedSession()
    const group = { id: 'promo', label: 'Promo', enabled: true, score: 15, words: ['deals'], targets: { displayName: true, bio: true, posts: true }, wordBoundary: false }
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ custom_keyword_groups: [group] })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.custom_keyword_groups).toEqual([group])
  })

  it('rejects a custom keyword group with a non-boolean wordBoundary and persists nothing', async () => {
    const { cookie } = await env.seedSession()
    const group = { id: 'promo', label: 'Promo', enabled: true, score: 15, words: ['deals'], targets: { displayName: true, bio: true, posts: true }, wordBoundary: 'nope' }
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ custom_keyword_groups: [group] })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.custom_keyword_groups).toBeNull()
  })

  it('rejects a custom keyword group with an out-of-range score and persists nothing', async () => {
    const { cookie } = await env.seedSession()
    const group = { id: 'promo', label: 'Promo', enabled: true, score: 0, words: ['deals'], targets: { displayName: true, bio: true, posts: true } }
    const post = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ custom_keyword_groups: [group] })
    expect(post.status).toBe(200)

    const get = await request(env.app)
      .get('/api/scanner/config')
      .set('Cookie', cookie)
    expect(get.body.custom_keyword_groups).toBeNull()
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

// Webhook URL/secret routes moved to webhook-routes.ts (webhook-routes.test.ts):
// the secret is now a shared, instance-wide credential (instance_settings),
// not scanner-owned.

describe('Token management routes', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('GET /token returns no current account until one is chosen, and the available list', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .get('/api/scanner/token')
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.current_token_id).toBeNull()
    expect(res.body.preferred_token_id).toBeNull()
    expect(Array.isArray(res.body.available)).toBe(true)
    expect(res.body.available.length).toBe(1)
  })

  it('POST /token sets the preferred token and reflects it in the response', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/token')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ token_id: tokenId })
    expect(res.status).toBe(200)
    expect(res.body.preferred_token_id).toBe(tokenId)
    expect(env.db.getScannerPreferredTokenId(instanceId)).toBe(tokenId)
  })

  it('POST /token with token_id=null leaves no account and switches the scanner off', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.setScannerPreferredToken(instanceId, tokenId)
    env.db.updateScannerConfig(instanceId, { enabled: true })

    const res = await request(env.app)
      .post('/api/scanner/token')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ token_id: null })
    expect(res.status).toBe(200)
    expect(res.body.current_token_id).toBeNull()
    expect(env.db.getScannerPreferredTokenId(instanceId)).toBeNull()
    expect(env.db.getOrCreateScannerConfig(instanceId).enabled).toBe(false)
    // The caller is still signed in with it, so it stays stored.
    expect(env.db.isUsableToken(instanceId, tokenId)).toBe(true)
  })

  it('POST /token signs out the token it stops using when nobody needs it', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    const oldTokenId = env.db.newId()
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'old', 'Bearer', 'read', 'old-bot')").run(oldTokenId, instanceId)
    env.db.setScannerPreferredToken(instanceId, oldTokenId)

    const res = await request(env.app)
      .post('/api/scanner/token')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ token_id: tokenId })
    expect(res.status).toBe(200)
    expect(env.db.isUsableToken(instanceId, oldTokenId)).toBe(false)
  })

  it('GET /token warns that switching away signs out an account nobody is signed in with', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const botId = env.db.newId()
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'bot', 'Bearer', 'read', 'bot')").run(botId, instanceId)
    env.db.setScannerPreferredToken(instanceId, botId)
    expect((await request(env.app).get('/api/scanner/token').set('Cookie', cookie)).body.releases_on_switch).toBe(true)
  })

  it('GET /token does not warn when the chosen account is signed in', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.setScannerPreferredToken(instanceId, tokenId)
    expect((await request(env.app).get('/api/scanner/token').set('Cookie', cookie)).body.releases_on_switch).toBe(false)
  })

  it('POST /token refuses a token that was signed out', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const goneId = env.db.newId()
    env.db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, '', 'Bearer', 'read', 'gone')").run(goneId, instanceId)
    const res = await request(env.app).post('/api/scanner/token').set('Cookie', cookie).set('x-requested-with', 'test').send({ token_id: goneId })
    expect(res.status).toBe(400)
  })

  it('POST /token refuses a token belonging to another instance', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    const res = await request(env.app)
      .post('/api/scanner/token')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ token_id: other.tokenId })
    expect(res.status).toBe(400)
    expect(env.db.getScannerPreferredTokenId(instanceId)).toBeNull()
  })

  it('POST /token returns 400 when token_id is neither a string nor null', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/token')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ token_id: 123 })
    expect(res.status).toBe(400)
  })

  // Regression: pinning changes what isTokenInUseByAnyFeature considers "in
  // use," which the dashboard header's Sign-out indicator depends on — an
  // open tab was going stale until an unrelated /config save.
  it('POST /token broadcasts an updated scanner_state with the new token_will_be_deleted_on_logout', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession({ scope: 'read admin:read' })
    const fakeRes = { write: vi.fn() } as unknown as Parameters<typeof env.sse.registerSseClient>[1]
    env.sse.registerSseClient(instanceId, fakeRes, tokenId)

    const res = await request(env.app)
      .post('/api/scanner/token')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ token_id: tokenId })
    expect(res.status).toBe(200)

    expect(fakeRes.write).toHaveBeenCalled()
    const lastCall = (fakeRes.write as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as string
    const payload = JSON.parse(lastCall.replace(/^data: /, ''))
    expect(payload.token_will_be_deleted_on_logout).toBe(false)
    expect(payload.token_kept_for).toEqual(['Bot scanner'])
  })

  // Regression: two admins on the same instance must each see THEIR OWN
  // token's fate from a single broadcast, not whichever token triggered
  // the save (see scanner-sse.ts's per-client enrichForClient).
  it('a save by one admin broadcasts a different token_will_be_deleted_on_logout to another connected admin', async () => {
    const a = await env.seedSession({ scope: 'read admin:read' })
    const rawDb = (await import('./db/index.js')).default
    const bTokenId = env.db.newId()
    rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
      .run(bTokenId, a.instanceId, 'admin-b-token', 'Bearer', 'admin:read')

    const fakeResA = { write: vi.fn() } as unknown as Parameters<typeof env.sse.registerSseClient>[1]
    const fakeResB = { write: vi.fn() } as unknown as Parameters<typeof env.sse.registerSseClient>[1]
    env.sse.registerSseClient(a.instanceId, fakeResA, a.tokenId)
    env.sse.registerSseClient(a.instanceId, fakeResB, bTokenId)

    // A pins their OWN token for the scanner — only A's token is now "in use".
    const res = await request(env.app)
      .post('/api/scanner/token')
      .set('Cookie', a.cookie).set('x-requested-with', 'test')
      .send({ token_id: a.tokenId })
    expect(res.status).toBe(200)

    const lastPayload = (fakeResRef: typeof fakeResA) => {
      const lastCall = (fakeResRef.write as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as string
      return JSON.parse(lastCall.replace(/^data: /, ''))
    }
    expect(lastPayload(fakeResA).token_will_be_deleted_on_logout).toBe(false)
    expect(lastPayload(fakeResB).token_will_be_deleted_on_logout).toBe(true)
  })
})

describe('POST /api/scanner/clear-alerts', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns ok: true', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/clear-alerts')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
  })

  it('returns 401 without a session', async () => {
    const res = await request(env.app)
      .post('/api/scanner/clear-alerts')
      .set('x-requested-with', 'test')
    expect(res.status).toBe(401)
  })
})

describe('GET /api/scanner/stats and /scan-results routes', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('GET /stats returns zeroed totals for a fresh instance', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/stats').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.total.checked).toBe(0)
  })

  it('GET /stats returns 401 without a session', async () => {
    const res = await request(env.app).get('/api/scanner/stats')
    expect(res.status).toBe(401)
  })

  it('GET /stats/history defaults to grouping by month', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/stats/history').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body)).toBe(true)
  })

  it('GET /stats/monthly returns an array', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/stats/monthly').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body)).toBe(true)
  })

  it('GET /stats/daily defaults year/month to now and returns an array', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/stats/daily').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body)).toBe(true)
  })

  it('GET /stats/daily rejects an invalid month with 400', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/stats/daily?year=2025&month=13').set('Cookie', cookie)
    expect(res.status).toBe(400)
  })

  it('GET /stats/action-counts returns a counts object', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/stats/action-counts').set('Cookie', cookie)
    expect(res.status).toBe(200)
  })

  it('GET /scan-results returns an empty array for a fresh instance', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/scan-results').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body).toEqual([])
  })

  it('GET /scan-results/:accountId returns null when no result is stored', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/scan-results/12345').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()
  })

  it("keeps one instance's scan result from another with the same Mastodon account id", async () => {
    const row = {
      scanRunId: 1, username: 'spammer', score: 90, rawScore: 90, reasons: ['secret reason'], predictedAction: 'silenced' as const,
      didAction: true, accountStatus: { suspended: false, silenced: true, disabled: false, approved: true, confirmed: true },
      inviteRequest: null, dns: null,
    }
    const owner = await env.seedSession({ instanceUrl: 'https://owner.social' })
    await env.db.upsertAccountScanResult({ instanceId: owner.instanceId, accountId: '12345', ...row })
    // Account ids are per server, so the same id on another instance is a different account.
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })

    const read = await request(env.app).get('/api/scanner/scan-results/12345').set('Cookie', other.cookie)
    expect(read.status).toBe(200)
    expect(read.body).toBeNull()
    const list = await request(env.app).get('/api/scanner/scan-results').set('Cookie', other.cookie)
    expect(list.body).toEqual([])

    const del = await request(env.app).delete('/api/scanner/scan-results/12345').set('Cookie', other.cookie).set('x-requested-with', 'test')
    expect(del.body).toEqual({ ok: true, removed: 0 })
    expect(await env.db.getAccountScanResult(owner.instanceId, '12345')).toMatchObject({ score: 90 })
  })

  it('GET /scan-results/pending-count returns a count, not the /:accountId lookup', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/scan-results/pending-count').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ count: 0 })
  })

  it('GET /scan-results/pending-count counts only this instance\'s pending rows', async () => {
    const pending = { suspended: false, silenced: false, disabled: false, approved: false, confirmed: true }
    const row = {
      scanRunId: 1, username: 'newbie', score: 20, rawScore: 20, reasons: [], predictedAction: 'none' as const,
      didAction: false, accountStatus: pending, inviteRequest: null, dns: null,
    }
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    await env.db.upsertAccountScanResult({ instanceId: other.instanceId, accountId: '1', ...row })

    const mine = await env.seedSession({ instanceUrl: 'https://mine.social' })
    await env.db.upsertAccountScanResult({ instanceId: mine.instanceId, accountId: '2', ...row })
    await env.db.upsertAccountScanResult({ instanceId: mine.instanceId, accountId: '3', ...row, accountStatus: { ...pending, approved: true } })

    const res = await request(env.app).get('/api/scanner/scan-results/pending-count').set('Cookie', mine.cookie)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ count: 1 })
  })

  it('GET /scan-results/pending-count returns 401 without a session', async () => {
    const res = await request(env.app).get('/api/scanner/scan-results/pending-count')
    expect(res.status).toBe(401)
  })

  it('DELETE /scan-results/:accountId returns removed: 0 when nothing matched', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .delete('/api/scanner/scan-results/12345')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, removed: 0 })
  })

  it('GET /stats/monthly rejects a non-numeric year with 400', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/stats/monthly?year=abc').set('Cookie', cookie)
    expect(res.status).toBe(400)
  })

  it('GET /stats/daily rejects a non-numeric year with 400', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/stats/daily?year=notayear').set('Cookie', cookie)
    expect(res.status).toBe(400)
  })

  it('GET /stats/action-counts ignores an out-of-range year rather than 500ing', async () => {
    // year outside 2000..3000 is treated as "unscoped" (undefined), not an error.
    const { cookie } = await env.seedSession()
    const res = await request(env.app).get('/api/scanner/stats/action-counts?year=1999').set('Cookie', cookie)
    expect(res.status).toBe(200)
  })

  it('GET /scan-results/:accountId does not leak another instance\'s stored result', async () => {
    // Seed a result owned by instance B, then look it up while authed as instance A.
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    await env.db.upsertAccountScanResult({
      instanceId: other.instanceId, accountId: '999', scanRunId: 1, username: 'spammer',
      score: 90, rawScore: 90, reasons: ['bad'], predictedAction: 'suspended', didAction: false,
      accountStatus: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
      inviteRequest: null, dns: null,
    })

    const { cookie } = await env.seedSession({ instanceUrl: 'https://mine.social' })
    const res = await request(env.app).get('/api/scanner/scan-results/999').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()
  })

  it('DELETE /scan-results/:accountId cannot delete another instance\'s stored result', async () => {
    const other = await env.seedSession({ instanceUrl: 'https://other.social' })
    await env.db.upsertAccountScanResult({
      instanceId: other.instanceId, accountId: '999', scanRunId: 1, username: 'spammer',
      score: 90, rawScore: 90, reasons: ['bad'], predictedAction: 'suspended', didAction: false,
      accountStatus: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
      inviteRequest: null, dns: null,
    })

    const { cookie } = await env.seedSession({ instanceUrl: 'https://mine.social' })
    const res = await request(env.app)
      .delete('/api/scanner/scan-results/999')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, removed: 0 })
    // The other instance's row must still be there.
    expect(await env.db.getAccountScanResult(other.instanceId, '999')).not.toBeNull()
  })
})

describe('POST /api/scanner/preview', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns 400 for an out-of-order threshold triple in the override', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/preview')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ silence_threshold: 95, silence_enabled: true, freeze_threshold: 50, freeze_enabled: true })
    expect(res.status).toBe(400)
  })

  it('runs a dry-run scan scored against the request body config override', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/preview')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({ max_account_age_days: 30 })
    expect(res.status).toBe(200)
    expect(res.body).toHaveProperty('preview')
    expect(res.body.dry_run).toBe(true)
  })

  it('returns 401 without a session', async () => {
    const res = await request(env.app)
      .post('/api/scanner/preview')
      .set('x-requested-with', 'test')
      .send({})
    expect(res.status).toBe(401)
  })

  it('returns 400 for an unknown scope', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/preview?scope=everyone')
      .set('Cookie', cookie).set('x-requested-with', 'test')
      .send({})
    expect(res.status).toBe(400)
  })
})

describe('POST /api/scanner/run scope', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('rejects a narrowed scope on a real run', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/run?scope=pending')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(400)
  })

  it('rejects a match filter on a real run', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/run?match=spam')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(400)
  })

  // Ignoring scope=pending would run a full real scan, so it fails loudly.
  it('rejects an unknown scope on a real run rather than ignoring it', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/run?scope=all')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Invalid scope')
  })

  it('rejects a handle on another server', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/run?dry_run=true&match=%40spammer%40other.example')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/Only accounts on this instance/)
  })

  it('rejects an unparseable date on a dry run', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/run?dry_run=true&from=yesterday')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Invalid from date')
  })

  it('accepts a narrowed scope on a dry run', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .post('/api/scanner/run?dry_run=true&scope=pending')
      .set('Cookie', cookie).set('x-requested-with', 'test')
    expect(res.status).toBe(200)
    expect(res.body.dry_run).toBe(true)
  })
})

describe('GET /api/scanner/actions', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('returns { entries, total } with an empty entries array when no actions have been taken', async () => {
    const { cookie } = await env.seedSession()
    const res = await request(env.app)
      .get('/api/scanner/actions')
      .set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body.entries)).toBe(true)
    expect(res.body.total).toBe(0)
  })

  it('returns 401 without a session', async () => {
    const res = await request(env.app).get('/api/scanner/actions')
    expect(res.status).toBe(401)
  })
})

describe('match tiers via POST /config', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  async function post(cookie: string, body: object) {
    const res = await request(env.app).post('/api/scanner/config').set('Cookie', cookie).set('x-requested-with', 'test').send(body)
    expect(res.status).toBe(200)
  }
  const tiers = [{ count: 3, score: 40 }]

  it('saves tiers, keeps them through a save of another check, and resets them with null', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const shared = { enabled: true, score: 40, matchTiers: tiers }
    await post(cookie, { account_signals: { sharedDisplayName: shared } })
    expect(env.db.getOrCreateScannerConfig(instanceId).account_signals.sharedDisplayName.matchTiers).toEqual(tiers)

    await post(cookie, { account_signals: { noDisplayName: { enabled: true, score: 9 } } })
    expect(env.db.getOrCreateScannerConfig(instanceId).account_signals.sharedDisplayName.matchTiers).toEqual(tiers)

    await post(cookie, { account_signals: { sharedDisplayName: { ...shared, matchTiers: null } } })
    expect(env.db.getOrCreateScannerConfig(instanceId).account_signals.sharedDisplayName).not.toHaveProperty('matchTiers')
  })

  it('resets username tiers with null after a reload', async () => {
    const { cookie, instanceId } = await env.seedSession()
    const similarUsername = { ...DEFAULT_USERNAME_SIGNALS.similarUsername, matchTiers: tiers }
    await post(cookie, { username_signals: { similarUsername } })
    expect(env.db.getOrCreateScannerConfig(instanceId).username_signals.similarUsername.matchTiers).toEqual(tiers)

    await post(cookie, { username_signals: { similarUsername: { ...similarUsername, matchTiers: null } } })
    expect(env.db.getOrCreateScannerConfig(instanceId).username_signals.similarUsername).not.toHaveProperty('matchTiers')
  })

  it('drops invalid tiers instead of storing them', async () => {
    const { cookie, instanceId } = await env.seedSession()
    await post(cookie, { activity_signals: { inviteRequestDuplicate: { enabled: true, score: 50, matchTiers: [{ count: 0, score: 500 }] } } })
    expect(env.db.getOrCreateScannerConfig(instanceId).activity_signals.inviteRequestDuplicate).not.toHaveProperty('matchTiers')
  })
})
