import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import crypto from 'node:crypto'
import type { ScanRunResult } from './scanner-types.js'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
// Real (not fake) timers are used throughout this file, matching the rest of
// the webhook fire-and-forget tests below — shrink the account_registered
// hold-off so those tests don't have to wait out a multi-second real delay.
process.env.NEW_ACCOUNT_NOTIFY_DELAY_MS = '5'

const emptyScanResult: ScanRunResult = { checked: 0, actioned: 0, dry_run: false, preview: [], ipqs_api_calls: 0, ipqs_cache_hits: 0 }

vi.mock('./scanner.js', () => ({
  startScanner: vi.fn(),
  stopScanner: vi.fn(),
  runScan: vi.fn().mockResolvedValue(undefined),
  runScanByHandles: vi.fn().mockResolvedValue(undefined),
  isScannerGloballyDisabled: vi.fn().mockReturnValue(false),
}))

vi.mock('./notifications/index.js', () => ({ notify: vi.fn() }))

async function loadApp(hooks: Parameters<typeof import('./create-app.js').createCoreApp>[0] = {}) {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const scanner = vi.mocked(await import('./scanner.js'), true)
  // The mocked module is a singleton across vi.resetModules() calls, so a
  // mockReturnValue set by an earlier test would otherwise leak forward —
  // re-arm the defaults fresh for every test.
  scanner.isScannerGloballyDisabled.mockReturnValue(false)
  scanner.runScan.mockResolvedValue(emptyScanResult)
  scanner.runScanByHandles.mockResolvedValue(emptyScanResult)
  const { createCoreApp } = await import('./create-app.js')
  const { seedSession } = await import('./test-helpers.js')
  const db = await import('./db/index.js')
  const notifications = vi.mocked(await import('./notifications/index.js'), true)
  const { setEntitlementsHook } = await import('./entitlements-hooks.js')
  const app = createCoreApp(hooks, { rateLimiting: false })
  return { app, seedSession, db, scanner, notifications, setEntitlementsHook }
}

