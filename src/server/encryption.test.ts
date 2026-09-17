import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { initEncryption, encrypt, decrypt, isEncrypted, ENC_PREFIX } from './encryption.js'

// A fixed 32-byte base64 key — valid but never used outside tests.
const TEST_KEY = Buffer.alloc(32, 0xab).toString('base64')

describe('encryption', () => {
  beforeAll(() => {
    process.env.FEDIPONICS_ENCRYPTION_KEY = TEST_KEY
    initEncryption()
  })

  describe('isEncrypted', () => {
    it('returns true for enc:v1: prefixed values', () => {
      expect(isEncrypted('enc:v1:abc:def:ghi')).toBe(true)
    })
    it('returns false for plaintext', () => {
      expect(isEncrypted('plaintext')).toBe(false)
    })
    it('returns false for empty string', () => {
      expect(isEncrypted('')).toBe(false)
    })
  })

  describe('encrypt', () => {
    it('produces a value with the ENC_PREFIX', () => {
      expect(encrypt('hello').startsWith(ENC_PREFIX)).toBe(true)
    })
    it('produces different ciphertexts for the same input (random IV)', () => {
      expect(encrypt('same')).not.toBe(encrypt('same'))
    })
  })

  describe('decrypt', () => {
    it('round-trips plaintext through encrypt/decrypt', () => {
      expect(decrypt(encrypt('hello world'))).toBe('hello world')
    })
    it('round-trips empty string', () => {
      expect(decrypt(encrypt(''))).toBe('')
    })
    it('round-trips unicode and emoji', () => {
      const text = '日本語テスト 🎉'
      expect(decrypt(encrypt(text))).toBe(text)
    })
    it('passes through pre-migration plaintext (no prefix)', () => {
      expect(decrypt('some-legacy-value')).toBe('some-legacy-value')
    })
    it('throws on malformed ciphertext (wrong part count)', () => {
      expect(() => decrypt('enc:v1:onlytwo:parts')).toThrow('Malformed ciphertext')
    })
  })

  describe('initEncryption', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
      // Re-initialize with the valid test key so later tests still have a working _key.
      process.env.FEDIPONICS_ENCRYPTION_KEY = TEST_KEY
      initEncryption()
    })

    it('throws if FEDIPONICS_ENCRYPTION_KEY is missing', () => {
      vi.stubEnv('FEDIPONICS_ENCRYPTION_KEY', undefined as unknown as string)
      expect(() => initEncryption()).toThrow('FEDIPONICS_ENCRYPTION_KEY')
    })
    it('throws if the key is not 32 bytes', () => {
      vi.stubEnv('FEDIPONICS_ENCRYPTION_KEY', Buffer.alloc(16).toString('base64'))
      expect(() => initEncryption()).toThrow('32-byte')
    })
  })
})
