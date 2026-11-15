import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// Each run returns one scored account; the tests check which routes remember it.
const result = (dryRun: boolean) => ({
  checked: 1, actioned: 0, dry_run: dryRun, ipqs_api_calls: 0, ipqs_cache_hits: 0,
  preview: [{ account_id: 'acct1', score: 50, raw_score: 50, reasons: ['Bio added within 1 min (+10)'] }],
})

vi.mock('./scanner.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./scanner.js')>(),
  getScannerState: () => ({ isScanning: false, isDryRunning: false, lastRunAt: null }),
  runScan: vi.fn(async (_id: string, dryRun: boolean) => result(dryRun)),
  runScanByHandles: vi.fn(async () => result(true)),
  runScanForAccountId: vi.fn(async () => result(true)),
}))

async function loadApp() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const { buildTestApp, seedSession } = await import('./test-helpers.js')
  const { getDryRunScore } = await import('./dry-run-scores.js')
  const { cookie, instanceId } = await seedSession()
  return { app: buildTestApp(), cookie, remembered: (ref: string) => getDryRunScore(instanceId, ref, 'acct1') }
}

describe('scanner routes remember dry-run scores for the action log', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  beforeEach(async () => { env = await loadApp() })

  const post = (path: string, body: object = {}) =>
    request(env.app).post(path).set('Cookie', env.cookie).set('x-requested-with', 'test').send(body)

  it.each([
    ['/api/scanner/run?dry_run=true', {}],
    ['/api/scanner/preview', {}],
    ['/api/scanner/run-handles', { handles: ['someone'] }],
    ['/api/scanner/run-account/acct1', {}],
  ])('%s', async (path, body) => {
    const res = await post(path, body)
    expect(res.status).toBe(200)
    expect(env.remembered(res.body.scores_ref)?.reasons).toEqual(['Bio added within 1 min (+10)'])
  })

  it('not a real run, whose results offer no actions', async () => {
    const res = await post('/api/scanner/run')
    expect(res.status).toBe(200)
    expect(res.body.scores_ref).toBeUndefined()
  })
})
