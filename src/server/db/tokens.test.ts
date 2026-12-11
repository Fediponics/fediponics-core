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
    // Simulate the preferred token being signed out
    db.signOutToken(preferred)

    const token = db.getLatestTokenForInstance(instanceId)
    expect(token!.username).toBe('bob')
  })

  // Onboarding's settings store whatever token id they're sent, so this fallback is what
  // keeps another instance's credentials from ever being used here.
  it("never resolves to another instance's token, whichever feature pinned it", async () => {
    const raw = db.default
    raw.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)')
      .run('own-tok', instanceId, 'own-access', 'Bearer', 'read', 'own')
    const otherInstance = db.newId()
    raw.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(otherInstance, 'https://victim.social', 'cid', 'csec')
    raw.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)')
      .run('their-tok', otherInstance, 'their-access', 'Bearer', 'read write admin:write', 'victim-admin')

    expect(db.resolvePreferredOrLatestToken(instanceId, 'their-tok')).toMatchObject({ id: 'own-tok', access_token: 'own-access' })
    await db.setOnboardingPreferredToken(instanceId, 'their-tok')
    expect(await db.getOnboardingToken(instanceId)).toMatchObject({ id: 'own-tok', instance_id: instanceId })
    db.setScannerPreferredToken(instanceId, 'their-tok')
    expect(db.getLatestTokenForInstance(instanceId)).toMatchObject({ id: 'own-tok', instance_id: instanceId })
    // With no token of its own, it has none at all rather than borrowing one.
    raw.prepare("DELETE FROM tokens WHERE id = 'own-tok'").run()
    expect(db.resolvePreferredOrLatestToken(instanceId, 'their-tok')).toBeNull()
  })

  it('passes over a token whose credential was erased, and returns none when every one was', () => {
    const raw = db.default
    const insert = raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    const erased = db.newId()
    const usable = db.newId()
    insert.run(usable, instanceId, 'tok-usable', 'Bearer', 'read', 'alice', 1000)
    insert.run(erased, instanceId, 'tok-erased', 'Bearer', 'read', 'bob', 2000)
    db.setScannerPreferredToken(instanceId, erased)
    // What clearStoredCredential leaves behind: the row, with an empty credential.
    const erase = raw.prepare("UPDATE tokens SET access_token = '' WHERE id = ?")
    erase.run(erased)
    expect(db.getLatestTokenForInstance(instanceId)!.username).toBe('alice')

    erase.run(usable)
    expect(db.getLatestTokenForInstance(instanceId)).toBeNull()
  })

  it('skips a token that cannot be decrypted instead of failing the whole instance', () => {
    const raw = db.default
    const insert = raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    const good = db.newId()
    const broken = db.newId()
    insert.run(good, instanceId, 'tok-good', 'Bearer', 'read', 'alice', 1000)
    // Newest, and carries the encryption prefix without being valid ciphertext.
    insert.run(broken, instanceId, 'enc:v1:garbage', 'Bearer', 'read', 'bob', 2000)

    expect(db.getLatestTokenForInstance(instanceId)!.username).toBe('alice')
    expect(db.getTokensForInstance(instanceId).map(t => t.username)).toEqual(['alice'])
  })

  it('does not count or clear an erased token as an orphan, so its link to the user survives', () => {
    const raw = db.default
    const insert = raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    const erased = db.newId()
    const leaked = db.newId()
    insert.run(erased, instanceId, 'tok-erased', 'Bearer', 'read', 'alice', 1000)
    insert.run(leaked, instanceId, 'tok-leaked', 'Bearer', 'read', 'bob', 2000)
    // What clearStoredCredential leaves behind: the row, with an empty credential.
    raw.prepare("UPDATE tokens SET access_token = '' WHERE id = ?").run(erased)

    // Neither has a session; only the one still holding a credential is an orphan.
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(1)
    expect(db.clearOrphanTokensForInstance(instanceId)).toBe(1)
    expect(raw.prepare('SELECT id FROM tokens WHERE instance_id = ?').all(instanceId)).toEqual([{ id: erased }])
  })

  it('protects and offers the token actually in use, not an erased one', () => {
    const raw = db.default
    const insert = raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    const erasedNewest = db.newId()
    const inUse = db.newId()
    insert.run(inUse, instanceId, 'tok-b', 'Bearer', 'read', 'bob', 1000)
    insert.run(erasedNewest, instanceId, '', 'Bearer', 'read', 'alice', 2000)
    db.updateScannerConfig(instanceId, { enabled: true })

    // The scanner runs on bob's token, so that is the one sign-out must keep.
    expect(db.getLatestTokenForInstance(instanceId)!.id).toBe(inUse)
    expect(db.isTokenInUseByAnyFeature(instanceId, inUse)).toBe(true)
    expect(db.isTokenInUseByAnyFeature(instanceId, erasedNewest)).toBe(false)
    expect(db.getTokensForInstance(instanceId).map(t => t.username)).toEqual(['bob'])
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

describe('signOutToken / downgradeToken clear onboarding_config too', () => {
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

  it('signOutToken does not throw a FK violation when the token is pinned for onboarding, and clears the pin', async () => {
    expect(() => db.signOutToken(tokenId)).not.toThrow()
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
  })

  it('downgradeToken clears the onboarding pin so sending falls back to another token', async () => {
    db.downgradeToken(tokenId)
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
  })
})

describe('storedTokenSql', () => {
  it('builds the check for the known aliases and refuses anything else', async () => {
    const db = await getDb()
    expect(db.storedTokenSql()).toBe("tokens.access_token != ''")
    expect(db.storedTokenSql('t')).toBe("t.access_token != ''")
    expect(() => db.storedTokenSql("t; DROP TABLE tokens; --" as 't')).toThrow('Unexpected tokens alias')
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
})

describe('signOutToken / downgradeToken clear all pinned-token tables at once', () => {
  it('clears the scanner and onboarding pins together when the same token is pinned in both', async () => {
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

    expect(() => db.signOutToken(tokenId)).not.toThrow()
    expect(db.getScannerPreferredTokenId(instanceId)).toBeNull()
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
  })
})

describe('disconnectToken', () => {
  async function setup() {
    const db = await getDb()
    const raw = db.default
    const instanceId = db.newId()
    raw.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(instanceId, 'https://disconnect.social', 'cid', 'csec')
    const addUser = (role: string) => {
      const appUserId = db.newId()
      raw.prepare('INSERT INTO app_users (id) VALUES (?)').run(appUserId)
      raw.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(appUserId, role)
      const tokenId = db.newId()
      raw.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, app_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(tokenId, instanceId, 'tok', 'Bearer', 'admin:read admin:write', `u-${tokenId}`, appUserId)
      return { appUserId, tokenId }
    }
    const credentials = () => raw.prepare('SELECT client_id FROM instances WHERE id = ?').get(instanceId) as { client_id: string }
    const role = (appUserId: string) => raw.prepare('SELECT 1 FROM app_user_roles WHERE app_user_id = ?').get(appUserId)
    return { db, raw, instanceId, addUser, credentials, role }
  }

  it('removes the token and its scanner pin, but keeps the instance registration while someone else is signed in', async () => {
    const { db, raw, instanceId, addUser, credentials, role } = await setup()
    const leaving = addUser('user')
    addUser('user')
    db.setScannerPreferredToken(instanceId, leaving.tokenId)

    db.disconnectToken(leaving.tokenId)

    expect(raw.prepare('SELECT 1 FROM tokens WHERE id = ?').get(leaving.tokenId)).toBeUndefined()
    expect(db.getScannerPreferredTokenId(instanceId)).toBeNull()
    expect(role(leaving.appUserId)).toBeUndefined()
    expect(credentials().client_id).toBe('cid')
  })

  it('clears the instance registration once the last person is gone, and keeps a role the user holds through another token', async () => {
    const { db, raw, instanceId, addUser, credentials, role } = await setup()
    const last = addUser('admin')
    const otherInstance = db.newId()
    raw.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(otherInstance, 'https://other.social', 'cid', 'csec')
    raw.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, app_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(db.newId(), otherInstance, 'tok', 'Bearer', 'read', 'same-person', last.appUserId)

    // Both instances once re-registered, so each keeps a previous OAuth app.
    raw.prepare("UPDATE instances SET prev_client_id = 'old-cid', prev_client_secret = 'old-secret'").run()

    db.disconnectToken(last.tokenId)

    expect(credentials().client_id).toBe('')
    const prev = (id: string) => raw.prepare('SELECT prev_client_id, prev_client_secret FROM instances WHERE id = ?').get(id)
    // No app secret of any kind is kept for an instance nobody is signed in to.
    expect(prev(instanceId)).toEqual({ prev_client_id: null, prev_client_secret: null })
    // The other instance still has the user's token, so keeps its own.
    expect(prev(otherInstance)).toEqual({ prev_client_id: 'old-cid', prev_client_secret: 'old-secret' })
    expect(role(last.appUserId)).toBeDefined()
  })

  it('clears the registration when only signed-out people remain, but keeps the role a signed-out row holds', async () => {
    const { db, addUser, credentials, role } = await setup()
    const signedOut = addUser('admin')
    db.signOutToken(signedOut.tokenId)
    const last = addUser('user')
    // The same person, signed out here but still holding the role through this row.
    const raw = db.default
    raw.prepare('UPDATE tokens SET app_user_id = ? WHERE id = ?').run(signedOut.appUserId, last.tokenId)

    db.disconnectToken(last.tokenId)

    expect(credentials().client_id).toBe('')
    expect(role(signedOut.appUserId)).toBeDefined()
    expect(raw.prepare('SELECT 1 FROM tokens WHERE id = ?').get(signedOut.tokenId)).toBeDefined()
  })

  it('does nothing for a token that is already gone', async () => {
    const { db } = await setup()
    expect(() => db.disconnectToken('missing')).not.toThrow()
  })
})
