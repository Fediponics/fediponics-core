import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function loadModule() {
  vi.resetModules()
  await import('./index.js')
  const { createHmacHasher } = await import('./hmac-secret.js')
  const db = await import('./index.js')
  return { createHmacHasher, getAppSetting: db.getAppSetting, rawDb: db.default }
}

describe('createHmacHasher', () => {
  let createHmacHasher: Awaited<ReturnType<typeof loadModule>>['createHmacHasher']
  let getAppSetting: Awaited<ReturnType<typeof loadModule>>['getAppSetting']
  let rawDb: Awaited<ReturnType<typeof loadModule>>['rawDb']

  beforeEach(async () => {
    const m = await loadModule()
    createHmacHasher = m.createHmacHasher
    getAppSetting = m.getAppSetting
    rawDb = m.rawDb
  })

  it('returns a 64-character lowercase hex string', () => {
    const hash = createHmacHasher('test_key_hex')
    expect(hash('hello')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('is deterministic: same input produces same output', () => {
    const hash = createHmacHasher('test_key_det')
    expect(hash('hello')).toBe(hash('hello'))
  })

  it('produces different HMACs for different input values', () => {
    const hash = createHmacHasher('test_key_diff')
    expect(hash('hello')).not.toBe(hash('world'))
  })

  it('generates and persists the secret in app_settings on first call', () => {
    const hash = createHmacHasher('my_secret_key')
    hash('trigger')
    const stored = getAppSetting('my_secret_key')
    expect(stored).toBeTruthy()
    expect(typeof stored).toBe('string')
    expect(stored!.length).toBe(64) // 32 bytes → 64 hex chars
  })

  it('uses the cached secret and does not re-read the DB after first call', () => {
    const hash = createHmacHasher('cache_test_key')
    const firstResult = hash('value')
    // Delete the stored key from DB to prove the second call uses in-closure cache
    rawDb.prepare("DELETE FROM app_settings WHERE key = 'cache_test_key'").run()
    const secondResult = hash('value')
    expect(secondResult).toBe(firstResult)
    // The key is gone from DB but the hasher still produces the same result
    expect(getAppSetting('cache_test_key')).toBeNull()
  })

  it('two independent hashers with the same setting key produce the same HMACs', () => {
    const hash1 = createHmacHasher('shared_key')
    hash1('seed') // first hasher generates and caches the secret
    // Second hasher starts with null cache but reads the same secret from DB
    const hash2 = createHmacHasher('shared_key')
    expect(hash2('value')).toBe(hash1('value'))
  })

  it('two hashers with different setting keys produce different HMACs for the same input', () => {
    const hash1 = createHmacHasher('key_a')
    const hash2 = createHmacHasher('key_b')
    expect(hash1('same')).not.toBe(hash2('same'))
  })
})
