import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

process.env.DB_PATH = ':memory:'
// Lets instanceFetch fall back to the stubbed global fetch for this URL.
process.env.ALLOW_TEST_INSTANCE = 'https://example.social'

const TOKEN = 'secret-admin-token-123'

const h = vi.hoisted(() => ({
  lookup: vi.fn(async (_host: string) => [{ address: '93.184.216.34', family: 4 }]),
  runScan: vi.fn(),
  getScannerState: vi.fn(() => ({ isScanning: false })),
  captureException: vi.fn(),
}))
vi.mock('dns/promises', () => ({ default: { lookup: h.lookup }, lookup: h.lookup }))
vi.mock('./scanner.js', async () => ({
  ...await vi.importActual<object>('./scanner.js'),
  runScan: h.runScan,
  getScannerState: h.getScannerState,
}))
vi.mock('@sentry/node', async () => ({
  ...await vi.importActual<object>('@sentry/node'),
  captureException: h.captureException,
  withScope: (fn: (scope: { setTag: () => void }) => void) => fn({ setTag: () => {} }),
}))

function stubMastodon() {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const body = url.includes('verify_credentials') ? { username: 'admin', role: { permissions: '1' } } : []
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => body, text: async () => '' } as unknown as Response
  }))
}

async function loadApp() {
  vi.resetModules()
  const { buildTestApp } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  const botScanner = await import('./bot-scanner-routes.js')
  botScanner.__testing.reset()
  const instanceId = globalThis.crypto.randomUUID()
  db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
    .run(instanceId, 'https://example.social', 'cid', 'csec')
  return { app: buildTestApp(), botScanner, instanceId }
}

const run = (app: Parameters<typeof request>[0], instance = 'https://example.social', body: object = {}) =>
  request(app).post('/bot-scanner/run').set('Authorization', `Bearer ${TOKEN}`).set('X-Mastodon-Instance', instance).send(body)

describe('POST /bot-scanner/run — edge cases', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => {
    env = await loadApp()
    stubMastodon()
    h.runScan.mockReset().mockResolvedValue({ checked: 0, actioned: 0, dry_run: false, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 })
    h.getScannerState.mockReset().mockReturnValue({ isScanning: false })
    h.captureException.mockReset()
    h.lookup.mockReset().mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
  })
  afterEach(() => vi.unstubAllGlobals())

  it('refuses a hostname that resolves to a private address, without sending it the token', async () => {
    h.lookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }])
    const res = await run(env.app, 'https://internal.example')
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Invalid X-Mastodon-Instance header')
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
  })

  it('refuses a second scan while one is running, without starting another', async () => {
    h.getScannerState.mockReturnValue({ isScanning: true })
    const res = await run(env.app)
    expect(res.status).toBe(409)
    expect(h.runScan).not.toHaveBeenCalled()
  })

  it('scans with the caller\'s token, as a dry run only for a literal true', async () => {
    await run(env.app, undefined, { dry_run: 'true' })
    expect(h.runScan).toHaveBeenLastCalledWith(env.instanceId, false, expect.objectContaining({ tokenOverride: expect.objectContaining({ access_token: TOKEN }), trigger: 'api' }))
    env.botScanner.__testing.reset()
    await run(env.app, undefined, { dry_run: true })
    expect(h.runScan).toHaveBeenLastCalledWith(env.instanceId, true, expect.anything())
  })

  it('keeps the caller\'s token out of the response, the log and Sentry when the scan blows up', async () => {
    const boom = new Error(`request failed with Authorization: Bearer ${TOKEN}`)
    h.runScan.mockRejectedValue(boom)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await run(env.app)

      expect(res.status).toBe(500)
      expect(res.body).toEqual({ error: 'Internal error during scan' })
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain(TOKEN)
      expect(h.captureException).toHaveBeenCalledTimes(1)
      const sent = h.captureException.mock.calls[0][0] as Error
      expect(sent.message).toBe('request failed with Authorization: Bearer [Filtered]')
      expect(sent.stack ?? '').not.toContain(TOKEN)
    } finally {
      consoleError.mockRestore()
    }
  })
})

describe('per-instance rate-limit memory', () => {
  it('stays bounded, dropping the least recently used instance when full', async () => {
    const { __testing } = await import('./bot-scanner-routes.js')
    __testing.reset()
    for (let i = 0; i < 10_000; i++) __testing.note(`i${i}`)
    __testing.note('i0') // touched again, so no longer the oldest
    __testing.note('newcomer')
    expect(__testing.check('i1')).toBeNull() // evicted
    expect(__testing.check('i0')).not.toBeNull()
    expect(__testing.check('newcomer')).not.toBeNull()
  })
})
