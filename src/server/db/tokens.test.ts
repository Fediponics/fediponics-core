import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('getLatestTokenForInstance', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    const raw = db.default
    instanceId = db.newId()
    raw.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://tok.social', 'cid', 'csec')
  })

  it('returns null when no tokens exist for the instance', () => {
    expect(db.getLatestTokenForInstance(instanceId)).toBeNull()
  })

  it('returns the only token when one exists and no preference is set', () => {
    const raw = db.default
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok1', 'Bearer', 'read', 'alice')

    const token = db.getLatestTokenForInstance(instanceId)
    expect(token).not.toBeNull()
    expect(token!.username).toBe('alice')
  })

  it('returns the most recently created token when no preference is set', async () => {
    const raw = db.default
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok-old', 'Bearer', 'read', 'alice', 1000)
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok-new', 'Bearer', 'read', 'bob', 2000)

    const token = db.getLatestTokenForInstance(instanceId)
    expect(token!.username).toBe('bob')
  })

  it('returns the preferred token when one is pinned', async () => {
    const raw = db.default
    const id1 = db.newId()
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id1, instanceId, 'tok-first', 'Bearer', 'read', 'alice', 1000)
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok-second', 'Bearer', 'read', 'bob', 2000)

    // Pin alice (the older token)
    db.setScannerPreferredToken(instanceId, id1)

    const token = db.getLatestTokenForInstance(instanceId)
    expect(token!.username).toBe('alice')
  })

  it('falls back to the most recent token when the preferred token has been deleted', async () => {
    const raw = db.default
    const preferred = db.newId()
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(preferred, instanceId, 'tok-preferred', 'Bearer', 'read', 'alice', 1000)
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok-latest', 'Bearer', 'read', 'bob', 2000)

    db.setScannerPreferredToken(instanceId, preferred)
    // Simulate the preferred token being deleted (e.g., via logout)
    db.deleteToken(preferred)

    const token = db.getLatestTokenForInstance(instanceId)
    expect(token!.username).toBe('bob')
  })

  it('decrypts access_token (returns raw string for unencrypted test rows)', () => {
    const raw = db.default
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'plaintext-access-token', 'Bearer', 'read')

    const token = db.getLatestTokenForInstance(instanceId)
    expect(token!.access_token).toBe('plaintext-access-token')
  })
})

describe('getTokensForInstance', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    const raw = db.default
    instanceId = db.newId()
    raw.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://list.social', 'cid', 'csec')
  })

  it('returns an empty array when no tokens exist', () => {
    expect(db.getTokensForInstance(instanceId)).toEqual([])
  })

  it('returns summary rows in descending created_at order (newest first)', () => {
    const raw = db.default
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok-a', 'Bearer', 'read', 'alice', 1000)
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok-b', 'Bearer', 'read', 'bob', 3000)
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok-c', 'Bearer', 'read', 'carol', 2000)

    const list = db.getTokensForInstance(instanceId)
    expect(list.map(t => t.username)).toEqual(['bob', 'carol', 'alice'])
  })

  it('does not expose access_token in the summary rows', () => {
    const raw = db.default
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'secret-value', 'Bearer', 'read')

    const list = db.getTokensForInstance(instanceId)
    expect(list[0]).not.toHaveProperty('access_token')
  })

  it('only returns tokens for the given instance', () => {
    const raw = db.default
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok-mine', 'Bearer', 'read', 'alice')

    const other = db.newId()
    raw.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(other, 'https://other.social', 'cid2', 'csec2')
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), other, 'tok-theirs', 'Bearer', 'read', 'bob')

    expect(db.getTokensForInstance(instanceId).map(t => t.username)).toEqual(['alice'])
    expect(db.getTokensForInstance(other).map(t => t.username)).toEqual(['bob'])
  })
})

describe('deleteToken / downgradeToken clear onboarding_config too', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string
  let tokenId: string

  beforeEach(async () => {
    db = await getDb()
    const raw = db.default
    instanceId = db.newId()
    raw.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://onboarding-token.social', 'cid', 'csec')
    tokenId = db.newId()
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(tokenId, instanceId, 'tok', 'Bearer', 'read write:statuses', 'onboarding-bot')
    await db.setOnboardingPreferredToken(instanceId, tokenId)
  })

  it('deleteToken does not throw a FK violation when the token is pinned for onboarding, and clears the pin', async () => {
    expect(() => db.deleteToken(tokenId)).not.toThrow()
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
  })

  it('downgradeToken clears the onboarding pin so sending falls back to another token', async () => {
    db.downgradeToken(tokenId)
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
  })
})