function sign(secret: string, body: Buffer): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex')
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('POST /webhooks/:instanceId', () => {
  let env: Awaited<ReturnType<typeof loadApp>>
  let instanceId: string
  const instanceUrl = 'https://test.social'

  beforeEach(async () => {
    env = await loadApp()
    const seeded = await env.seedSession({ instanceUrl })
    instanceId = seeded.instanceId
    env.db.updateScannerConfig(instanceId, { enabled: true })
    env.db.setInstanceSetting(instanceUrl, 'webhook_secret', 'shh-secret')
  })

  it('404s on an unknown instanceId (indistinguishable from a bad signature)', async () => {
    const res = await request(env.app).post('/webhooks/abc').type('application/octet-stream').send(Buffer.from('{}'))
    expect(res.status).toBe(404)
  })

  it('resolves a legacy numeric instanceId via instance_legacy_ids (webhook back-compat)', async () => {
    // Remote Mastodon servers registered before the UUID swap still POST the old
    // numeric id; instance_legacy_ids (populated by migration 025) maps it to the
    // instance's UUID so the delivery still reaches the right instance.
    env.db.default.prepare('INSERT INTO instance_legacy_ids (old_id, new_id) VALUES (?, ?)').run(42, instanceId)
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { username: 'newbie' } }))
    const res = await request(env.app)
      .post('/webhooks/42')
      .set('x-hub-signature', sign('shh-secret', body))
      .type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    expect(env.scanner.runScanByHandles).toHaveBeenCalledWith(instanceId, ['newbie'], false, { trigger: 'webhook' })
    expect((await env.db.listWebhookDeliveries(instanceId))[0]).toMatchObject({ outcome: 'processed', via_legacy_id: true })
  })

  it('records a UUID-addressed delivery as not via a legacy id', async () => {
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { username: 'newbie' } }))
    await request(env.app)
      .post(`/webhooks/${instanceId}`)
      .set('x-hub-signature', sign('shh-secret', body))
      .type('application/octet-stream').send(body)
    expect((await env.db.listWebhookDeliveries(instanceId))[0]).toMatchObject({ outcome: 'processed', via_legacy_id: false })
  })

  it('200s and skips the scan dispatch when the scanner is not enabled for the instance', async () => {
    env.db.updateScannerConfig(instanceId, { enabled: false })
    const body = Buffer.from(JSON.stringify({ event: 'account.created' }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    expect(env.scanner.runScan).not.toHaveBeenCalled()
    expect(env.scanner.runScanByHandles).not.toHaveBeenCalled()
  })

  it('404s when no webhook_secret is configured', async () => {
    env.db.setInstanceSetting(instanceUrl, 'webhook_secret', null)
    const body = Buffer.from(JSON.stringify({ event: 'account.created' }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(404)
  })

  it('404s when the signature header is missing', async () => {
    const res = await request(env.app).post(`/webhooks/${instanceId}`).type('application/octet-stream').send(Buffer.from('{}'))
    expect(res.status).toBe(404)
  })

  it('404s when the signature does not match', async () => {
    const body = Buffer.from(JSON.stringify({ event: 'account.created' }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', 'sha256=deadbeef').type('application/octet-stream').send(body)
    expect(res.status).toBe(404)
  })

  // A numerically valid but nonexistent instanceId must be indistinguishable
  // from a real instance with a wrong signature — both should 404, so the
  // status code alone can't be used to enumerate which instance IDs exist
  // and have a webhook configured.
  it('404s identically for a nonexistent instance and for a real instance with a bad signature', async () => {
    const body = Buffer.from(JSON.stringify({ event: 'account.created' }))
    const nonexistentRes = await request(env.app).post('/webhooks/999999').set('x-hub-signature', 'sha256=deadbeef').type('application/octet-stream').send(body)
    const badSignatureRes = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', 'sha256=deadbeef').type('application/octet-stream').send(body)
    expect(nonexistentRes.status).toBe(404)
    expect(badSignatureRes.status).toBe(404)
    expect(nonexistentRes.status).toBe(badSignatureRes.status)
  })

  it('400s on a body that is not valid JSON, even with a valid signature', async () => {
    const body = Buffer.from('not json')
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(400)
  })

  it('200s and ignores events other than account.created', async () => {
    const body = Buffer.from(JSON.stringify({ event: 'account.updated' }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    expect(env.scanner.runScan).not.toHaveBeenCalled()
    expect(env.scanner.runScanByHandles).not.toHaveBeenCalled()
  })

  it('scans just the new handle when account.created includes a username', async () => {
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { username: 'newbie' } }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    expect(env.scanner.runScanByHandles).toHaveBeenCalledWith(instanceId, ['newbie'], false, { trigger: 'webhook' })
    expect(env.scanner.runScan).not.toHaveBeenCalled()
  })

  describe('account.approved', () => {
    const approved = Buffer.from(JSON.stringify({ event: 'account.approved', object: { id: '42', username: 'newbie' } }))
    const send = () => request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', approved)).type('application/octet-stream').send(approved)

    it('rescans just the approved handle when approve or reject is on', async () => {
      env.db.updateScannerConfig(instanceId, { reject_enabled: true })
      expect((await send()).status).toBe(200)
      expect(env.scanner.runScanByHandles).toHaveBeenCalledWith(instanceId, ['newbie'], false, { trigger: 'webhook' })
      expect(env.scanner.runScan).not.toHaveBeenCalled()
    })

    it('does not rescan when approve and reject are off, since account.created already scanned it', async () => {
      expect((await send()).status).toBe(200)
      expect(env.scanner.runScanByHandles).not.toHaveBeenCalled()
      expect((await env.db.listWebhookDeliveries(instanceId))[0].outcome).toBe('ignored_event')
    })

    it('logs the delivery as processed when it rescans', async () => {
      env.db.updateScannerConfig(instanceId, { approve_enabled: true })
      await send()
      expect((await env.db.listWebhookDeliveries(instanceId))[0].outcome).toBe('processed')
    })

    it('does not rescan an account the scanner itself just approved', async () => {
      env.db.updateScannerConfig(instanceId, { approve_enabled: true })
      await env.db.recordScannerAction({ instanceId, accountId: '42', action: 'approved', source: 'scanner', username: 'newbie', score: 3, notify: false })
      expect((await send()).status).toBe(200)
      expect(env.scanner.runScanByHandles).not.toHaveBeenCalled()
    })

    it('does not rescan while the scanner is off', async () => {
      env.db.updateScannerConfig(instanceId, { enabled: false, reject_enabled: true })
      expect((await send()).status).toBe(200)
      expect(env.scanner.runScanByHandles).not.toHaveBeenCalled()
    })
  })

  it('falls back to a full scan when account.created has no username', async () => {
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: {} }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    expect(env.scanner.runScan).toHaveBeenCalledWith(instanceId, false, { trigger: 'webhook' })
  })

  it('does not schedule account_registered when no channel on the instance subscribes to it', async () => {
    // Default channel from addNotificationChannel subscribes to scanner_action only.
    await env.db.addNotificationChannel(instanceId, 'slack', 'mod-log', 'https://hooks.slack.com/services/x')
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { id: 'acct-1', username: 'newbie' } }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    await new Promise(r => setTimeout(r, 20))
    expect(env.notifications.notify).not.toHaveBeenCalled()
  })

  it('fires an account_registered notify event independent of the scanner, after the hold-off delay', async () => {
    await env.db.addNotificationChannel(instanceId, 'slack', 'signups', 'https://hooks.slack.com/services/x', null, ['account_registered'])
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { id: 'acct-1', username: 'newbie' } }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    // Not sent synchronously with the response — it's held for NEW_ACCOUNT_NOTIFY_DELAY_MS first.
    expect(env.notifications.notify).not.toHaveBeenCalled()
    // Real timers, so this is a genuine 5ms wall-clock wait (see the file-level
    // comment) — under a fully parallel full-suite run the event loop can be
    // busy enough to blow past vi.waitFor's default 1000ms budget, so give it
    // more headroom. Still resolves as soon as the condition is met.
    await vi.waitFor(() => expect(env.notifications.notify).toHaveBeenCalledWith({
      kind: 'account_registered',
      instanceId,
      instanceUrl,
      accountId: 'acct-1',
      username: 'newbie',
    }), { timeout: 3000 })
  })

  it('still fires account_registered when the scanner is disabled for the instance', async () => {
    await env.db.addNotificationChannel(instanceId, 'slack', 'signups', 'https://hooks.slack.com/services/x', null, ['account_registered'])
    env.db.updateScannerConfig(instanceId, { enabled: false })
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { id: 'acct-1', username: 'newbie' } }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    await vi.waitFor(() => expect(env.notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'account_registered' })), { timeout: 3000 })
  })

  it('does not fire account_registered when the payload has no account id', async () => {
    await env.db.addNotificationChannel(instanceId, 'slack', 'signups', 'https://hooks.slack.com/services/x', null, ['account_registered'])
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { username: 'newbie' } }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    await new Promise(r => setTimeout(r, 20))
    expect(env.notifications.notify).not.toHaveBeenCalled()
  })

  it('applies a per-channel exclusion filter when the account was already actioned within the hold-off delay', async () => {
    await env.db.addNotificationChannel(instanceId, 'slack', 'signups', 'https://hooks.slack.com/services/x', null, ['account_registered'])
    await env.db.recordScannerAction({
      instanceId, accountId: 'acct-1', action: 'silenced', source: 'scanner', trigger: 'webhook',
      username: 'newbie', score: 80, notify: false,
    })
    env.notifications.notify.mockClear()
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { id: 'acct-1', username: 'newbie' } }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    // Still calls notify() — a channel subscribed to account_registered only
    // must still hear about this account — but with a filter that excludes
    // any channel also subscribed to scanner_action (which already got, or
    // will get, the more informative message for the same account).
    await vi.waitFor(() => expect(env.notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'account_registered' }),
      expect.any(Function),
    ), { timeout: 3000 })
    const filterChannel = env.notifications.notify.mock.calls[0][1] as (c: { events: string[] }) => boolean
    expect(filterChannel({ events: ['account_registered'] })).toBe(true)
    expect(filterChannel({ events: ['account_registered', 'scanner_action'] })).toBe(false)
  })

  it('skips scanning entirely when the scanner is globally disabled', async () => {
    env.scanner.isScannerGloballyDisabled.mockReturnValue(true)
    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { username: 'newbie' } }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)
    expect(env.scanner.runScanByHandles).not.toHaveBeenCalled()
    expect(env.scanner.runScan).not.toHaveBeenCalled()
  })

  it('invokes onWebhookError when the triggered scan rejects', async () => {
    const onWebhookError = vi.fn()
    env = await loadApp({ onWebhookError })
    const seeded = await env.seedSession({ instanceUrl })
    instanceId = seeded.instanceId
    env.db.updateScannerConfig(instanceId, { enabled: true })
    env.db.setInstanceSetting(instanceUrl, 'webhook_secret', 'shh-secret')
    env.scanner.runScanByHandles.mockRejectedValueOnce(new Error('scan blew up'))

    const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { username: 'newbie' } }))
    const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
    expect(res.status).toBe(200)

    await vi.waitFor(() => expect(onWebhookError).toHaveBeenCalledWith(expect.any(Error), instanceId))
  })

  describe('webhook delivery recording', () => {
    it('records a rejected delivery with outcome bad_signature, without leaking it for an unknown instance', async () => {
      const body = Buffer.from(JSON.stringify({ event: 'account.created' }))
      await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', 'sha256=deadbeef').type('application/octet-stream').send(body)
      await request(env.app).post('/webhooks/999999').set('x-hub-signature', 'sha256=deadbeef').type('application/octet-stream').send(body)

      const rows = await env.db.listWebhookDeliveries(instanceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ outcome: 'bad_signature', signature_present: true, signature_valid: false })
      expect(await env.db.listWebhookDeliveries('999999')).toEqual([])
    })

    it('does not record rejected deliveries addressed by a guessable legacy numeric id', async () => {
      env.db.default.prepare('INSERT INTO instance_legacy_ids (old_id, new_id) VALUES (?, ?)').run(7, instanceId)
      const junk = Buffer.from(JSON.stringify({ event: 'account.created' }))
      for (let i = 0; i < 3; i++) {
        await request(env.app).post('/webhooks/7').set('x-hub-signature', 'sha256=deadbeef').type('application/octet-stream').send(junk)
      }
      expect(await env.db.listWebhookDeliveries(instanceId)).toEqual([])

      // A genuine, correctly signed delivery by legacy id is still recorded.
      const body = Buffer.from(JSON.stringify({ event: 'account.updated' }))
      await request(env.app).post('/webhooks/7').set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
      expect((await env.db.listWebhookDeliveries(instanceId)).map(r => r.outcome)).toEqual(['ignored_event'])
    })

    it('records outcome missing_signature (not bad_signature) when no x-hub-signature header is sent', async () => {
      const body = Buffer.from(JSON.stringify({ event: 'account.created' }))
      await request(env.app).post(`/webhooks/${instanceId}`).type('application/octet-stream').send(body)

      const rows = await env.db.listWebhookDeliveries(instanceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ outcome: 'missing_signature', signature_present: false, signature_valid: false })
    })

    it('records outcome no_secret_configured when no webhook secret is set', async () => {
      env.db.setInstanceSetting(instanceUrl, 'webhook_secret', null)
      const body = Buffer.from(JSON.stringify({ event: 'account.created' }))
      await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', 'sha256=deadbeef').type('application/octet-stream').send(body)

      const rows = await env.db.listWebhookDeliveries(instanceId)
      expect(rows).toHaveLength(1)
      expect(rows[0].outcome).toBe('no_secret_configured')
    })

    it('records outcome invalid_json for a non-JSON body with a valid signature', async () => {
      const body = Buffer.from('not json')
      await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)

      const rows = await env.db.listWebhookDeliveries(instanceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ outcome: 'invalid_json', signature_valid: true })
    })

    it('records outcome ignored_event for a valid delivery of an unsubscribed event', async () => {
      const body = Buffer.from(JSON.stringify({ event: 'account.updated' }))
      await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)

      const rows = await env.db.listWebhookDeliveries(instanceId)
      expect(rows).toHaveLength(1)
      expect(rows[0].outcome).toBe('ignored_event')
    })

    it('records outcome processed, with event and username, for a valid account.created delivery', async () => {
      const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { username: 'newbie' } }))
      await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)

      const rows = await env.db.listWebhookDeliveries(instanceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ outcome: 'processed', event: 'account.created', username: 'newbie', signature_valid: true })
    })
  })

  describe('onboarding signup enqueue dispatch', () => {
    const fullPayload = () => ({
      event: 'account.created',
      object: { id: 'acct-1', username: 'newbie', created_at: new Date().toISOString() },
    })

    it('does not enqueue a signup when onboarding is not enabled for the instance', async () => {
      const body = Buffer.from(JSON.stringify(fullPayload()))
      const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
      expect(res.status).toBe(200)
      await new Promise((r) => setTimeout(r, 20))
      expect(env.db.getSignupQueueForInstance(instanceId)).toEqual([])
    })

    it('enqueues a signup (and skips the scan) when onboarding is enabled but the scanner is not', async () => {
      env.db.updateScannerConfig(instanceId, { enabled: false })
      await env.db.setOnboardingEnabled(instanceId, true)
      const body = Buffer.from(JSON.stringify(fullPayload()))
      const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
      expect(res.status).toBe(200)
      await vi.waitFor(() => expect(env.db.getSignupQueueForInstance(instanceId)).toHaveLength(1))
      expect(env.scanner.runScan).not.toHaveBeenCalled()
      expect(env.scanner.runScanByHandles).not.toHaveBeenCalled()
    })

    it('dispatches to both the scanner and the onboarding queue when both are enabled', async () => {
      await env.db.setOnboardingEnabled(instanceId, true)
      const body = Buffer.from(JSON.stringify(fullPayload()))
      const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
      expect(res.status).toBe(200)
      expect(env.scanner.runScanByHandles).toHaveBeenCalledWith(instanceId, ['newbie'], false, { trigger: 'webhook' })
      await vi.waitFor(() => expect(env.db.getSignupQueueForInstance(instanceId)).toHaveLength(1))
      expect(env.db.getSignupQueueForInstance(instanceId)[0]).toMatchObject({ account_id: 'acct-1', account_username: 'newbie', discovered_via: 'webhook' })
    })

    it('skips enqueueing when the payload has no username, even with onboarding enabled', async () => {
      await env.db.setOnboardingEnabled(instanceId, true)
      const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { id: 'acct-1' } }))
      const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
      expect(res.status).toBe(200)
      await new Promise((r) => setTimeout(r, 20))
      expect(env.db.getSignupQueueForInstance(instanceId)).toEqual([])
    })

    it('skips enqueueing when the scanner is globally disabled, even with onboarding enabled', async () => {
      await env.db.setOnboardingEnabled(instanceId, true)
      env.scanner.isScannerGloballyDisabled.mockReturnValue(true)
      const body = Buffer.from(JSON.stringify(fullPayload()))
      const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
      expect(res.status).toBe(200)
      await new Promise((r) => setTimeout(r, 20))
      expect(env.db.getSignupQueueForInstance(instanceId)).toEqual([])
    })

    it('skips enqueueing when onboarding is enabled but the caller\'s plan does not include it', async () => {
      await env.db.setOnboardingEnabled(instanceId, true)
      env.setEntitlementsHook(() => ({
        scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: false,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }))
      const body = Buffer.from(JSON.stringify(fullPayload()))
      const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
      expect(res.status).toBe(200)
      await new Promise((r) => setTimeout(r, 20))
      expect(env.db.getSignupQueueForInstance(instanceId)).toEqual([])
    })
  })

  describe('scanner webhook entitlement gate', () => {
    it('does not trigger a scan when the caller\'s plan does not include webhook-driven scanning', async () => {
      env.setEntitlementsHook(() => ({
        scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: false, customListsEnabled: true, onboardingEnabled: true,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }))
      const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { username: 'newbie' } }))
      const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
      expect(res.status).toBe(200)
      await new Promise((r) => setTimeout(r, 20))
      expect(env.scanner.runScanByHandles).not.toHaveBeenCalled()
      expect(env.scanner.runScan).not.toHaveBeenCalled()
    })

    it('still triggers a scan when webhookScanningEnabled is true', async () => {
      env.setEntitlementsHook(() => ({
        scanIntervalFloorMinutes: 1, actionLogRetentionDays: null, webhookScanningEnabled: true, customListsEnabled: true, onboardingEnabled: true,
          externalScanApiEnabled: true, scheduledScanningEnabled: true, notificationsEnabled: true, timelineScanEnabled: true,
      }))
      const body = Buffer.from(JSON.stringify({ event: 'account.created', object: { username: 'newbie' } }))
      const res = await request(env.app).post(`/webhooks/${instanceId}`).set('x-hub-signature', sign('shh-secret', body)).type('application/octet-stream').send(body)
      expect(res.status).toBe(200)
      expect(env.scanner.runScanByHandles).toHaveBeenCalledWith(instanceId, ['newbie'], false, { trigger: 'webhook' })
    })
  })
})

