import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'

async function loadApp() {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), db, seedSession }
}

describe('GET /public/scanner/:hostname', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  // A published profile on shared.social, and a viewer signed in elsewhere.
  async function published() {
    const owner = await env.seedSession({ instanceUrl: 'https://shared.social' })
    env.db.getOrCreateScannerConfig(owner.instanceId)
    env.db.updateScannerConfig(owner.instanceId, { public_scanner_profile: true })
    const viewer = await env.seedSession({ instanceUrl: 'https://viewer.social' })
    return { owner, viewer }
  }

  it('shows a published profile to anyone signed in', async () => {
    const { viewer } = await published()
    const res = await request(env.app).get('/public/scanner/shared.social').set('Cookie', viewer.cookie)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ instance_url: 'https://shared.social', sections: expect.any(Array) })
  })

  it("never publishes the instance's keys, channels or tokens", async () => {
    const { owner, viewer } = await published()
    const secrets = ['ipqs-secret-key-123', 'abuseipdb-secret-key-456', 'https://hooks.example/secret-path', 'syt_matrix_secret']
    env.db.setInstanceSetting('https://shared.social', 'ipqs_api_key', secrets[0])
    env.db.setInstanceSetting('https://shared.social', 'abuseipdb_api_key', secrets[1])
    await env.db.addNotificationChannel(owner.instanceId, 'matrix', 'mods', secrets[2], { room: '!r:example', token: secrets[3] })
    const accessToken = env.db.default.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(owner.tokenId) as string

    const res = await request(env.app).get('/public/scanner/shared.social').set('Cookie', viewer.cookie)
    expect(res.status).toBe(200)
    const body = JSON.stringify(res.body)
    for (const secret of [...secrets, accessToken]) expect(body).not.toContain(secret)
  })

  it('refuses a visitor with no session, or a session that has ended', async () => {
    await published()
    expect((await request(env.app).get('/public/scanner/shared.social')).status).toBe(401)
    const ended = await request(env.app).get('/public/scanner/shared.social').set('Cookie', 'session=not-a-real-session')
    expect(ended.status).toBe(401)
  })

  it('reports an unknown instance as not found', async () => {
    const { viewer } = await published()
    const res = await request(env.app).get('/public/scanner/nowhere.social').set('Cookie', viewer.cookie)
    expect(res.status).toBe(404)
  })

  it('reports an unpublished profile as not found, not as forbidden', async () => {
    const { owner, viewer } = await published()
    env.db.updateScannerConfig(owner.instanceId, { public_scanner_profile: false })
    const res = await request(env.app).get('/public/scanner/shared.social').set('Cookie', viewer.cookie)
    expect(res.status).toBe(404)
  })
})
