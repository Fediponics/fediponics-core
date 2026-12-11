import crypto from 'node:crypto'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

const KEY_A = Buffer.alloc(32, 0x11).toString('base64')
const KEY_B = Buffer.alloc(32, 0x22).toString('base64')

// A value as the v1 format stored it: no key id, no context.
function legacyV1(plaintext: string, keyB64: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64'), iv)
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return 'enc:v1:' + [iv, enc, cipher.getAuthTag()].map(b => b.toString('base64')).join(':')
}

async function loadModule() {
  vi.resetModules()
  vi.stubEnv('FEDIPONICS_ENCRYPTION_KEY', KEY_A)
  vi.stubEnv('FEDIPONICS_ENCRYPTION_KEY_PREVIOUS', '')
  const enc = await import('../encryption.js')
  enc.initEncryption()
  const db = await import('./index.js')
  const { createHmacHasher } = await import('./hmac-secret.js')
  return { enc, db, rawDb: db.default, createHmacHasher }
}

describe('key rotation', () => {
  let m: Awaited<ReturnType<typeof loadModule>>
  beforeEach(async () => {
    m = await loadModule()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  // A restart with these keys: same database, keys reloaded from the env.
  function reboot(current: string, previous = '') {
    vi.stubEnv('FEDIPONICS_ENCRYPTION_KEY', current)
    vi.stubEnv('FEDIPONICS_ENCRYPTION_KEY_PREVIOUS', previous)
    m.enc.initEncryption()
  }

  // Every encrypted column, written through the app's own functions, plus one legacy v1 token.
  async function seedEverything() {
    const url = 'https://rotate.social'
    const instance = m.db.insertInstance(url, 'cid-1', 'app-secret-1', 'read')
    m.db.updateInstanceCredentials(instance.id, 'cid-2', 'app-secret-2', 'read')
    const appUserId = await m.db.createAppUser()
    const tokenId = await m.db.upsertToken(instance.id, 'alice', 'alice-token', 'Bearer', 'read', null, null, appUserId)
    const legacyId = crypto.randomUUID()
    m.rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
      .run(legacyId, instance.id, legacyV1('legacy-token', KEY_A), 'Bearer', 'read')
    m.db.setInstanceSetting(url, 'ipqs_api_key', 'ipqs-key')
    const channel = await m.db.addNotificationChannel(instance.id, 'matrix', 'mods', 'https://matrix.example/hook', { room: '!r:example', token: 'syt_secret' })
    const hash = m.createHmacHasher('rotation_test_secret')('value')
    return { url, instanceId: instance.id, tokenId, legacyId, channelId: channel.id, hash }
  }

  // Everything still reads back through the app's own functions.
  async function expectAllReadable(s: Awaited<ReturnType<typeof seedEverything>>) {
    const instance = m.db.getInstanceById(s.instanceId)!
    expect(instance.client_secret).toBe('app-secret-2')
    expect(instance.prev_client_secret).toBe('app-secret-1')
    const token = (id: string) => (m.rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').get(id) as { access_token: string }).access_token
    expect(m.db.readCredential(token(s.tokenId), s.tokenId)).toBe('alice-token')
    expect(m.db.readCredential(token(s.legacyId), s.legacyId)).toBe('legacy-token')
    expect(m.db.getInstanceSetting(s.url, 'ipqs_api_key')).toBe('ipqs-key')
    const channel = (await m.db.getNotificationChannel(s.channelId, s.instanceId))!
    expect(channel.webhook_url).toBe('https://matrix.example/hook')
    expect(channel.config).toEqual({ room: '!r:example', token: 'syt_secret' })
    // A fresh hasher reads the stored secret back to the same hash.
    expect(m.createHmacHasher('rotation_test_secret')('value')).toBe(s.hash)
  }

  const allStored = () => [
    ...m.rawDb.prepare("SELECT access_token AS v FROM tokens WHERE access_token != ''").pluck().all(),
    ...m.rawDb.prepare('SELECT client_secret AS v FROM instances').pluck().all(),
    ...m.rawDb.prepare('SELECT prev_client_secret AS v FROM instances WHERE prev_client_secret IS NOT NULL').pluck().all(),
    ...m.rawDb.prepare("SELECT value AS v FROM instance_settings WHERE value LIKE 'enc:%'").pluck().all(),
    ...m.rawDb.prepare('SELECT webhook_url AS v FROM notification_channels').pluck().all(),
    ...m.rawDb.prepare('SELECT config AS v FROM notification_channels').pluck().all(),
    ...m.rawDb.prepare("SELECT value AS v FROM app_settings WHERE value LIKE 'enc:%'").pluck().all(),
  ] as string[]

  it('upgrades legacy v1 values in place, with no key change', async () => {
    const s = await seedEverything()
    m.db.verifyEncryptionKeyAgainstExistingData()
    m.db.reencryptWithCurrentKey()
    expect(allStored()).toHaveLength(8)
    expect(allStored().every(v => m.enc.isCurrent(v))).toBe(true)
    await expectAllReadable(s)
  })

  it('moves every encrypted column to a new key, then runs without the old one', async () => {
    const s = await seedEverything()
    const oldKeyId = m.enc.loadedKeyIds().current

    reboot(KEY_B, KEY_A)
    m.db.verifyEncryptionKeyAgainstExistingData()
    m.db.reencryptWithCurrentKey()
    expect(allStored().every(v => m.enc.isCurrent(v))).toBe(true)
    expect(allStored().some(v => v.includes(oldKeyId))).toBe(false)
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('FEDIPONICS_ENCRYPTION_KEY_PREVIOUS'))

    reboot(KEY_B)
    expect(() => m.db.verifyEncryptionKeyAgainstExistingData()).not.toThrow()
    await expectAllReadable(s)
  })

  it('is idempotent: a second sweep changes nothing', async () => {
    await seedEverything()
    m.db.reencryptWithCurrentKey()
    const before = allStored()
    m.db.reencryptWithCurrentKey()
    expect(allStored()).toEqual(before)
  })

  it('refuses to boot when the previous key is retired before the sweep ran', async () => {
    await seedEverything()
    reboot(KEY_B)
    expect(() => m.db.verifyEncryptionKeyAgainstExistingData()).toThrow(/Refusing to start/)
  })

  it('refuses to boot with the wrong key', async () => {
    await seedEverything()
    m.db.reencryptWithCurrentKey()
    reboot(KEY_B)
    expect(() => m.db.verifyEncryptionKeyAgainstExistingData()).toThrow(/Refusing to start/)
  })

  // v1 tokens, which name no key, so the canary has to try decrypting them.
  // The instance's own secret is sealed with the loaded key, so only the v1 check can refuse.
  function seedLegacyOnly(...keys: string[]) {
    const instance = m.db.insertInstance('https://legacy.social', 'cid', 'app-secret', 'read')
    for (const [i, key] of keys.entries()) {
      m.rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), instance.id, legacyV1(`legacy-${i}`, key), 'Bearer', 'read')
    }
  }

  it('refuses to boot when no legacy (v1) value decrypts with the loaded keys', () => {
    seedLegacyOnly(KEY_B, KEY_B)
    expect(() => m.db.verifyEncryptionKeyAgainstExistingData()).toThrow(/None of the 2 legacy \(v1\) values decrypt.*Refusing to start/)
  })

  it('boots when at least one legacy value decrypts, leaving the rest for the sweep to mark', () => {
    seedLegacyOnly(KEY_B, KEY_A)
    expect(() => m.db.verifyEncryptionKeyAgainstExistingData()).not.toThrow()
  })

  it('passes on a fresh install with nothing encrypted', () => {
    expect(() => m.db.verifyEncryptionKeyAgainstExistingData()).not.toThrow()
  })

  it("won't read a token copied into another account's row", async () => {
    const s = await seedEverything()
    const appUserId = await m.db.createAppUser()
    const bobId = await m.db.upsertToken(s.instanceId, 'bob', 'bob-token', 'Bearer', 'read', null, null, appUserId)
    const alices = m.rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(s.tokenId) as string
    m.rawDb.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run(alices, bobId)
    expect(m.db.readCredential(alices, bobId)).toBeNull()
    // The sweep leaves the moved value alone rather than sealing it to the wrong row.
    m.db.reencryptWithCurrentKey()
    expect(m.rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(bobId)).toBe(alices)
  })

  const storedToken = (id: string) => m.rawDb.prepare('SELECT access_token FROM tokens WHERE id = ?').pluck().get(id) as string
  const anotherToken = async (instanceId: string, username: string) =>
    m.db.upsertToken(instanceId, username, `${username}-token`, 'Bearer', 'read', null, null, await m.db.createAppUser())

  it('marks an unreadable legacy value instead of letting it block the next boot', async () => {
    const s = await seedEverything()
    const junkId = await anotherToken(s.instanceId, 'junk')
    m.rawDb.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run(legacyV1('lost', KEY_B), junkId)
    m.db.verifyEncryptionKeyAgainstExistingData()
    m.db.reencryptWithCurrentKey()
    expect(storedToken(junkId).startsWith('enc:unreadable:enc:v1:')).toBe(true)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('1 value(s) could not be decrypted'))

    reboot(KEY_A)
    expect(() => m.db.verifyEncryptionKeyAgainstExistingData()).not.toThrow()
    expect(m.db.readCredential(storedToken(junkId), junkId)).toBeNull()
    await expectAllReadable(s)
  })

  it('says the previous key is still needed only when it is, and junk under it never blocks retiring it', async () => {
    const s = await seedEverything()
    m.db.reencryptWithCurrentKey()
    // Junk under key A: another row's token, sealed to that row.
    const junkId = await anotherToken(s.instanceId, 'junk')
    m.rawDb.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run(storedToken(s.tokenId), junkId)

    reboot(KEY_B, KEY_A)
    m.db.verifyEncryptionKeyAgainstExistingData()
    m.db.reencryptWithCurrentKey()
    expect(storedToken(junkId).startsWith('enc:unreadable:')).toBe(true)
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('can now be removed'))

    reboot(KEY_B)
    expect(() => m.db.verifyEncryptionKeyAgainstExistingData()).not.toThrow()
    await expectAllReadable(s)
  })

  it('refuses v1 once upgraded, so an old v1 token planted in another row is never re-sealed to it', async () => {
    const s = await seedEverything()
    m.db.verifyEncryptionKeyAgainstExistingData()
    m.db.reencryptWithCurrentKey()
    const attackerId = await anotherToken(s.instanceId, 'attacker')
    m.rawDb.prepare('UPDATE tokens SET access_token = ? WHERE id = ?').run(legacyV1('victim-token', KEY_A), attackerId)
    expect(m.db.readCredential(storedToken(attackerId), attackerId)).toBeNull()

    // A restart: a fresh process accepts v1 until the canary reads the retirement from the database.
    reboot(KEY_A)
    m.enc.setLegacyFormatAccepted(true)
    m.db.verifyEncryptionKeyAgainstExistingData()
    m.db.reencryptWithCurrentKey()
    expect(storedToken(attackerId).startsWith('enc:unreadable:')).toBe(true)
    expect(m.db.readCredential(storedToken(attackerId), attackerId)).toBeNull()
  })

  it('leaves plaintext that merely starts with enc: alone', () => {
    m.db.setAppSetting('some_label', 'enc:not-a-ciphertext')
    m.db.verifyEncryptionKeyAgainstExistingData()
    m.db.reencryptWithCurrentKey()
    expect(m.db.getAppSetting('some_label')).toBe('enc:not-a-ciphertext')
  })

  it("won't use one instance's API key under another instance", async () => {
    const s = await seedEverything()
    m.db.insertInstance('https://other.social', 'cid', 'secret', 'read')
    const stored = m.rawDb.prepare("SELECT value FROM instance_settings WHERE instance_url = ? AND key = 'ipqs_api_key'").pluck().get(s.url) as string
    m.rawDb.prepare("INSERT INTO instance_settings (instance_url, key, value) VALUES ('https://other.social', 'ipqs_api_key', ?)").run(stored)
    expect(() => m.db.getInstanceSetting('https://other.social', 'ipqs_api_key')).toThrow()
  })
})