describe('GET /health', () => {
  it('returns ok', async () => {
    const env = await loadApp()
    const res = await request(env.app).get('/health')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ status: 'ok' })
    expect(typeof res.body.startedAt).toBe('string')
  })
})

describe('GET /ready', () => {
  it('returns ok with a working db', async () => {
    const env = await loadApp()
    const res = await request(env.app).get('/ready')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok', db: 'ok' })
  })

  it('returns 503 when the db check throws', async () => {
    const env = await loadApp()
    const dbClient = (await import('./db/client.js')).default
    const spy = vi.spyOn(dbClient, 'prepare').mockImplementation(() => { throw new Error('db is gone') })
    const res = await request(env.app).get('/ready')
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ status: 'error', db: 'error' })
    spy.mockRestore()
  })
})

describe('final error handler', () => {
  it('returns JSON 500 for an API-path route that throws', async () => {
    const { Router } = await import('express')
    const boom = Router()
    boom.get('/boom', () => { throw new Error('kaboom') })
    const env = await loadApp({ apiRouters: [boom] })
    const { cookie } = await env.seedSession()

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(env.app).get('/api/boom').set('Cookie', cookie)
    consoleSpy.mockRestore()

    expect(res.status).toBe(500)
    expect(res.body.error).toBe('Internal server error')
  })

  it('returns an HTML 500 page for a non-API route that throws', async () => {
    const boom = () => { throw new Error('kaboom') }
    const env = await loadApp({ preAuthMounts: [{ path: '/boom', handler: boom }] })

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(env.app).get('/boom')
    consoleSpy.mockRestore()

    expect(res.status).toBe(500)
    expect(res.headers['content-type']).toMatch(/html/)
    expect(res.text).toContain('Something went wrong')
    // The error message is escaped into the dev-mode stack trace, not left as raw HTML.
    expect(res.text).toContain('kaboom')
  })

  it("allows the 500 page's inline style by hash, without 'unsafe-inline'", async () => {
    const boom = () => { throw new Error('kaboom') }
    const env = await loadApp({ preAuthMounts: [{ path: '/boom', handler: boom }] })

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(env.app).get('/boom')
    consoleSpy.mockRestore()

    const css = /<style>([\s\S]*?)<\/style>/.exec(res.text)![1]
    const hash = crypto.createHash('sha256').update(css).digest('base64')
    const styleSrc = /style-src ([^;]*)/.exec(res.headers['content-security-policy'])![1]
    expect(styleSrc).toBe(`'self' 'sha256-${hash}'`)
  })

  it('only sends frame-src when a hook supplies origins', async () => {
    const bare = await loadApp()
    expect((await request(bare.app).get('/health')).headers['content-security-policy']).not.toContain('frame-src')

    const env = await loadApp({ frameSrc: ['https://video.example'] })
    const csp = (await request(env.app).get('/health')).headers['content-security-policy']
    expect(/frame-src ([^;]*)/.exec(csp)![1]).toBe("'self' https://video.example")
  })
})

