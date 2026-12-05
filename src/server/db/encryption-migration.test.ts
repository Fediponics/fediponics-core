import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// A value as the v1 format stored it, before key ids and contexts.
function legacyV1(plaintext: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(process.env.FEDIPONICS_ENCRYPTION_KEY!, 'base64'), iv)
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return 'enc:v1:' + [iv, enc, cipher.getAuthTag()].map(b => b.toString('base64')).join(':')
}

async function loadModule() {
  vi.resetModules()
  const { initEncryption, encrypt, isEncrypted } = await import('../encryption.js')
  initEncryption()
  const db = await import('./index.js')
  const { migrateEncryptAtRest } = await import('./encryption-migration.js')
  const contexts = await import('./encryption-contexts.js')
  return { db, migrateEncryptAtRest, encrypt, isEncrypted, contexts, rawDb: db.default }
}

describe('migrateEncryptAtRest', () => {
  let mod: Awaited<ReturnType<typeof loadModule>>

  beforeEach(async () => { mod = await loadModule() })

  function insertInstance(url = 'https://test.social', clientSecret = 'plain-client-secret') {
    return (() => { const __iid = globalThis.crypto.randomUUID(); mod.rawDb.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)').run(__iid, url, 'cid', clientSecret); return __iid })()
  }

  it('stores an erased credential as the plain marker, converting the old encrypted form, and leaves it plain', () => {
    const instanceId = insertInstance()
    const insert = mod.rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
    const legacy = globalThis.crypto.randomUUID()
    const plain = globalThis.crypto.randomUUID()
    const live = globalThis.crypto.randomUUID()
    insert.run(legacy, instanceId, legacyV1(''), 'Bearer', 'read')
    insert.run(plain, instanceId, '', 'Bearer', 'read')
    insert.run(live, instanceId, mod.encrypt('a-token', mod.contexts.tokenContext(live)), 'Bearer', 'read')

    mod.migrateEncryptAtRest()
    mod.migrateEncryptAtRest()

    const stored = (id: string) => (mod.rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').get(id) as { access_token: string }).access_token
    expect(stored(legacy)).toBe('')
    expect(stored(plain)).toBe('')
    expect(mod.db.readCredential(stored(live), live)).toBe('a-token')
    // Erased rows are skipped without decrypting: only the live token is usable.
    expect(mod.db.getTokensForInstance(instanceId).map(t => t.id)).toEqual([live])
    expect(mod.db.countOrphanTokensForInstance(instanceId)).toBe(1)
  })

  it('encrypts plaintext access_token values in the tokens table', () => {
    const instanceId = insertInstance()
    mod.rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)').run(globalThis.crypto.randomUUID(), instanceId, 'plaintext-token', 'Bearer', 'read')

    mod.migrateEncryptAtRest()

    const { access_token } = mod.rawDb.prepare('SELECT access_token FROM tokens LIMIT 1').get() as { access_token: string }
    expect(mod.isEncrypted(access_token)).toBe(true)
  })

  it('encrypts plaintext client_secret values in the instances table', () => {
    insertInstance('https://migrate.social', 'plaintext-client-secret')

    mod.migrateEncryptAtRest()

    const { client_secret } = mod.rawDb.prepare('SELECT client_secret FROM instances LIMIT 1').get() as { client_secret: string }
    expect(mod.isEncrypted(client_secret)).toBe(true)
  })

  it('encrypts plaintext webhook_secret in instance_settings', () => {
    const instanceUrl = 'https://webhook.social'
    insertInstance(instanceUrl)
    mod.rawDb.prepare(
      'INSERT INTO instance_settings (instance_url, key, value) VALUES (?, ?, ?)'
    ).run(instanceUrl, 'webhook_secret', 'plaintext-webhook-secret')

    mod.migrateEncryptAtRest()

    const { value } = mod.rawDb.prepare('SELECT value FROM instance_settings WHERE key = ?').get('webhook_secret') as { value: string }
    expect(mod.isEncrypted(value)).toBe(true)
  })

  it('encrypts plaintext sensitive instance_settings values', () => {
    const instanceUrl = 'https://settings.social'
    insertInstance(instanceUrl)
    mod.rawDb.prepare(
      'INSERT INTO instance_settings (instance_url, key, value) VALUES (?, ?, ?)'
    ).run(instanceUrl, 'ipqs_api_key', 'plaintext-api-key')

    mod.migrateEncryptAtRest()

    const { value } = mod.rawDb.prepare('SELECT value FROM instance_settings WHERE key = ?').get('ipqs_api_key') as { value: string }
    expect(mod.isEncrypted(value)).toBe(true)
  })

  it('skips access_token values that are already encrypted', () => {
    const instanceId = insertInstance()
    const tokenId = globalThis.crypto.randomUUID()
    const alreadyEncrypted = mod.encrypt('already-encrypted-value', mod.contexts.tokenContext(tokenId))
    mod.rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)').run(tokenId, instanceId, alreadyEncrypted, 'Bearer', 'read')

    mod.migrateEncryptAtRest()

    const { access_token } = mod.rawDb.prepare('SELECT access_token FROM tokens LIMIT 1').get() as { access_token: string }
    // Value should remain unchanged (not double-encrypted)
    expect(access_token).toBe(alreadyEncrypted)
  })

  it('skips webhook_secret entries that are already encrypted', () => {
    const instanceUrl = 'https://webhook-already-encrypted.social'
    insertInstance(instanceUrl)
    const alreadyEncrypted = mod.encrypt('webhook-secret', mod.contexts.instanceSettingContext('webhook_secret', instanceUrl))
    mod.rawDb.prepare(
      'INSERT INTO instance_settings (instance_url, key, value) VALUES (?, ?, ?)'
    ).run(instanceUrl, 'webhook_secret', alreadyEncrypted)

    mod.migrateEncryptAtRest()

    const { value } = mod.rawDb.prepare('SELECT value FROM instance_settings WHERE key = ?').get('webhook_secret') as { value: string }
    expect(value).toBe(alreadyEncrypted)
  })

  it('does nothing when no webhook_secret is set', () => {
    insertInstance()

    expect(() => mod.migrateEncryptAtRest()).not.toThrow()
    const row = mod.rawDb.prepare("SELECT value FROM instance_settings WHERE key = 'webhook_secret'").get()
    expect(row).toBeUndefined()
  })
})
