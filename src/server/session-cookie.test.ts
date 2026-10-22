import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'

// HTTPS as seen through a trusted proxy.
const prevTrustProxy = process.env.TRUST_PROXY
process.env.TRUST_PROXY = '1'
afterAll(() => {
  if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY
  else process.env.TRUST_PROXY = prevTrustProxy
})

async function loadApp() {
  vi.resetModules()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  return { app: buildTestApp(), seedSession, rawDb: db.default }
}

const setCookies = (res: { headers: Record<string, unknown> }) => [res.headers['set-cookie'] ?? []].flat() as string[]

describe('OAuth state cookie', () => {
  const fakeRes = () => {
    const headers: string[] = []
    return { headers, append: (_name: string, value: string) => { headers.push(value) } }
  }
  const set = async (secure: boolean) => {
    const { setOauthStateCookie } = await import('./session-cookie.js')
    const res = fakeRes()
    setOauthStateCookie({ secure } as never, res as never, 'abc')
    return res.headers[0]
  }

  it('binds the flow to the browser: HttpOnly, Lax, and only sent to the callback', async () => {
    expect(await set(true)).toMatch(/^oauth_state_abc=1; HttpOnly; SameSite=Lax; Path=\/auth\/callback; Max-Age=\d+; Secure$/)
  })

  it('is Secure in production even when the proxy does not say the request was HTTPS', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    try {
      expect(await set(false)).toMatch(/; Secure$/)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('leaves Secure off for plain-HTTP development, where the browser would drop it', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    try {
      expect(await set(false)).not.toMatch(/Secure/)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('getCookie', () => {
  it('skips malformed pairs and treats an empty value as absent', async () => {
    const { getCookie } = await import('./session-cookie.js')
    const req = (cookie: string) => ({ headers: { cookie } }) as never
    expect(getCookie(req('junk; session=abc'), 'session')).toBe('abc')
    expect(getCookie(req('session='), 'session')).toBeNull()
    expect(getCookie(req('other=1'), 'session')).toBeNull()
    expect(getCookie({ headers: {} } as never, 'session')).toBeNull()
  })
})

describe('__Host-session cookie', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  const status = (cookie: string, https = true) => {
    const req = request(env.app).get('/auth/status').set('Cookie', cookie)
    return https ? req.set('X-Forwarded-Proto', 'https') : req
  }

  function backdate(sessionId: string, db: typeof env.rawDb, hash: (id: string) => string) {
    const cutoff = Number((db.prepare("SELECT value FROM app_settings WHERE key = 'legacy_session_cookie_cutoff'").get() as { value: string }).value)
    db.prepare('UPDATE sessions SET created_at = ? WHERE id = ?').run(cutoff - 60, hash(sessionId))
  }

  it('accepts the __Host- cookie over HTTPS', async () => {
    const { sessionId } = await env.seedSession()
    expect((await status(`__Host-session=${sessionId}`)).body.authenticated).toBe(true)
  })

  it('keeps a pre-rename session signed in and moves it to the __Host- cookie', async () => {
    const { sessionId } = await env.seedSession()
    const { hashSessionId } = await import('./db/index.js')
    backdate(sessionId, env.rawDb, hashSessionId)

    const res = await status(`session=${sessionId}`)
    expect(res.body.authenticated).toBe(true)
    const cookies = setCookies(res)
    expect(cookies.find(c => c.startsWith(`__Host-session=${sessionId};`))).toMatch(/Secure/)
    expect(cookies.find(c => c.startsWith('session=;'))).toMatch(/Max-Age=0/)
  })

  it('ignores a plain `session` cookie for a session created after the rename (cookie tossing)', async () => {
    const { sessionId } = await env.seedSession()
    const res = await status(`session=${sessionId}`)
    expect(res.body.authenticated).toBe(false)
    expect(setCookies(res).some(c => c.startsWith('__Host-session='))).toBe(false)
  })

  it('prefers the __Host- cookie when both are present', async () => {
    const victim = await env.seedSession()
    const planted = await env.seedSession({ instanceUrl: 'https://attacker.example' })
    const res = await status(`session=${planted.sessionId}; __Host-session=${victim.sessionId}`)
    expect(res.body.instance_url).toBe('https://test.social')
  })

  it('keeps using the plain name over HTTP (the __Host- prefix needs Secure)', async () => {
    const { sessionId } = await env.seedSession()
    expect((await status(`session=${sessionId}`, false)).body.authenticated).toBe(true)
  })

  it('clears both cookie names on logout', async () => {
    const { sessionId } = await env.seedSession()
    const res = await request(env.app).post('/auth/logout')
      .set('Cookie', `__Host-session=${sessionId}`).set('X-Forwarded-Proto', 'https').set('x-requested-with', 'test')
    const cookies = setCookies(res)
    expect(cookies.find(c => c.startsWith('__Host-session=;'))).toMatch(/Max-Age=0/)
    expect(cookies.find(c => c.startsWith('session=;'))).toMatch(/Max-Age=0/)
  })
})