describe('reconcileSingleInstance', () => {
  const originalDomain = process.env.INSTANCE_DOMAIN

  afterEach(() => {
    if (originalDomain === undefined) delete process.env.INSTANCE_DOMAIN
    else process.env.INSTANCE_DOMAIN = originalDomain
  })

  it('does nothing in multi-tenant mode', async () => {
    const { reconcileSingleInstance } = await import('./create-app.js')
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    reconcileSingleInstance(true)
    expect(exitSpy).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it('does nothing when INSTANCE_DOMAIN is not yet configured', async () => {
    delete process.env.INSTANCE_DOMAIN
    const { reconcileSingleInstance } = await import('./create-app.js')
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    reconcileSingleInstance(false)
    expect(exitSpy).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it('does nothing when every stored instance matches INSTANCE_DOMAIN', async () => {
    process.env.DB_PATH = ':memory:'
    vi.resetModules()
    process.env.INSTANCE_DOMAIN = 'test.social'
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)').run('https://test.social', 'cid', 'csec')
    const { reconcileSingleInstance } = await import('./create-app.js')
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    reconcileSingleInstance(false)
    expect(exitSpy).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it('exits when the database holds an instance for a different domain', async () => {
    process.env.DB_PATH = ':memory:'
    vi.resetModules()
    process.env.INSTANCE_DOMAIN = 'test.social'
    const rawDb = (await import('./db/index.js')).default
    rawDb.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)').run('https://someone-else.social', 'cid', 'csec')
    const { reconcileSingleInstance } = await import('./create-app.js')
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    reconcileSingleInstance(false)
    expect(exitSpy).toHaveBeenCalledWith(1)
    consoleSpy.mockRestore()
    exitSpy.mockRestore()
  })
})

describe('initializeEncryptionAtBoot', () => {
  const originalKey = process.env.FEDIPONICS_ENCRYPTION_KEY

  afterEach(() => {
    if (originalKey === undefined) delete process.env.FEDIPONICS_ENCRYPTION_KEY
    else process.env.FEDIPONICS_ENCRYPTION_KEY = originalKey
  })

  it('awaits resolveEncryptionKey before initEncryption, then clears the env var', async () => {
    process.env.DB_PATH = ':memory:'
    vi.resetModules()
    const { initializeEncryptionAtBoot } = await import('./create-app.js')
    const key = crypto.randomBytes(32).toString('base64')
    const resolveEncryptionKey = vi.fn(async () => {
      process.env.FEDIPONICS_ENCRYPTION_KEY = key
    })
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

    await initializeEncryptionAtBoot(resolveEncryptionKey)

    expect(resolveEncryptionKey).toHaveBeenCalled()
    expect(exitSpy).not.toHaveBeenCalled()
    // initEncryption() already loaded the key into its own module state by
    // the time the hook resolves; deleting it afterward is the point.
    expect(process.env.FEDIPONICS_ENCRYPTION_KEY).toBeUndefined()
    exitSpy.mockRestore()
  })

  it('exits without ever calling initEncryption when resolveEncryptionKey rejects', async () => {
    process.env.DB_PATH = ':memory:'
    vi.resetModules()
    delete process.env.FEDIPONICS_ENCRYPTION_KEY
    const { initializeEncryptionAtBoot } = await import('./create-app.js')
    const resolveEncryptionKey = vi.fn(async () => {
      throw new Error('kms unreachable')
    })
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await initializeEncryptionAtBoot(resolveEncryptionKey)

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.env.FEDIPONICS_ENCRYPTION_KEY).toBeUndefined()
    consoleSpy.mockRestore()
    exitSpy.mockRestore()
  })

  it('exits when the resolved key fails to decrypt existing data (wrong key)', async () => {
    process.env.DB_PATH = ':memory:'
    vi.resetModules()
    const rightKey = crypto.randomBytes(32).toString('base64')
    process.env.FEDIPONICS_ENCRYPTION_KEY = rightKey
    const { initEncryption, encrypt } = await import('./encryption.js')
    initEncryption()
    const rawDb = (await import('./db/index.js')).default
    const instanceId = globalThis.crypto.randomUUID()
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'https://test.social', 'cid', 'csec')
    const { tokenContext } = await import('./db/encryption-contexts.js')
    const tokenId = globalThis.crypto.randomUUID()
    rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
      .run(tokenId, instanceId, encrypt('super-secret-token', tokenContext(tokenId)), 'Bearer', 'read')

    const { initializeEncryptionAtBoot } = await import('./create-app.js')
    const wrongKey = crypto.randomBytes(32).toString('base64')
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await initializeEncryptionAtBoot(async () => {
      process.env.FEDIPONICS_ENCRYPTION_KEY = wrongKey
    })

    expect(exitSpy).toHaveBeenCalledWith(1)
    consoleSpy.mockRestore()
    exitSpy.mockRestore()
  })

  it('catches a wrong key via instances.client_secret when no token row exists yet', async () => {
    process.env.DB_PATH = ':memory:'
    vi.resetModules()
    const rightKey = crypto.randomBytes(32).toString('base64')
    process.env.FEDIPONICS_ENCRYPTION_KEY = rightKey
    const { initEncryption, encrypt } = await import('./encryption.js')
    initEncryption()
    const rawDb = (await import('./db/index.js')).default
    // No token row — e.g. onboarding started but no OAuth login completed yet.
    const { instanceAppSecretContext } = await import('./db/encryption-contexts.js')
    const instanceId = globalThis.crypto.randomUUID()
    rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'https://test.social', 'cid', encrypt('csec', instanceAppSecretContext(instanceId)))

    const { initializeEncryptionAtBoot } = await import('./create-app.js')
    const wrongKey = crypto.randomBytes(32).toString('base64')
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await initializeEncryptionAtBoot(async () => {
      process.env.FEDIPONICS_ENCRYPTION_KEY = wrongKey
    })

    expect(exitSpy).toHaveBeenCalledWith(1)
    consoleSpy.mockRestore()
    exitSpy.mockRestore()
  })

  it('catches a wrong key via an encrypted HMAC secret when no other encrypted row exists', async () => {
    process.env.DB_PATH = ':memory:'
    vi.resetModules()
    process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
    const { initEncryption, encrypt } = await import('./encryption.js')
    initEncryption()
    const { setAppSetting } = await import('./db/index.js')
    const { appSettingContext } = await import('./db/encryption-contexts.js')
    setAppSetting('ipqs_cache_key_secret', encrypt('ab'.repeat(32), appSettingContext('ipqs_cache_key_secret')))

    const { initializeEncryptionAtBoot } = await import('./create-app.js')
    const wrongKey = crypto.randomBytes(32).toString('base64')
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await initializeEncryptionAtBoot(async () => {
      process.env.FEDIPONICS_ENCRYPTION_KEY = wrongKey
    })

    expect(exitSpy).toHaveBeenCalledWith(1)
    consoleSpy.mockRestore()
    exitSpy.mockRestore()
  })

  it('skips the canary and does not exit when no encrypted row exists yet (fresh install)', async () => {
    process.env.DB_PATH = ':memory:'
    vi.resetModules()
    const { initializeEncryptionAtBoot } = await import('./create-app.js')
    process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

    await initializeEncryptionAtBoot(undefined)

    expect(exitSpy).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })
})
