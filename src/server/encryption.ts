import crypto from 'crypto'

export const ENC_PREFIX = 'enc:v1:'
const ALGORITHM = 'aes-256-gcm'
const AUTH_TAG_LENGTH = 16

let _key: Buffer | null = null

/**
 * Must be called once at server startup before any DB reads/writes.
 * Reads the encryption key from the FEDIPONICS_ENCRYPTION_KEY environment variable.
 * Generate a key with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 */
export function initEncryption(): void {
  _key = loadKeyFromEnv()
  console.log('[encryption] Loaded encryption key from environment')
}

function loadKeyFromEnv(): Buffer {
  const keyB64 = process.env.FEDIPONICS_ENCRYPTION_KEY
  if (!keyB64) {
    throw new Error(
      '[encryption] FEDIPONICS_ENCRYPTION_KEY environment variable is not set.\n' +
      'Generate a key and add it to your environment:\n' +
      '  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"'
    )
  }
  const key = Buffer.from(keyB64, 'base64')
  if (key.byteLength !== 32) {
    throw new Error('[encryption] FEDIPONICS_ENCRYPTION_KEY must be a base64-encoded 32-byte value')
  }
  return key
}

// Tests only: many touch a hashed cache without calling initEncryption().
// Elsewhere a missing initEncryption() (and its boot canary) must fail loudly.
function requireKey(): Buffer {
  if (!_key) {
    if (!process.env.VITEST) throw new Error('[encryption] Not initialized — call initEncryption() first')
    _key = loadKeyFromEnv()
  }
  return _key
}

export function encrypt(plaintext: string): string {
  const key = requireKey()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH })
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return ENC_PREFIX + [iv, encrypted, tag].map(b => b.toString('base64')).join(':')
}

export function decrypt(value: string): string {
  if (!value.startsWith(ENC_PREFIX)) return value  // plaintext — pre-migration row
  const parts = value.slice(ENC_PREFIX.length).split(':')
  if (parts.length !== 3) throw new Error('[encryption] Malformed ciphertext')
  const [ivB64, encB64, tagB64] = parts
  const iv = Buffer.from(ivB64, 'base64')
  const enc = Buffer.from(encB64, 'base64')
  const tag = Buffer.from(tagB64, 'base64')
  const decipher = crypto.createDecipheriv(ALGORITHM, requireKey(), iv, { authTagLength: AUTH_TAG_LENGTH })
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(ENC_PREFIX)
}
