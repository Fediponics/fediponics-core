import crypto from 'crypto'

// enc:v1:<iv>:<ct>:<tag>        legacy: no key id, no context
// enc:v2:<kid>:<iv>:<ct>:<tag>  kid names the key; the context (GCM associated
//                               data) ties the value to the row it was written for
export const V1_PREFIX = 'enc:v1:'
export const V2_PREFIX = 'enc:v2:'
// The sweep's mark for a value no loaded key decrypts; the original follows
// unchanged, so stripping the prefix restores it.
export const UNREADABLE_PREFIX = 'enc:unreadable:'
const ALGORITHM = 'aes-256-gcm'
const AUTH_TAG_LENGTH = 16

interface LoadedKey { id: string; key: Buffer }

let current: LoadedKey | null = null
// Set only while rotating: decrypts what the sweep hasn't moved yet, never encrypts.
let previous: LoadedKey | null = null

/**
 * Must be called once at server startup before any DB reads/writes.
 * Reads FEDIPONICS_ENCRYPTION_KEY, and FEDIPONICS_ENCRYPTION_KEY_PREVIOUS while rotating.
 * Generate a key with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 */
export function initEncryption(): void {
  loadKeys()
  console.log(`[encryption] Loaded encryption key ${current!.id}` +
    (previous ? `, and previous key ${previous.id} for reading only` : ''))
}

function loadKeys(): void {
  current = loadKey('FEDIPONICS_ENCRYPTION_KEY')
  if (!current) {
    throw new Error(
      '[encryption] FEDIPONICS_ENCRYPTION_KEY environment variable is not set.\n' +
      'Generate a key and add it to your environment:\n' +
      '  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"'
    )
  }
  const prev = loadKey('FEDIPONICS_ENCRYPTION_KEY_PREVIOUS')
  previous = prev && prev.id !== current.id ? prev : null
}

function loadKey(envVar: string): LoadedKey | null {
  const keyB64 = process.env[envVar]
  if (!keyB64) return null
  const key = Buffer.from(keyB64, 'base64')
  if (key.byteLength !== 32) throw new Error(`[encryption] ${envVar} must be a base64-encoded 32-byte value`)
  return { id: keyId(key), key }
}

// Derived from the key, so there's nothing extra to configure. 32 bits of a
// hash reveal nothing usable about a 256-bit random key.
export function keyId(key: Buffer): string {
  return crypto.createHash('sha256').update('fediponics-encryption-key-id:').update(key).digest('hex').slice(0, 8)
}

// Tests only: many touch a hashed cache without calling initEncryption().
// Elsewhere a missing initEncryption() (and its boot canary) must fail loudly.
function requireCurrent(): LoadedKey {
  if (!current) {
    if (!process.env.VITEST) throw new Error('[encryption] Not initialized — call initEncryption() first')
    loadKeys()
  }
  return current!
}

export function loadedKeyIds(): { current: string; previous: string | null } {
  return { current: requireCurrent().id, previous: previous?.id ?? null }
}

// v1 values carry no context, so any of them would decrypt in any row. Once
// the sweep has upgraded them all, the boot canary turns this off.
let legacyAccepted = true
export function setLegacyFormatAccepted(accepted: boolean): void {
  legacyAccepted = accepted
}

export function encrypt(plaintext: string, context: string): string {
  const { id, key } = requireCurrent()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH })
  cipher.setAAD(Buffer.from(context, 'utf8'))
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${V2_PREFIX}${id}:` + [iv, encrypted, tag].map(b => b.toString('base64')).join(':')
}

// Throws when the value was encrypted for another context, i.e. copied from another row.
export function decrypt(value: string, context: string): string {
  if (value.startsWith(V2_PREFIX)) {
    const parts = value.slice(V2_PREFIX.length).split(':')
    if (parts.length !== 4) throw new Error('[encryption] Malformed ciphertext')
    const [id, ...sealed] = parts
    const key = [requireCurrent(), previous].find(k => k?.id === id)
    if (!key) throw new Error(`[encryption] Value was encrypted with key ${id}, which isn't loaded`)
    return open(key.key, sealed, context)
  }
  if (value.startsWith(UNREADABLE_PREFIX)) throw new Error('[encryption] Value was marked unreadable by the re-encryption sweep')
  if (value.startsWith(V1_PREFIX)) {
    if (!legacyAccepted) throw new Error('[encryption] Legacy (v1) values are no longer accepted')
    const parts = value.slice(V1_PREFIX.length).split(':')
    if (parts.length !== 3) throw new Error('[encryption] Malformed ciphertext')
    // v1 names no key: try each, and GCM's tag rejects the wrong one.
    const keys = [requireCurrent(), previous].filter((k): k is LoadedKey => k !== null)
    let lastError: unknown
    for (const { key } of keys) {
      try { return open(key, parts, null) } catch (err) { lastError = err }
    }
    throw lastError
  }
  return value  // plaintext — pre-migration row
}

function open(key: Buffer, [ivB64, encB64, tagB64]: string[], context: string | null): string {
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'), { authTagLength: AUTH_TAG_LENGTH })
  if (context !== null) decipher.setAAD(Buffer.from(context, 'utf8'))
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(encB64, 'base64')), decipher.final()]).toString('utf8')
}

// Counts as encrypted, so nothing re-encrypts it or exports it.
export function isEncrypted(value: string): boolean {
  return value.startsWith(V1_PREFIX) || value.startsWith(V2_PREFIX) || value.startsWith(UNREADABLE_PREFIX)
}

export function isLoadedKeyId(id: string): boolean {
  return id === requireCurrent().id || id === previous?.id
}

// Already in the current format under the current key: the sweep leaves it alone.
export function isCurrent(value: string): boolean {
  return value.startsWith(`${V2_PREFIX}${requireCurrent().id}:`)
}

// Which key a stored value needs: its key id, 'v1' for a legacy value, null for plaintext.
export function storedKeyId(value: string): string | null {
  if (value.startsWith(V2_PREFIX)) return value.slice(V2_PREFIX.length).split(':', 1)[0]
  if (value.startsWith(V1_PREFIX)) return 'v1'
  return null
}