describe('deleteToken / downgradeToken clear iftas_instance_config too', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string
  let tokenId: string

  beforeEach(async () => {
    db = await getDb()
    const raw = db.default
    instanceId = db.newId()
    raw.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://iftas-token.social', 'cid', 'csec')
    tokenId = db.newId()
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(tokenId, instanceId, 'tok', 'Bearer', 'admin:read admin:write', 'iftas-bot')
    db.setIftasPreferredToken(instanceId, tokenId)
  })

  it('deleteToken does not throw a FK violation when the token is pinned for IFTAS, and clears the pin', () => {
    expect(() => db.deleteToken(tokenId)).not.toThrow()
    expect(db.getIftasPreferredTokenId(instanceId)).toBeNull()
  })

  it('downgradeToken clears the IFTAS pin so sync falls back to another token', () => {
    db.downgradeToken(tokenId)
    expect(db.getIftasPreferredTokenId(instanceId)).toBeNull()
  })
})

describe('isTokenInUseByAnyFeature', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string
  let tokenId: string

  beforeEach(async () => {
    db = await getDb()
    const raw = db.default
    instanceId = db.newId()
    raw.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://in-use-check.social', 'cid', 'csec')
    tokenId = db.newId()
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(tokenId, instanceId, 'tok', 'Bearer', 'admin:read admin:write', 'someone')
  })

  it('returns false for an unpinned token when nothing is enabled (safe to delete)', () => {
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(false)
  })

  it('returns true for an explicitly pinned token even if the feature is disabled', () => {
    db.setScannerPreferredToken(instanceId, tokenId)
    expect(db.getOrCreateScannerConfig(instanceId).enabled).toBe(false)
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(true)
  })

  it('returns true when pinned for onboarding even if onboarding is disabled', async () => {
    await db.setOnboardingPreferredToken(instanceId, tokenId)
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(true)
  })

  it('returns true when pinned for IFTAS even with no enabled subscription', () => {
    db.setIftasPreferredToken(instanceId, tokenId)
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(true)
  })

  it('returns false again once an explicit pin is cleared and nothing else is enabled', () => {
    db.setScannerPreferredToken(instanceId, tokenId)
    db.setScannerPreferredToken(instanceId, null)
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(false)
  })

  it('returns true when the scanner is enabled and this token is the unpinned "latest" fallback', () => {
    db.updateScannerConfig(instanceId, { enabled: true })
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(true)
  })

  it('returns false when the scanner is enabled but a DIFFERENT token is pinned as preferred', () => {
    const otherToken = db.newId()
    db.default.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(otherToken, instanceId, 'tok2', 'Bearer', 'admin:read admin:write', 'other')
    db.setScannerPreferredToken(instanceId, otherToken)
    db.updateScannerConfig(instanceId, { enabled: true })

    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(false)
  })

  it('returns true when onboarding is enabled and this token is the unpinned "latest" fallback', async () => {
    await db.setOnboardingEnabled(instanceId, true)
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(true)
  })

  it('returns true when IFTAS has an enabled subscription and this token is the unpinned "latest" fallback', () => {
    db.setIftasSubscription(instanceId, 'some-list', { enabled: true, autoApply: false })
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(true)
  })

  it('returns false when IFTAS has only a disabled subscription', () => {
    db.setIftasSubscription(instanceId, 'some-list', { enabled: false, autoApply: false })
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(false)
  })
})

describe('deleteToken / downgradeToken clear all pinned-token tables at once', () => {
  it('clears the scanner, onboarding, and IFTAS pins together when the same token is pinned in all three', async () => {
    const db = await getDb()
    const raw = db.default
    const instanceId = db.newId()
    raw.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://all-pins.social', 'cid', 'csec')
    const tokenId = db.newId()
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(tokenId, instanceId, 'tok', 'Bearer', 'admin:read admin:write', 'shared-bot')
    db.setScannerPreferredToken(instanceId, tokenId)
    await db.setOnboardingPreferredToken(instanceId, tokenId)
    db.setIftasPreferredToken(instanceId, tokenId)

    expect(() => db.deleteToken(tokenId)).not.toThrow()
    expect(db.getScannerPreferredTokenId(instanceId)).toBeNull()
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
    expect(db.getIftasPreferredTokenId(instanceId)).toBeNull()
  })
})
