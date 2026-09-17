import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

async function getDb() {
  vi.resetModules()
  const { initEncryption } = await import('../encryption.js')
  initEncryption()
  return import('./index.js')
}

describe('webhook deliveries', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    instanceId = globalThis.crypto.randomUUID()
    db.default.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://a.test', 'cid', 'csec')
  })

  it('records a delivery and lists it back newest-first', async () => {
    await db.recordWebhookDelivery(instanceId, {
      event: 'account.created', username: 'alice', signaturePresent: true, signatureValid: true, outcome: 'processed',
    })
    await db.recordWebhookDelivery(instanceId, {
      event: null, username: null, signaturePresent: true, signatureValid: false, outcome: 'bad_signature',
    })
    const rows = await db.listWebhookDeliveries(instanceId)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ outcome: 'bad_signature', signature_valid: false })
    expect(rows[1]).toMatchObject({ outcome: 'processed', username: 'alice', signature_valid: true })
  })

  it('scopes deliveries per instance', async () => {
    const other = globalThis.crypto.randomUUID()
    db.default.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(other, 'https://b.test', 'cid', 'csec')

    await db.recordWebhookDelivery(instanceId, {
      event: 'account.created', username: null, signaturePresent: true, signatureValid: true, outcome: 'processed',
    })
    expect(await db.listWebhookDeliveries(other)).toEqual([])
    expect(await db.listWebhookDeliveries(instanceId)).toHaveLength(1)
  })

  it('caps stored deliveries per instance at 5, dropping the oldest', async () => {
    for (let i = 0; i < 10; i++) {
      await db.recordWebhookDelivery(instanceId, {
        event: 'account.created', username: `user${i}`, signaturePresent: true, signatureValid: true, outcome: 'processed',
      })
    }
    const rows = await db.listWebhookDeliveries(instanceId, 100)
    expect(rows).toHaveLength(5)
    expect(rows[0].username).toBe('user9')
    expect(rows[4].username).toBe('user5')
  })

  it('respects the limit parameter', async () => {
    for (let i = 0; i < 5; i++) {
      await db.recordWebhookDelivery(instanceId, {
        event: 'account.created', username: `user${i}`, signaturePresent: true, signatureValid: true, outcome: 'processed',
      })
    }
    expect(await db.listWebhookDeliveries(instanceId, 2)).toHaveLength(2)
  })
})
