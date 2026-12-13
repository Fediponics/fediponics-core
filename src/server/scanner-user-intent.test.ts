import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'
import { FULL_SCOPES } from './oauth-scopes.js'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// /auth/callback uses instanceFetch (undici) for the OAuth token exchange,
// verify_credentials, and active_users fetches — none of those go through
// globalThis.fetch, so mock the ssrf module directly.
const instanceFetchSpy = vi.fn(async () => new Response('{}', { status: 200 }))
vi.mock('./ssrf.js', async () => {
  const actual = await vi.importActual<typeof import('./ssrf.js')>('./ssrf.js')
  return { ...actual, instanceFetch: instanceFetchSpy }
})

async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), db, seedSession }
}

describe('schema migration backfills write-intent flags', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('backfills scanner_needs_admin_write=1 for the default scanner config (silence + freeze on)', async () => {
    const { instanceId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('INSERT OR IGNORE INTO bot_scanner_config (instance_id) VALUES (?)').run(instanceId)
    rawDb.prepare('UPDATE bot_scanner_config SET scanner_needs_admin_write = 0 WHERE instance_id = ?').run(instanceId)

    rawDb.exec(`
      UPDATE bot_scanner_config
      SET scanner_needs_admin_write = 1
      WHERE silence_enabled IS NULL OR silence_enabled = 1
         OR freeze_enabled IS NULL OR freeze_enabled = 1
         OR suspend_enabled = 1
    `)

    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_admin_write).toBe(true)
    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_write_statuses).toBe(false)
  })

  it('backfills both flags to 0 when all write-needing features are explicitly off', async () => {
    const { instanceId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('INSERT OR IGNORE INTO bot_scanner_config (instance_id) VALUES (?)').run(instanceId)
    rawDb.prepare(`UPDATE bot_scanner_config SET
      silence_enabled = 0, freeze_enabled = 0, suspend_enabled = 0,
      scanner_needs_admin_write = 0, scanner_needs_write_statuses = 0
      WHERE instance_id = ?`).run(instanceId)

    rawDb.exec(`
      UPDATE bot_scanner_config
      SET scanner_needs_admin_write = 1
      WHERE silence_enabled IS NULL OR silence_enabled = 1
         OR freeze_enabled IS NULL OR freeze_enabled = 1
         OR suspend_enabled = 1
    `)

    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_admin_write).toBe(false)
    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_write_statuses).toBe(false)
  })

  // scanner_needs_write_statuses is recomputed on demand from
  // onboarding_posts/onboarding_config whenever a post's enabled state or
  // the master toggle changes. Both are required for it to be true.
  it('recomputes scanner_needs_write_statuses=1 when onboarding is on with an enabled post', async () => {
    const { instanceId } = await env.seedSession()
    env.db.createOnboardingPost(instanceId, { template: 'Welcome!', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    await env.db.setOnboardingEnabled(instanceId, true)
    env.db.recomputeScannerWriteIntent(instanceId)

    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_write_statuses).toBe(true)
  })

  it('stays false when the master toggle is off even with an enabled post', async () => {
    const { instanceId } = await env.seedSession()
    env.db.createOnboardingPost(instanceId, { template: 'Welcome!', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    env.db.recomputeScannerWriteIntent(instanceId)

    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_write_statuses).toBe(false)
  })

  // The client never creates this combination (a draft is always enabled:
  // false), but PATCH /api/onboarding/posts/:id accepts is_draft and
  // enabled independently, so nothing stops a direct API call from
  // producing it. A draft is never a send candidate
  // (getEnabledOnboardingPosts filters is_draft=0), so it must not require
  // write:statuses either.
  it('stays false for a draft post even if its enabled column is (inconsistently) true', async () => {
    const { instanceId } = await env.seedSession()
    env.db.createOnboardingPost(instanceId, { template: 'Welcome!', visibility: 'unlisted', delayMinutes: 0, enabled: true, isDraft: true })
    await env.db.setOnboardingEnabled(instanceId, true)
    env.db.recomputeScannerWriteIntent(instanceId)

    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_write_statuses).toBe(false)
  })
})

