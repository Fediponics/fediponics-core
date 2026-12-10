import crypto from 'node:crypto'
import { describe, it, expect, afterEach, vi } from 'vitest'

const KEY_A = Buffer.alloc(32, 0xab).toString('base64')
const KEY_B = Buffer.alloc(32, 0xcd).toString('base64')

// A fresh module with these keys loaded, as a boot with this env would have.
async function load(current: string, previous?: string) {
  vi.resetModules()
  vi.stubEnv('FEDIPONICS_ENCRYPTION_KEY', current)
  vi.stubEnv('FEDIPONICS_ENCRYPTION_KEY_PREVIOUS', previous ?? '')
  const mod = await import('./encryption.js')
  mod.initEncryption()
  return mod
}

// A value as the v1 format stored it: no key id, no context.
function legacyV1(plaintext: string, keyB64: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64'), iv)
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return 'enc:v1:' + [iv, enc, cipher.getAuthTag()].map(b => b.toString('base64')).join(':')
}

afterEach(() => vi.unstubAllEnvs())

describe('encryption', () => {
  it('writes v2 values naming the current key, with a fresh IV each time', async () => {
    const m = await load(KEY_A)
    const value = m.encrypt('hello', 'ctx')
    expect(value.startsWith(`enc:v2:${m.keyId(Buffer.from(KEY_A, 'base64'))}:`)).toBe(true)
    expect(m.encrypt('same', 'ctx')).not.toBe(m.encrypt('same', 'ctx'))
  })

  it('round-trips plaintext, empty strings and unicode under the same context', async () => {
    const m = await load(KEY_A)
    for (const text of ['hello world', '', '日本語テスト 🎉']) {
      expect(m.decrypt(m.encrypt(text, 'tokens.access_token:t1'), 'tokens.access_token:t1')).toBe(text)
    }
  })

  it('refuses a value moved to another row or column', async () => {
    const m = await load(KEY_A)
    const value = m.encrypt('admin-token', 'tokens.access_token:admin')
    expect(() => m.decrypt(value, 'tokens.access_token:attacker')).toThrow()
    expect(() => m.decrypt(value, 'instances.client_secret:admin')).toThrow()
  })

  it('passes through pre-encryption plaintext, and rejects malformed ciphertext', async () => {
    const m = await load(KEY_A)
    expect(m.decrypt('some-legacy-value', 'ctx')).toBe('some-legacy-value')
    expect(() => m.decrypt('enc:v1:onlytwo:parts', 'ctx')).toThrow('Malformed ciphertext')
    expect(() => m.decrypt('enc:v2:kid:only:three', 'ctx')).toThrow('Malformed ciphertext')
  })

  it('reads legacy v1 values, whatever the context, until v1 is retired', async () => {
    const m = await load(KEY_A)
    const legacy = legacyV1('old-token', KEY_A)
    expect(m.decrypt(legacy, 'any-context')).toBe('old-token')
    m.setLegacyFormatAccepted(false)
    expect(() => m.decrypt(legacy, 'any-context')).toThrow('no longer accepted')
  })

  it('refuses a value marked unreadable, and counts it as encrypted so nothing re-encrypts or exports it', async () => {
    const m = await load(KEY_A)
    const marked = m.UNREADABLE_PREFIX + m.encrypt('x', 'ctx')
    expect(() => m.decrypt(marked, 'ctx')).toThrow('marked unreadable')
    expect(m.isEncrypted(marked)).toBe(true)
    expect(m.storedKeyId(marked)).toBeNull()
  })

  describe('while rotating', () => {
    it('reads values under the previous key, v1 and v2, but writes only with the current one', async () => {
      const old = await load(KEY_A)
      const underOld = old.encrypt('secret', 'ctx')
      const m = await load(KEY_B, KEY_A)
      expect(m.decrypt(underOld, 'ctx')).toBe('secret')
      expect(m.decrypt(legacyV1('older', KEY_A), 'ctx')).toBe('older')
      expect(m.isCurrent(underOld)).toBe(false)
      expect(m.isCurrent(m.encrypt('secret', 'ctx'))).toBe(true)
      expect(m.loadedKeyIds()).toEqual({ current: m.keyId(Buffer.from(KEY_B, 'base64')), previous: m.keyId(Buffer.from(KEY_A, 'base64')) })
    })

    it('names the missing key when the previous key was retired too early', async () => {
      const old = await load(KEY_A)
      const underOld = old.encrypt('secret', 'ctx')
      const m = await load(KEY_B)
      expect(() => m.decrypt(underOld, 'ctx')).toThrow(`encrypted with key ${m.keyId(Buffer.from(KEY_A, 'base64'))}, which isn't loaded`)
    })

    it('ignores a previous key that is the current one', async () => {
      const m = await load(KEY_A, KEY_A)
      expect(m.loadedKeyIds().previous).toBeNull()
    })
  })

  it('tells stored formats apart', async () => {
    const m = await load(KEY_A)
    const v2 = m.encrypt('x', 'ctx')
    expect(m.storedKeyId(v2)).toBe(m.keyId(Buffer.from(KEY_A, 'base64')))
    expect(m.storedKeyId(legacyV1('x', KEY_A))).toBe('v1')
    expect(m.storedKeyId('plain')).toBeNull()
    expect(m.isEncrypted(v2)).toBe(true)
    expect(m.isEncrypted(legacyV1('x', KEY_A))).toBe(true)
    expect(m.isEncrypted('plaintext')).toBe(false)
    expect(m.isEncrypted('')).toBe(false)
  })

  describe('initEncryption', () => {
    it('throws if FEDIPONICS_ENCRYPTION_KEY is missing', async () => {
      await expect(load('')).rejects.toThrow('FEDIPONICS_ENCRYPTION_KEY')
    })
    it('throws if a key is not 32 bytes', async () => {
      await expect(load(Buffer.alloc(16).toString('base64'))).rejects.toThrow('32-byte')
      await expect(load(KEY_A, Buffer.alloc(16).toString('base64'))).rejects.toThrow('FEDIPONICS_ENCRYPTION_KEY_PREVIOUS must be')
    })
  })
})
