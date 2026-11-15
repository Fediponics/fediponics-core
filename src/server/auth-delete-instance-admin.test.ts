import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// The live role check calls Mastodon through instanceFetch (undici).
const instanceFetchSpy = vi.fn()
vi.mock('./ssrf.js', async () => {
  const actual = await vi.importActual<typeof import('./ssrf.js')>('./ssrf.js')
  return { ...actual, instanceFetch: instanceFetchSpy }
})

function mastodonRole(permissions: string) {
  instanceFetchSpy.mockImplementation(async () =>
    new Response(JSON.stringify({ username: 'admin', role: { name: 'Role', permissions } }), { status: 200 }))
}

async function loadApp(multiTenant: boolean, hooks: Parameters<typeof import('./test-helpers.js')['buildTestApp']>[0] = {}) {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = (await import('./db/index.js')).default
  return { app: buildTestApp({ multiTenant, ...hooks }), db, seedSession }
}

type Env = Awaited<ReturnType<typeof loadApp>>

const instanceExists = (env: Env, id: string) => env.db.prepare('SELECT 1 FROM instances WHERE id = ?').get(id) !== undefined
const del = (env: Env, cookie: string, path = '/auth/credentials/instance') =>
  request(env.app).delete(path).set('Cookie', cookie).set('x-requested-with', 'test')

describe('Delete instance as a Mastodon administrator (multi-tenant)', () => {
  let env: Env
  beforeEach(async () => {
    instanceFetchSpy.mockReset()
    env = await loadApp(true)
  })

  it('lets an administrator with no app role delete their instance', async () => {
    mastodonRole('1')
    const { cookie, instanceId } = await env.seedSession()
    expect((await del(env, cookie)).status).toBe(200)
    expect(instanceExists(env, instanceId)).toBe(false)
  })

  it('refuses a moderator, even one recorded as an administrator at sign-in', async () => {
    mastodonRole('1308')
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.prepare('UPDATE tokens SET is_instance_admin = 1 WHERE id = ?').run(tokenId)
    expect((await del(env, cookie)).status).toBe(403)
    expect(instanceExists(env, instanceId)).toBe(true)
  })

  it('falls back to the sign-in answer once scheduled checks have failed for a long streak', async () => {
    instanceFetchSpy.mockRejectedValue(new Error('unreachable'))
    const admin = await env.seedSession()
    env.db.prepare('UPDATE tokens SET is_instance_admin = 1, staff_check_failures = 5 WHERE id = ?').run(admin.tokenId)
    const unknown = await env.seedSession({ instanceUrl: 'https://unknown.social' })
    env.db.prepare('UPDATE tokens SET staff_check_failures = 5 WHERE id = ?').run(unknown.tokenId)

    expect((await del(env, unknown.cookie)).status).toBe(403)
    expect((await del(env, admin.cookie)).status).toBe(200)
    expect(instanceExists(env, admin.instanceId)).toBe(false)
  })

  it('does not trust the sign-in answer on one failed check, such as a rate limit the caller caused', async () => {
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.prepare('UPDATE tokens SET is_instance_admin = 1 WHERE id = ?').run(tokenId)

    for (const failure of [
      async () => new Response('{}', { status: 429 }),
      async () => new Response('{}', { status: 503 }),
      async () => { throw new Error('unreachable') },
    ]) {
      instanceFetchSpy.mockImplementation(failure)
      const res = await del(env, cookie)
      expect(res.status).toBe(503)
      expect(res.body.error).toContain('try again')
    }
    expect(instanceExists(env, instanceId)).toBe(true)
  })

  it('asks an administrator whose token was revoked to sign in again', async () => {
    instanceFetchSpy.mockImplementation(async () => new Response('{}', { status: 401 }))
    const { cookie, instanceId, tokenId } = await env.seedSession()
    env.db.prepare('UPDATE tokens SET is_instance_admin = 1 WHERE id = ?').run(tokenId)

    const res = await del(env, cookie)

    expect(res.status).toBe(403)
    expect(res.body.error).toContain('Sign in again')
    expect(instanceExists(env, instanceId)).toBe(true)
  })

  it('uses the sign-in answer for a linked instance whose stored token is unreadable', async () => {
    const current = await env.seedSession()
    const linked = await env.seedSession({ instanceUrl: 'https://linked.social', appUserId: current.appUserId })
    // Carries the encryption prefix but is not valid ciphertext, so it can't be decrypted.
    env.db.prepare("UPDATE tokens SET access_token = 'enc:v1:garbage', is_instance_admin = 1 WHERE id = ?").run(linked.tokenId)

    const res = await del(env, current.cookie, `/auth/credentials/instance/${linked.tokenId}`)

    expect(res.status).toBe(200)
    expect(instanceExists(env, linked.instanceId)).toBe(false)
  })

  it('uses the sign-in answer, without calling Mastodon, for a linked instance whose token was erased after a lapse', async () => {
    const current = await env.seedSession()
    const admin = await env.seedSession({ instanceUrl: 'https://linked.social', appUserId: current.appUserId })
    const moderator = await env.seedSession({ instanceUrl: 'https://modded.social', appUserId: current.appUserId })
    const { clearStoredCredential } = await import('./db/index.js')
    clearStoredCredential(admin.tokenId)
    clearStoredCredential(moderator.tokenId)
    env.db.prepare('UPDATE tokens SET is_instance_admin = 1 WHERE id = ?').run(admin.tokenId)
    env.db.prepare('UPDATE tokens SET is_instance_admin = 0 WHERE id = ?').run(moderator.tokenId)

    expect((await del(env, current.cookie, `/auth/credentials/instance/${moderator.tokenId}`)).status).toBe(403)
    expect((await del(env, current.cookie, `/auth/credentials/instance/${admin.tokenId}`)).status).toBe(200)
    expect(instanceFetchSpy).not.toHaveBeenCalled()
    expect(instanceExists(env, admin.instanceId)).toBe(false)
    expect(instanceExists(env, moderator.instanceId)).toBe(true)
  })

  it('checks the role held on the linked instance being deleted, not the current one', async () => {
    const current = await env.seedSession()
    const linked = await env.seedSession({ instanceUrl: 'https://linked.social', appUserId: current.appUserId })
    instanceFetchSpy.mockImplementation(async (url: string) => new Response(
      JSON.stringify({ role: { permissions: url.startsWith('https://linked.social') ? '1308' : '1' } }), { status: 200 },
    ))

    const res = await del(env, current.cookie, `/auth/credentials/instance/${linked.tokenId}`)

    expect(res.status).toBe(403)
    expect(instanceExists(env, linked.instanceId)).toBe(true)
  })

  it("refuses another user's instance without asking Mastodon", async () => {
    mastodonRole('1')
    const { cookie } = await env.seedSession()
    const other = await env.seedSession({ instanceUrl: 'https://someone-else.social' })

    const res = await del(env, cookie, `/auth/credentials/instance/${other.tokenId}`)

    expect(res.status).toBe(403)
    expect(instanceFetchSpy).not.toHaveBeenCalled()
    expect(instanceExists(env, other.instanceId)).toBe(true)
  })
})