describe('patchAffectsWriteIntent', () => {
  beforeEach(() => vi.resetModules())

  it('returns true for each of the three trigger columns', async () => {
    const { patchAffectsWriteIntent } = await import('./db/scanner-config.js')
    expect(patchAffectsWriteIntent({ silence_enabled: true })).toBe(true)
    expect(patchAffectsWriteIntent({ freeze_enabled: false })).toBe(true)
    expect(patchAffectsWriteIntent({ suspend_enabled: true })).toBe(true)
  })

  it('returns false for unrelated columns', async () => {
    const { patchAffectsWriteIntent } = await import('./db/scanner-config.js')
    expect(patchAffectsWriteIntent({ interval_minutes: 30 })).toBe(false)
    expect(patchAffectsWriteIntent({ enabled: true })).toBe(false)
    expect(patchAffectsWriteIntent({ silence_threshold: 80 })).toBe(false)
  })

  it('returns true when the patch mixes a trigger and unrelated columns', async () => {
    const { patchAffectsWriteIntent } = await import('./db/scanner-config.js')
    expect(patchAffectsWriteIntent({ interval_minutes: 30, silence_enabled: true })).toBe(true)
  })

  it('returns false for an empty patch', async () => {
    const { patchAffectsWriteIntent } = await import('./db/scanner-config.js')
    expect(patchAffectsWriteIntent({})).toBe(false)
  })
})

describe('updateScannerConfig auto-recomputes write-intent flags', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('sets scanner_needs_admin_write true on a fresh row (defaults: silence/freeze on) without explicit recompute call', async () => {
    const { instanceId } = await env.seedSession()
    // Touch a relevant column so the auto-recompute fires; sending the same
    // default value still triggers the patch path.
    env.db.updateScannerConfig(instanceId, { silence_enabled: true })
    const intent = env.db.getScannerUserIntent(instanceId)
    expect(intent.scanner_needs_admin_write).toBe(true)
    expect(intent.scanner_needs_write_statuses).toBe(false)
  })

  it('clears scanner_needs_admin_write when all auto-actions are disabled', async () => {
    const { instanceId } = await env.seedSession()
    env.db.updateScannerConfig(instanceId, {
      silence_enabled: false, freeze_enabled: false, suspend_enabled: false,
    })
    const intent = env.db.getScannerUserIntent(instanceId)
    expect(intent.scanner_needs_admin_write).toBe(false)
    expect(intent.scanner_needs_write_statuses).toBe(false)
  })

  // scanner_needs_write_statuses isn't in updateScannerConfig's patch surface
  // at all (onboarding posts live in their own table) — the onboarding routes
  // call recomputeScannerWriteIntent directly whenever a post's enabled state
  // changes, rather than relying on this auto-recompute path.
  it('recomputeScannerWriteIntent picks up an enabled onboarding post with the master toggle on', async () => {
    const { instanceId } = await env.seedSession()
    env.db.createOnboardingPost(instanceId, { template: 'Welcome!', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    await env.db.setOnboardingEnabled(instanceId, true)
    env.db.recomputeScannerWriteIntent(instanceId)
    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_write_statuses).toBe(true)
  })

  it('does NOT recompute when the patch only touches unrelated columns', async () => {
    const { instanceId } = await env.seedSession()
    // Seed: needs_admin_write=1 via default flags.
    env.db.updateScannerConfig(instanceId, { silence_enabled: true })
    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_admin_write).toBe(true)

    // Manually corrupt the flag to a stale value, then apply an unrelated
    // patch. The recompute should NOT fire and the flag should stay stale.
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE bot_scanner_config SET scanner_needs_admin_write = 0 WHERE instance_id = ?').run(instanceId)
    env.db.updateScannerConfig(instanceId, { interval_minutes: 30 })
    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_admin_write).toBe(false)
  })
})

