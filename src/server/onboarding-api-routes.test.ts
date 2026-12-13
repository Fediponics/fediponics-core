import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'
// Lets instanceFetch fall back to the stubbed global fetch for this URL.
process.env.ALLOW_TEST_INSTANCE = 'https://example.social'

vi.mock('dns/promises', () => ({
  default: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}))

const sendOnboardingAsCaller = vi.fn()
// null: welcome posts are off, or none is switched on.
const onboardingMaxDelay = vi.fn((): number | null => 0)
vi.mock('./onboarding-scanner.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./onboarding-scanner.js')>(),
  sendOnboardingAsCaller: (...args: unknown[]) => sendOnboardingAsCaller(...args),
  onboardingMaxDelay: () => onboardingMaxDelay(),
}))

const captureException = vi.fn()
vi.mock('@sentry/node', async () => ({
  ...await vi.importActual<object>('@sentry/node'),
  captureException: (...args: unknown[]) => captureException(...args),
  withScope: (fn: (scope: { setTag: () => void }) => void) => fn({ setTag: () => {} }),
}))

// A staff token with admin:read, as Mastodon answers for it.
function staffMastodon() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const body = url.includes('verify_credentials') ? { username: 'welcome-bot', role: { permissions: '1' } } : []
    return { status: 200, ok: true, headers: { get: () => null }, json: () => Promise.resolve(body), text: () => Promise.resolve('') } as unknown as Response
  })
}

async function loadApp() {
  vi.resetModules()
  const { buildTestApp } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  const api = await import('./onboarding-api-routes.js')
  const instanceId = globalThis.crypto.randomUUID()
  db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
    .run(instanceId, 'https://example.social', 'cid', 'csec')
  const setEphemeral = (on: boolean) => {
    db.ensureScannerConfigRow(instanceId)
    db.default.prepare('UPDATE bot_scanner_config SET ephemeral_token_mode = ? WHERE instance_id = ?').run(on ? 1 : 0, instanceId)
  }
  setEphemeral(true)
  return { app: buildTestApp(), api, instanceId, setEphemeral }
}

describe('POST /onboarding/send', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => {
    env = await loadApp()
    env.api.__testing.reset()
    sendOnboardingAsCaller.mockReset()
    onboardingMaxDelay.mockReturnValue(0)
    vi.stubGlobal('fetch', staffMastodon())
  })
  afterEach(() => vi.unstubAllGlobals())

  const send = () => request(env.app).post('/onboarding/send')
    .set('Authorization', 'Bearer caller-token').set('X-Mastodon-Instance', 'https://example.social')

  it('needs a bearer token, like the bot scanner API', async () => {
    const res = await request(env.app).post('/onboarding/send').set('X-Mastodon-Instance', 'https://example.social')
    expect(res.status).toBe(400)
    expect(sendOnboardingAsCaller).not.toHaveBeenCalled()
  })

  it('answers in JSON, not an HTML page, when Mastodon sends back something unreadable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => ({
      status: 200, ok: true, headers: { get: () => null }, json: () => Promise.reject(new SyntaxError('bad json')), text: () => Promise.resolve('<html>'),
    }) as unknown as Response))
    const res = await send()
    expect(res.status).toBe(500)
    expect(res.body).toMatchObject({ error: 'Internal server error' })
  })

  it("reports a crash during the send to Sentry without the caller's token, and tells the caller nothing more", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    captureException.mockReset()
    sendOnboardingAsCaller.mockRejectedValue(new Error('request with caller-token failed'))
    const res = await send()
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Internal error while sending welcome posts' })
    const reported = captureException.mock.calls[0][0] as Error
    expect(reported.message).toBe('request with [Filtered] failed')
    expect(reported.stack).not.toContain('caller-token')
  })

  it("sends with the caller's token, never stored, and reports what went out", async () => {
    sendOnboardingAsCaller.mockResolvedValue({ ok: true, sent: 2, warnings: [] })
    const res = await send()
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, instance_url: 'https://example.social', username: 'welcome-bot', sent: 2, warnings: [] })
    const [instanceId, token] = sendOnboardingAsCaller.mock.calls[0]
    expect(instanceId).toBe(env.instanceId)
    expect(token).toMatchObject({ access_token: 'caller-token', username: 'welcome-bot' })
  })

  it("refuses while welcome posts are off, without using up the minute's call", async () => {
    onboardingMaxDelay.mockReturnValue(null)
    const off = await send()
    expect(off.status).toBe(409)
    expect(off.body.error).toMatch(/Welcome posts are off/)
    expect(sendOnboardingAsCaller).not.toHaveBeenCalled()

    onboardingMaxDelay.mockReturnValue(0)
    sendOnboardingAsCaller.mockResolvedValue({ ok: true, sent: 1, warnings: [] })
    expect((await send()).status).toBe(200)
  })

  it('refuses a Stored instance, whose chosen account already sends unattended', async () => {
    env.setEphemeral(false)
    const res = await send()
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/already send automatically/)
    expect(sendOnboardingAsCaller).not.toHaveBeenCalled()
  })

  it('allows one call a minute per instance', async () => {
    sendOnboardingAsCaller.mockResolvedValue({ ok: true, sent: 0, warnings: [] })
    expect((await send()).status).toBe(200)
    const again = await send()
    expect(again.status).toBe(429)
    expect(again.headers['retry-after']).toBeDefined()
  })

  it('needs a plan with welcome posts', async () => {
    const { setEntitlementsHook, getScannerEntitlements } = await import('./entitlements-hooks.js')
    const defaults = getScannerEntitlements(env.instanceId)
    setEntitlementsHook(() => ({ ...defaults, onboardingEnabled: false }))
    try {
      expect((await send()).status).toBe(402)
      expect(sendOnboardingAsCaller).not.toHaveBeenCalled()
    } finally {
      setEntitlementsHook(null)
    }
  })
})