describe('Delete instance as a Mastodon administrator (single-instance)', () => {
  it('still requires the app owner or admin role', async () => {
    instanceFetchSpy.mockReset()
    mastodonRole('1')
    const env = await loadApp(false)
    const { cookie, instanceId } = await env.seedSession()
    expect((await del(env, cookie)).status).toBe(403)
    expect(instanceFetchSpy).not.toHaveBeenCalled()
    expect(instanceExists(env, instanceId)).toBe(true)
  })
})

describe('Delete instance when the host decides who acts for the customer (actsForCustomer)', () => {
  let env: Env
  // Who the host says may act; the Mastodon role no longer matters beyond being staff.
  const mayAct = new Set<string>()
  const lost = vi.fn()
  beforeEach(async () => {
    instanceFetchSpy.mockReset()
    mayAct.clear()
    lost.mockReset()
    env = await loadApp(true, {
      actsForCustomer: (_instanceId, appUserId) => appUserId != null && mayAct.has(appUserId),
      onStaffRoleLost: lost,
    })
  })

  it('lets a moderator the host allows delete the instance', async () => {
    mastodonRole('1308')
    const { cookie, instanceId, appUserId } = await env.seedSession()
    mayAct.add(appUserId)
    expect((await del(env, cookie)).status).toBe(200)
    expect(instanceExists(env, instanceId)).toBe(false)
  })

  it('refuses an administrator the host does not allow, and says what to do', async () => {
    mastodonRole('1')
    const { cookie, instanceId } = await env.seedSession()
    const res = await del(env, cookie)
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('authority_required')
    expect(instanceExists(env, instanceId)).toBe(true)
  })

  const daysAgo = (days: number) => Math.floor(Date.now() / 1000) - days * 86_400

  it('falls back to a recent staff check when Mastodon has been unreachable for long', async () => {
    instanceFetchSpy.mockRejectedValue(new Error('unreachable'))
    const recent = await env.seedSession()
    env.db.prepare('UPDATE tokens SET staff_verified_at = ?, staff_check_failures = 5 WHERE id = ?').run(daysAgo(2), recent.tokenId)
    const stale = await env.seedSession({ instanceUrl: 'https://stale.social' })
    env.db.prepare("UPDATE tokens SET role = 'Moderator', staff_verified_at = ?, staff_check_failures = 5 WHERE id = ?").run(daysAgo(31), stale.tokenId)
    const never = await env.seedSession({ instanceUrl: 'https://never.social' })
    env.db.prepare('UPDATE tokens SET staff_verified_at = NULL, staff_check_failures = 5 WHERE id = ?').run(never.tokenId)
    mayAct.add(recent.appUserId).add(stale.appUserId).add(never.appUserId)

    expect((await del(env, stale.cookie)).status).toBe(503)
    expect((await del(env, never.cookie)).status).toBe(503)
    expect((await del(env, recent.cookie)).status).toBe(200)
  })

  it('uses a recent staff check when the credential was erased after a lapse', async () => {
    const { cookie, instanceId, appUserId, tokenId } = await env.seedSession()
    env.db.prepare('UPDATE tokens SET access_token = ?, staff_verified_at = ? WHERE id = ?').run('', daysAgo(29), tokenId)
    mayAct.add(appUserId)
    expect((await del(env, cookie)).status).toBe(200)
    expect(instanceExists(env, instanceId)).toBe(false)
    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })

  it('asks for a fresh sign-in when the erased credential\'s last staff check is old', async () => {
    const { cookie, instanceId, appUserId, tokenId } = await env.seedSession()
    env.db.prepare("UPDATE tokens SET access_token = ?, role = 'Moderator', staff_verified_at = ? WHERE id = ?").run('', daysAgo(31), tokenId)
    mayAct.add(appUserId)
    const res = await del(env, cookie)
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/Sign in again/)
    expect(instanceExists(env, instanceId)).toBe(true)
  })

  it('lets someone delete a linked instance they signed out of, from a recent staff check', async () => {
    const current = await env.seedSession()
    const linked = await env.seedSession({ instanceUrl: 'https://signed-out.social', appUserId: current.appUserId })
    const old = await env.seedSession({ instanceUrl: 'https://long-gone.social', appUserId: current.appUserId })
    env.db.prepare('UPDATE tokens SET staff_verified_at = ? WHERE id = ?').run(daysAgo(3), linked.tokenId)
    env.db.prepare('UPDATE tokens SET staff_verified_at = 1000 WHERE id = ?').run(old.tokenId)
    const { signOutToken } = await import('./db/index.js')
    signOutToken(linked.tokenId)
    signOutToken(old.tokenId)
    mayAct.add(current.appUserId)
    expect((await del(env, current.cookie, `/auth/credentials/instance/${old.tokenId}`)).status).toBe(403)
    expect(instanceExists(env, old.instanceId)).toBe(true)
    expect((await del(env, current.cookie, `/auth/credentials/instance/${linked.tokenId}`)).status).toBe(200)
    expect(instanceExists(env, linked.instanceId)).toBe(false)
    expect(instanceFetchSpy).not.toHaveBeenCalled()
  })

  it('still refuses with a 403 when the host fails to act on a lost role', async () => {
    mastodonRole('65536')
    lost.mockRejectedValue(new Error('database is locked'))
    const { cookie, appUserId } = await env.seedSession()
    mayAct.add(appUserId)
    expect((await del(env, cookie)).status).toBe(403)
  })

  it('refuses someone Mastodon no longer lists as staff, and reports it to the host', async () => {
    mastodonRole('65536')
    const { cookie, instanceId, appUserId, tokenId } = await env.seedSession()
    mayAct.add(appUserId)
    expect((await del(env, cookie)).status).toBe(403)
    expect(instanceExists(env, instanceId)).toBe(true)
    expect(lost).toHaveBeenCalledWith({ tokenId, appUserId, instanceId })
  })
})