describe('POST /api/scanner/config recomputes write-intent flags on save', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  it('sets scanner_needs_admin_write after enabling auto-action with a write-capable token', async () => {
    const { cookie, instanceId } = await env.seedSession({ scope: 'read admin:read admin:write' })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ silence_enabled: true })
    expect(res.status).toBe(200)

    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_admin_write).toBe(true)
  })

  it('clears scanner_needs_admin_write after disabling all auto-actions', async () => {
    const { cookie, instanceId } = await env.seedSession({ scope: 'read admin:read admin:write' })

    const res = await request(env.app)
      .post('/api/scanner/config')
      .set('Cookie', cookie)
      .set('x-requested-with', 'test')
      .send({ silence_enabled: false, freeze_enabled: false, suspend_enabled: false })
    expect(res.status).toBe(200)

    const intent = env.db.getScannerUserIntent(instanceId)
    expect(intent.scanner_needs_admin_write).toBe(false)
    expect(intent.scanner_needs_write_statuses).toBe(false)
  })
})

// /auth/callback auto-elevate path: when the anointed scanner user logs in
// without write scope, the callback should send them back to Mastodon to
// consent to write scopes instead of completing into the app. This mocks
// Mastodon's OAuth + verify endpoints via hardenedFetch so the flow stays hermetic.
describe('GET /auth/callback — auto-elevate for anointed scanner user', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  // Scripts hardenedFetch to answer /oauth/token then verify_credentials with
  // the supplied scope + username. Subsequent calls (e.g. /api/v2/instance for
  // active_users) fall through to a generic 200.
  function scriptMastodon({ scope, username, permissions = '1' }: {
    scope: string; username: string; permissions?: string
  }) {
    let call = 0
    instanceFetchSpy.mockImplementation(async () => {
      call++
      if (call === 1) {
        return new Response(JSON.stringify({ access_token: 'new-token', token_type: 'Bearer', scope }), { status: 200 })
      }
      if (call === 2) {
        return new Response(JSON.stringify({ username, display_name: username, role: { name: 'Admin', permissions } }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
  }

  // Straight to the consent page for full scopes, with this browser's state cookie.
  function expectReconsentRedirect(res: { headers: Record<string, string | string[] | undefined> }) {
    const location = String(res.headers.location)
    expect(location).toMatch(/^https:\/\/test\.social\/oauth\/authorize\?/)
    expect(new URL(location).searchParams.get('scope')).toBe(FULL_SCOPES)
    const state = new URL(location).searchParams.get('state')
    expect([res.headers['set-cookie'] ?? []].flat().join(';')).toContain(`oauth_state_${state}=1`)
  }

  async function startOauthState(instanceId: string, requestedScope: string) {
    return env.db.createPendingOauthState(instanceId, requestedScope, null)
  }

  it('sends the browser to re-consent for write scopes when scanner needs admin:write and granted scope lacks it', async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)
    // Defaults already require admin:write — no extra setup needed.
    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_admin_write).toBe(true)

    scriptMastodon({ scope: 'read admin:read', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read admin:read')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expectReconsentRedirect(res)
  })

  it("sends onboarding's account to re-consent when onboarding posts need write:statuses and granted scope lacks it", async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    await env.db.setOnboardingPreferredToken(instanceId, tokenId)
    // Turn off auto-actions, leave only an onboarding post enabled with the
    // master toggle on.
    env.db.updateScannerConfig(instanceId, {
      silence_enabled: false, freeze_enabled: false, suspend_enabled: false,
    })
    env.db.createOnboardingPost(instanceId, { template: 'Welcome!', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    await env.db.setOnboardingEnabled(instanceId, true)
    env.db.recomputeScannerWriteIntent(instanceId)
    expect(env.db.getScannerUserIntent(instanceId)).toMatchObject({
      scanner_needs_admin_write: false, scanner_needs_write_statuses: true,
    })

    // Token has admin:write but NOT write:statuses → should still elevate.
    scriptMastodon({ scope: 'read admin:read admin:write', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read admin:read admin:write')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expectReconsentRedirect(res)
  })

  it("sends timeline scan's account to re-consent only while a rule files reports", async () => {
    const { instanceId, tokenId } = await env.seedSession({ scope: 'read admin:read' })
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('timeline-bot', tokenId)
    const timeline = await import('./db/timeline-scan.js')
    timeline.setTimelineScanAccount(instanceId, tokenId)
    timeline.setTimelineScanEnabled(instanceId, true, null)
    const signIn = async () => {
      scriptMastodon({ scope: 'read admin:read', username: 'timeline-bot' })
      const state = await startOauthState(instanceId, 'read admin:read')
      return request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)
    }

    expect((await signIn()).headers.location).not.toMatch(/\/oauth\/authorize/)
    timeline.createRule(instanceId, {
      name: 'spam', enabled: true, mode: 'report', groups: [[{ field: 'link_domain', operator: 'contains', value: 'spam.example' }]],
      report_comment: 'spam', forward: false,
    }, null)
    expectReconsentRedirect(await signIn())

    // Not in the instance's Ephemeral mode, nor on a plan without timeline scan.
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    expect((await signIn()).headers.location).not.toMatch(/\/oauth\/authorize/)
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: false })
    const { setEntitlementsHook, getScannerEntitlements } = await import('./entitlements-hooks.js')
    const defaults = getScannerEntitlements(instanceId)
    setEntitlementsHook(() => ({ ...defaults, timelineScanEnabled: false }))
    try {
      expect((await signIn()).headers.location).not.toMatch(/\/oauth\/authorize/)
    } finally {
      setEntitlementsHook(null)
    }
  })

  it("does NOT elevate the bot scanner's account for onboarding's needs", async () => {
    const { instanceId, tokenId } = await env.seedSession({ scope: 'read admin:read admin:write' })
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)
    env.db.createOnboardingPost(instanceId, { template: 'Welcome!', visibility: 'unlisted', delayMinutes: 0, enabled: true })
    await env.db.setOnboardingEnabled(instanceId, true)
    env.db.recomputeScannerWriteIntent(instanceId)
    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_write_statuses).toBe(true)

    scriptMastodon({ scope: 'read admin:read admin:write', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read admin:read admin:write')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(res.headers.location).not.toMatch(/\/oauth\/authorize/)
  })

  it('does NOT auto-elevate when both write-intent flags are false and previous token had no write scope', async () => {
    // Seed with read-only scope so the "prev had write" check also doesn't fire.
    const { instanceId, tokenId } = await env.seedSession({ scope: 'read admin:read' })
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)
    env.db.updateScannerConfig(instanceId, {
      silence_enabled: false, freeze_enabled: false, suspend_enabled: false,
    })

    scriptMastodon({ scope: 'read admin:read', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read admin:read')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(res.headers.location).not.toMatch(/\/oauth\/authorize/)
  })

  it('auto-elevates when previous token had write scope, even if write-intent flags are now false', async () => {
    // Old token has admin:write (e.g. user previously elevated manually).
    // Write-intent flags are false (e.g. auto-actions were later disabled).
    // Re-login should still restore write scope.
    const { instanceId, tokenId } = await env.seedSession({ scope: 'read admin:read admin:write' })
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)
    env.db.updateScannerConfig(instanceId, {
      silence_enabled: false, freeze_enabled: false, suspend_enabled: false,
    })

    scriptMastodon({ scope: 'read admin:read', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read admin:read')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expectReconsentRedirect(res)
  })

  it('does NOT auto-elevate when the logging-in user is NOT the anointed scanner user', async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)

    scriptMastodon({ scope: 'read admin:read', username: 'some-other-admin' })
    const state = await startOauthState(instanceId, 'read admin:read')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(res.headers.location).not.toMatch(/\/oauth\/authorize/)
  })

  it('does NOT auto-elevate when the scanner user already has full write scope', async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)

    scriptMastodon({ scope: 'read write:statuses admin:read admin:write', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read write:statuses admin:read admin:write')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(res.headers.location).not.toMatch(/\/oauth\/authorize/)
  })

  it('every tool that chose a signed-out person runs as them again once they sign in', async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)
    await env.db.setOnboardingPreferredToken(instanceId, tokenId)
    env.db.signOutToken(tokenId)
    expect(env.db.getScannerToken(instanceId)).toBeNull()
    expect(env.db.getScannerPreferredTokenId(instanceId)).toBe(tokenId)

    scriptMastodon({ scope: 'read write:statuses admin:read admin:write', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read write:statuses admin:read admin:write')
    await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(env.db.getScannerToken(instanceId)?.id).toBe(tokenId)
    expect((await env.db.getOnboardingToken(instanceId))?.id).toBe(tokenId)
  })

  it('resumes as the chosen person even when Mastodon returns their username in another case', async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('Scanner-Bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)
    env.db.signOutToken(tokenId)

    scriptMastodon({ scope: 'read write:statuses admin:read admin:write', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read write:statuses admin:read admin:write')
    await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(env.db.getScannerToken(instanceId)?.id).toBe(tokenId)
    expect(rawDb.prepare('SELECT COUNT(*) FROM tokens WHERE instance_id = ?').pluck().get(instanceId)).toBe(1)
    expect(rawDb.prepare('SELECT username FROM tokens WHERE id = ?').pluck().get(tokenId)).toBe('scanner-bot')
  })

  it('a signed-out scanner account that signs back in read-only is sent to re-consent', async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)
    env.db.signOutToken(tokenId)

    scriptMastodon({ scope: 'read admin:read', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read admin:read')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expectReconsentRedirect(res)
    expect(env.db.getScannerPreferredTokenId(instanceId)).toBe(tokenId)
  })

  // The elevation mismatch check refuses to overwrite a session's token
  // when the user consents at Mastodon as a different account. These tests
  // pin down two correctness fixes to that check: case-insensitivity and
  // legacy null-username tolerance.
  it('does NOT trigger mismatch error on case-only difference in username', async () => {
    const { instanceId, cookie, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    // Session token's stored username is mixed-case.
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('Scanner-Bot', tokenId)

    // Elevation flow: return_to is set, verify_credentials returns lowercase.
    scriptMastodon({ scope: 'read write:statuses admin:read admin:write', username: 'scanner-bot' })
    const state = env.db.createPendingOauthState(instanceId, 'read write:statuses admin:read admin:write', '/dest')

    const res = await request(env.app)
      .get(`/auth/callback?code=fake&state=${state}`)
      .set('Cookie', `${cookie}; oauth_state_${state}=1`)

    expect(res.headers.location).not.toMatch(/elevation_account_mismatch/)
    expect(res.headers.location).toMatch(/\/dest$/)
  })

  it('does NOT trigger mismatch error when the session token has a null username (legacy token)', async () => {
    const { instanceId, cookie, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = NULL WHERE id = ?').run(tokenId)

    scriptMastodon({ scope: 'read write:statuses admin:read admin:write', username: 'scanner-bot' })
    const state = env.db.createPendingOauthState(instanceId, 'read write:statuses admin:read admin:write', '/dest')

    const res = await request(env.app)
      .get(`/auth/callback?code=fake&state=${state}`)
      .set('Cookie', `${cookie}; oauth_state_${state}=1`)

    expect(res.headers.location).not.toMatch(/elevation_account_mismatch/)
  })

  it('DOES trigger mismatch when the elevating user is a genuinely different account', async () => {
    const { instanceId, cookie, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)

    scriptMastodon({ scope: 'read write:statuses admin:read admin:write', username: 'someone-else' })
    const state = env.db.createPendingOauthState(instanceId, 'read write:statuses admin:read admin:write', '/dest')

    const res = await request(env.app)
      .get(`/auth/callback?code=fake&state=${state}`)
      .set('Cookie', `${cookie}; oauth_state_${state}=1`)

    expect(res.headers.location).toMatch(/elevation_account_mismatch/)
  })

  it('reports elevation_account_mismatch (not insufficient_permissions) when the wrong account lacks admin scope', async () => {
    // Regression guard for fix #4: the mismatch check now runs BEFORE
    // admin:read / not_staff checks. Previously a non-admin account logging in
    // during elevation would be caught by admin:read first, masking the real
    // reason (wrong account). Now the ordering is correct regardless of scope.
    const { instanceId, cookie, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)

    // wrong-user with only read scope (no admin:read) — old code: insufficient_permissions
    scriptMastodon({ scope: 'read', username: 'someone-else' })
    const state = env.db.createPendingOauthState(instanceId, 'read write:statuses admin:read admin:write', '/dest')

    const res = await request(env.app)
      .get(`/auth/callback?code=fake&state=${state}`)
      .set('Cookie', `${cookie}; oauth_state_${state}=1`)

    expect(res.headers.location).toMatch(/elevation_account_mismatch/)
    expect(res.headers.location).not.toMatch(/insufficient_permissions/)
  })

  // In ephemeral mode the scanner doesn't use the stored OAuth token
  // (scans are triggered externally with a BYO admin token; the stored
  // token gets deleted at logout). Widening the session's scope would
  // contradict the whole point of ephemeral mode, so the auto-elevate is
  // explicitly suppressed.
  it('does NOT auto-elevate when ephemeral_token_mode is on, even if the scanner needs write', async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)
    // Defaults already require admin:write — confirm precondition.
    expect(env.db.getScannerUserIntent(instanceId).scanner_needs_admin_write).toBe(true)
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    expect(env.db.getScannerUserIntent(instanceId).ephemeral_token_mode).toBe(true)

    scriptMastodon({ scope: 'read admin:read', username: 'scanner-bot' })
    const state = await startOauthState(instanceId, 'read admin:read')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(res.headers.location).not.toMatch(/\/oauth\/authorize/)
  })

  it('does NOT auto-elevate during an elevation callback (return_to set)', async () => {
    const { instanceId, tokenId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', tokenId)
    env.db.setScannerPreferredToken(instanceId, tokenId)

    scriptMastodon({ scope: 'read admin:read', username: 'scanner-bot' })
    const state = env.db.createPendingOauthState(instanceId, 'read write:statuses admin:read admin:write', '/somewhere')

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(res.headers.location).not.toMatch(/\/oauth\/authorize/)
  })

  // Regression guard: previously a captured pre-elevation session cookie
  // would silently inherit whatever scope the elevation callback granted,
  // because upsertToken() updates the token row in place and the old
  // session row (still pointing at that same token_id) was never
  // deleted. See AUTH-VULN-02/AUTHZ-VULN-04.
  it('rotates out the pre-elevation session so a captured cookie cannot ride the newly-granted elevated scope', async () => {
    const { instanceId, tokenId, cookie: preElevationCookie, sessionId: preElevationSessionId } = await env.seedSession()
    const rawDb = (await import('./db/index.js')).default
    // upsertToken() matches the existing row on (instance_id, username), which
    // is how a real re-elevation of the SAME account updates the token in
    // place — this needs to match scriptMastodon's username below for that.
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('elevated-user', tokenId)

    scriptMastodon({ scope: 'read write:statuses admin:read admin:write', username: 'elevated-user' })
    const state = env.db.createPendingOauthState(instanceId, 'read write:statuses admin:read admin:write', '/dest')

    const res = await request(env.app)
      .get(`/auth/callback?code=fake&state=${state}`)
      .set('Cookie', `${preElevationCookie}; oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(res.headers.location).toMatch(/\/dest$/)

    const setCookie = res.headers['set-cookie'] as unknown as string[] | string
    const cookies = Array.isArray(setCookie) ? setCookie : [setCookie]
    const sessionCookie = cookies.find(c => c.startsWith('session='))
    expect(sessionCookie).toBeDefined()
    expect(sessionCookie).not.toContain(preElevationSessionId)

    expect(await env.db.getSessionById(preElevationSessionId)).toBeNull()
  })

  it('does NOT rotate the current session when the callback is for a different instance (adding an instance while logged in)', async () => {
    const { cookie: existingCookie, sessionId: existingSessionId } = await env.seedSession({ instanceUrl: 'https://existing.social' })
    const rawDb = (await import('./db/index.js')).default
    const newInstanceId = crypto.randomUUID()
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(newInstanceId, 'https://new.social', 'cid2', 'csec2')

    scriptMastodon({ scope: 'read admin:read', username: 'someone-new' })
    const state = await startOauthState(newInstanceId, 'read admin:read')

    const res = await request(env.app)
      .get(`/auth/callback?code=fake&state=${state}`)
      .set('Cookie', `${existingCookie}; oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(await env.db.getSessionById(existingSessionId)).not.toBeNull()
  })
})

// Signing in on a second device gets READ_SCOPES; it must not replace a
// stored token that grants more and still works.
describe('GET /auth/callback — keeps a stronger stored token', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp(); instanceFetchSpy.mockReset() })

  const STORED_SCOPE = 'read:accounts read:statuses admin:read admin:write'
  const NEW_SCOPE = 'read:accounts read:statuses admin:read'

  // storedTokenUser: who Mastodon says the stored token belongs to, null for a
  // revoked token, or { down: true } when it can't answer for it.
  // newToken: what the code exchange returns.
  function scriptMastodon(storedTokenUser: string | null | { down: true }, newToken = 'new-token') {
    const revoked: string[] = []
    instanceFetchSpy.mockImplementation(async (...args: unknown[]) => {
      const url = String(args[0])
      const init = (args[1] ?? {}) as RequestInit
      if (url.endsWith('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: newToken, token_type: 'Bearer', scope: NEW_SCOPE }), { status: 200 })
      }
      if (url.endsWith('/oauth/revoke')) {
        revoked.push(new URLSearchParams(init.body as string).get('token') ?? '')
        return new Response('{}', { status: 200 })
      }
      if (url.endsWith('/verify_credentials')) {
        const auth = new Headers(init.headers).get('authorization')
        const user = auth === 'Bearer new-token' ? 'scanner-bot' : storedTokenUser
        if (user == null) return new Response('', { status: 401 })
        if (typeof user === 'object') return new Response('', { status: 503 })
        return new Response(JSON.stringify({ username: user, display_name: user, role: { name: 'Admin', permissions: '1' } }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
    return revoked
  }

  async function seed() {
    const seeded = await env.seedSession({ scope: STORED_SCOPE })
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('UPDATE tokens SET username = ? WHERE id = ?').run('scanner-bot', seeded.tokenId)
    env.db.setScannerPreferredToken(seeded.instanceId, seeded.tokenId)
    return { ...seeded, rawDb }
  }

  function storedToken(rawDb: typeof import('./db/index.js').default, tokenId: string) {
    const row = rawDb.prepare('SELECT access_token, scope FROM tokens WHERE id = ?').get(tokenId) as { access_token: string; scope: string }
    return { token: env.db.readCredential(row.access_token, tokenId), scope: row.scope }
  }

  it('keeps the stored write token, revokes the new read-only one, and skips re-consent', async () => {
    const { instanceId, tokenId, sessionId, rawDb } = await seed()
    const revoked = scriptMastodon('scanner-bot')
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, null)

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(res.status).toBe(302)
    expect(res.headers.location).not.toMatch(/\/oauth\/authorize/)
    expect(storedToken(rawDb, tokenId)).toEqual({ token: 'access-token-value', scope: STORED_SCOPE })
    expect(revoked).toEqual(['new-token'])
    // The other device stays signed in.
    expect(await env.db.getSessionById(sessionId)).not.toBeNull()
  })

  it('replaces a stored token Mastodon no longer accepts', async () => {
    const { instanceId, tokenId, rawDb } = await seed()
    const revoked = scriptMastodon(null)
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, null)

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(storedToken(rawDb, tokenId)).toEqual({ token: 'new-token', scope: NEW_SCOPE })
    expect(revoked).toEqual([])
    // Falls back to re-consent for the write access it lost.
    expect(res.headers.location).toMatch(/\/oauth\/authorize/)
  })

  it('uses the new token, revoking nothing, when Mastodon cannot answer for the stored one', async () => {
    const { instanceId, tokenId, rawDb } = await seed()
    const revoked = scriptMastodon({ down: true })
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, null)

    const res = await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    // The stored token may be dead; the new one just worked.
    expect(storedToken(rawDb, tokenId)).toEqual({ token: 'new-token', scope: NEW_SCOPE })
    expect(revoked).toEqual([])
    // Re-consent recovers the write access.
    expect(res.headers.location).toMatch(/\/oauth\/authorize/)
  })

  it('matches the stored token\'s account regardless of username case', async () => {
    const { instanceId, tokenId, rawDb } = await seed()
    const revoked = scriptMastodon('Scanner-Bot')
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, null)

    await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(storedToken(rawDb, tokenId)).toEqual({ token: 'access-token-value', scope: STORED_SCOPE })
    expect(revoked).toEqual(['new-token'])
  })

  it('revokes nothing when Mastodon hands back the stored token itself', async () => {
    const { instanceId, tokenId, rawDb } = await seed()
    const revoked = scriptMastodon('scanner-bot', 'access-token-value')
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, null)

    await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(storedToken(rawDb, tokenId)).toEqual({ token: 'access-token-value', scope: STORED_SCOPE })
    expect(revoked).toEqual([])
  })

  it('replaces a stored token with no recorded scope, since it can\'t be shown to grant more', async () => {
    const { instanceId, tokenId, rawDb } = await seed()
    rawDb.prepare('UPDATE tokens SET scope = NULL WHERE id = ?').run(tokenId)
    const revoked = scriptMastodon('scanner-bot')
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, null)

    await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(storedToken(rawDb, tokenId)).toEqual({ token: 'new-token', scope: NEW_SCOPE })
    expect(revoked).toEqual([])
  })

  it('replaces a stored token that belongs to a different account', async () => {
    const { instanceId, tokenId, rawDb } = await seed()
    scriptMastodon('someone-else')
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, null)

    await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(storedToken(rawDb, tokenId).token).toBe('new-token')
  })

  it('does not keep the stored token when the sign-in is an elevation', async () => {
    const { instanceId, tokenId, rawDb } = await seed()
    const revoked = scriptMastodon('scanner-bot')
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, '/settings')

    await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    // An elevation's own token is what the user just consented to.
    expect(storedToken(rawDb, tokenId).token).toBe('new-token')
    expect(revoked).toEqual([])
  })

  it('does not keep the stored token in ephemeral mode', async () => {
    const { instanceId, tokenId, rawDb } = await seed()
    env.db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    scriptMastodon('scanner-bot')
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, null)

    await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(storedToken(rawDb, tokenId).token).toBe('new-token')
  })

  it('does not keep the stored token when it lacks a scope the new one has', async () => {
    const { instanceId, tokenId, rawDb } = await seed()
    rawDb.prepare("UPDATE tokens SET scope = 'admin:read admin:write' WHERE id = ?").run(tokenId)
    scriptMastodon('scanner-bot')
    const state = env.db.createPendingOauthState(instanceId, NEW_SCOPE, null)

    await request(env.app).get(`/auth/callback?code=fake&state=${state}`).set('Cookie', `oauth_state_${state}=1`)

    expect(storedToken(rawDb, tokenId).token).toBe('new-token')
  })
})
