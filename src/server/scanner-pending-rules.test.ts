import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY ??= crypto.randomBytes(32).toString('base64')
// Lets mastodonFetch use the stubbed global fetch for this URL.
process.env.ALLOW_TEST_INSTANCE = 'https://test.social'

// Answers /api/v1/instance with the given registrations, or fails.
function stubInstance(registrations: { enabled: boolean; approval_required: boolean } | 'down') {
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (registrations === 'down') throw new TypeError('fetch failed')
    return new Response(JSON.stringify({ languages: ['en'], registrations: registrations.enabled, approval_required: registrations.approval_required }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }))
}

async function load() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const db = await import('./db/index.js')
  const scanner = await import('./scanner.js')
  const instanceId = crypto.randomUUID()
  db.default.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
    .run(instanceId, 'https://test.social', 'cid', 'csecret')
  return { db, scanner, instanceId }
}

describe('applyApprovalModeDefaults', () => {
  let env: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { env = await load() })
  afterEach(() => { vi.unstubAllGlobals() })
  const apply = () => env.scanner.applyApprovalModeDefaults(env.instanceId, 'https://test.social', 'token')
  const rejectOn = () => env.db.getOrCreateScannerConfig(env.instanceId).reject_enabled

  it('turns reject on for an instance whose sign-ups need approval', async () => {
    stubInstance({ enabled: true, approval_required: true })
    await apply()
    expect(rejectOn()).toBe(true)
  })

  it.each([
    ['open', { enabled: true, approval_required: false }],
    ['closed', { enabled: false, approval_required: false }],
  ] as const)('leaves reject off when sign-ups are %s', async (_mode, registrations) => {
    stubInstance(registrations)
    await apply()
    expect(rejectOn()).toBe(false)
  })

  it('leaves a saved "off" alone', async () => {
    env.db.updateScannerConfig(env.instanceId, { reject_enabled: false })
    stubInstance({ enabled: true, approval_required: true })
    await apply()
    expect(rejectOn()).toBe(false)
  })

  it('never throws, and changes nothing, when the instance lookup fails', async () => {
    stubInstance('down')
    await expect(apply()).resolves.toBeUndefined()
    expect(rejectOn()).toBe(false)
  })
})

describe('applyPendingRulesForMode', () => {
  let env: Awaited<ReturnType<typeof load>>
  beforeEach(async () => { env = await load() })

  const turnOn = () => env.db.updateScannerConfig(env.instanceId, { reject_enabled: true, approve_enabled: true })

  it('turns approve and reject off and warns once sign-ups are open', () => {
    turnOn()
    const result = env.scanner.applyPendingRulesForMode(env.instanceId, env.db.getOrCreateScannerConfig(env.instanceId), 'open', true)
    expect(result.warning).toBe(env.scanner.PENDING_RULES_OFF_WARNING)
    expect(result.config).toMatchObject({ reject_enabled: false, approve_enabled: false })
    expect(env.db.getOrCreateScannerConfig(env.instanceId)).toMatchObject({ reject_enabled: false, approve_enabled: false })
  })

  it('only previews it on a dry run, saving nothing', () => {
    turnOn()
    const result = env.scanner.applyPendingRulesForMode(env.instanceId, env.db.getOrCreateScannerConfig(env.instanceId), 'open', false)
    expect(result.config.reject_enabled).toBe(false)
    expect(result.warning).toBeNull()
    expect(env.db.getOrCreateScannerConfig(env.instanceId).reject_enabled).toBe(true)
  })

  // Closed sign-ups still queue invitees whose invite doesn't bypass approval.
  it.each(['approval', 'closed', 'unknown'] as const)('leaves them on when the mode is %s', (mode) => {
    turnOn()
    const result = env.scanner.applyPendingRulesForMode(env.instanceId, env.db.getOrCreateScannerConfig(env.instanceId), mode, true)
    expect(result.warning).toBeNull()
    expect(env.db.getOrCreateScannerConfig(env.instanceId)).toMatchObject({ reject_enabled: true, approve_enabled: true })
  })

  it('does nothing, and no warning, when both are already off', () => {
    const result = env.scanner.applyPendingRulesForMode(env.instanceId, env.db.getOrCreateScannerConfig(env.instanceId), 'open', true)
    expect(result.warning).toBeNull()
  })
})
