import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('getScannerToken', () => {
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
    expect(db.getScannerToken(instanceId)).toBeNull()
  })

  it('returns null with tokens stored but none chosen, rather than the newest', () => {
    const raw = db.default
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(db.newId(), instanceId, 'tok1', 'Bearer', 'read', 'alice')

    expect(db.getScannerToken(instanceId)).toBeNull()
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

    const token = db.getScannerToken(instanceId)
    expect(token!.username).toBe('alice')
  })

  it('returns null once the chosen token is signed out, rather than another token', async () => {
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

    expect(db.getScannerToken(instanceId)).toBeNull()
  })

  it("never resolves to another instance's token, whichever feature pinned it", async () => {
    const raw = db.default
    raw.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)')
      .run('own-tok', instanceId, 'own-access', 'Bearer', 'read', 'own')
    const otherInstance = db.newId()
    raw.prepare('INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)')
      .run(otherInstance, 'https://victim.social', 'cid', 'csec')
    raw.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)')
      .run('their-tok', otherInstance, 'their-access', 'Bearer', 'read write admin:write', 'victim-admin')

    expect(db.isUsableToken(instanceId, 'their-tok')).toBe(false)
    expect(db.resolvePinnedToken(instanceId, 'their-tok')).toBeNull()
    await db.setOnboardingPreferredToken(instanceId, 'their-tok')
    expect(await db.getOnboardingToken(instanceId)).toBeNull()
    db.setScannerPreferredToken(instanceId, 'their-tok')
    expect(db.getScannerToken(instanceId)).toBeNull()
  })

  it('returns none while the chosen credential is erased, and the token again once it is refilled', () => {
    const raw = db.default
    const insert = raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    const erased = db.newId()
    insert.run(db.newId(), instanceId, 'tok-usable', 'Bearer', 'read', 'alice', 1000)
    insert.run(erased, instanceId, 'tok-erased', 'Bearer', 'read', 'bob', 2000)
    db.setScannerPreferredToken(instanceId, erased)
    // What clearStoredCredential leaves behind: the row and pin, with an empty credential.
    raw.prepare("UPDATE tokens SET access_token = '' WHERE id = ?").run(erased)
    expect(db.getScannerToken(instanceId)).toBeNull()

    raw.prepare("UPDATE tokens SET access_token = 'tok-again' WHERE id = ?").run(erased)
    expect(db.getScannerToken(instanceId)!.username).toBe('bob')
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
    db.setScannerPreferredToken(instanceId, broken)

    expect(db.getScannerToken(instanceId)).toBeNull()
    expect(db.isUsableToken(instanceId, broken)).toBe(false)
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
    // Clearing erases the credential and keeps the row, so it's no longer an orphan.
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(0)
    expect(raw.prepare("SELECT id FROM tokens WHERE instance_id = ? AND access_token = '' ORDER BY created_at").pluck().all(instanceId)).toEqual([erased, leaked])
  })

  it('clearing an orphan signs it out as logout would, dropping its profile', () => {
    const orphan = db.newId()
    db.default.prepare(`INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, display_name, role, is_instance_admin)
      VALUES (?, ?, 'tok', 'Bearer', 'read', 'bot', 'Bot', 'Admin', 1)`).run(orphan, instanceId)
    expect(db.clearOrphanTokensForInstance(instanceId)).toBe(1)
    expect(db.default.prepare('SELECT access_token, display_name, role, is_instance_admin FROM tokens WHERE id = ?').get(orphan))
      .toEqual({ access_token: '', display_name: null, role: null, is_instance_admin: null })
  })

  it('a token a tool chose and keeps is not an orphan, so clearing never pauses that tool', async () => {
    const chosen = db.newId()
    db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'tok', 'Bearer', 'read', 'bot')").run(chosen, instanceId)
    await db.setOnboardingPreferredToken(instanceId, chosen)
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(0)
    expect(db.clearOrphanTokensForInstance(instanceId)).toBe(0)
    expect(db.isUsableToken(instanceId, chosen)).toBe(true)
  })

  it('in Ephemeral mode no tool keeps a token, so a chosen one nobody is signed in with is cleared, and the choice stays', async () => {
    const chosen = db.newId()
    db.default.prepare("INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, 'tok', 'Bearer', 'read', 'bot')").run(chosen, instanceId)
    db.setScannerPreferredToken(instanceId, chosen)
    db.updateScannerConfig(instanceId, { ephemeral_token_mode: true })
    expect(db.tokenKeepersForInstance(instanceId).size).toBe(0)
    expect(db.countOrphanTokensForInstance(instanceId)).toBe(1)
    expect(db.clearOrphanTokensForInstance(instanceId)).toBe(1)
    expect(db.isUsableToken(instanceId, chosen)).toBe(false)
    expect(db.getScannerPreferredTokenId(instanceId)).toBe(chosen)
  })

  it('keeps only the chosen token at sign-out, and offers only usable ones', () => {
    const raw = db.default
    const insert = raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    const erasedNewest = db.newId()
    const newest = db.newId()
    const chosen = db.newId()
    insert.run(chosen, instanceId, 'tok-b', 'Bearer', 'read', 'bob', 1000)
    insert.run(newest, instanceId, 'tok-c', 'Bearer', 'read', 'carol', 1500)
    insert.run(erasedNewest, instanceId, '', 'Bearer', 'read', 'alice', 2000)
    db.updateScannerConfig(instanceId, { enabled: true })
    // Switched on with nothing chosen keeps nothing: no token is in use.
    expect(db.getProtectedTokenIdsForInstance(instanceId).size).toBe(0)

    db.setScannerPreferredToken(instanceId, chosen)
    expect(db.isTokenInUseByAnyFeature(instanceId, chosen)).toBe(true)
    expect(db.isTokenInUseByAnyFeature(instanceId, newest)).toBe(false)
    expect(db.getTokensForInstance(instanceId).map(t => t.username)).toEqual(['carol', 'bob'])
  })

  it('releaseReplacedToken signs out the token a feature stopped using, unless it is still needed', async () => {
    const insert = db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)')
    insert.run('old', instanceId, 'tok-old', 'Bearer', 'read', 'alice')
    insert.run('new', instanceId, 'tok-new', 'Bearer', 'read', 'bob')
    db.setScannerPreferredToken(instanceId, 'old')
    const repin = (tokenId: string | null) => db.releaseReplacedToken(instanceId, db.setScannerPreferredToken(instanceId, tokenId), tokenId)

    expect(repin('old')).toBe(false)
    expect(repin('new')).toBe(true)
    expect(db.isUsableToken(instanceId, 'old')).toBe(false)
    // Onboarding still sends as bob, so dropping him from the scanner keeps his token.
    await db.setOnboardingPreferredToken(instanceId, 'new')
    expect(repin(null)).toBe(false)
    expect(db.isUsableToken(instanceId, 'new')).toBe(true)
  })

  it('releasedOnSwitch says whether dropping the token would sign it out', async () => {
    const insert = db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username) VALUES (?, ?, ?, ?, ?, ?)')
    insert.run('bot', instanceId, 'tok-bot', 'Bearer', 'read', 'bot')
    db.setScannerPreferredToken(instanceId, 'bot')
    const released = () => db.releasedOnSwitch(instanceId, 'bot', 'bot_scanner_config')

    expect(db.releasedOnSwitch(instanceId, null, 'bot_scanner_config')).toBe(false)
    expect(released()).toBe(true)
    await db.setOnboardingPreferredToken(instanceId, 'bot')
    expect(released()).toBe(false)
    await db.setOnboardingPreferredToken(instanceId, null)
    db.default.prepare('INSERT INTO sessions (id, token_id, last_used_at) VALUES (?, ?, unixepoch())').run('s1', 'bot')
    expect(released()).toBe(false)
  })

  it('decrypts access_token (returns raw string for unencrypted test rows)', () => {
    const raw = db.default
    const id = db.newId()
    raw.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope) VALUES (?, ?, ?, ?, ?)'
    ).run(id, instanceId, 'plaintext-access-token', 'Bearer', 'read')
    db.setScannerPreferredToken(instanceId, id)

    const token = db.getScannerToken(instanceId)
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

describe('signOutToken / downgradeToken keep onboarding_config pins', () => {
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

  it('signOutToken keeps the onboarding pin, but onboarding has no token to send with until they sign in', async () => {
    expect(() => db.signOutToken(tokenId)).not.toThrow()
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBe(tokenId)
    expect(await db.getOnboardingToken(instanceId)).toBeNull()
  })

  it('downgradeToken clears the onboarding pin: they gave up the access it needs', async () => {
    db.downgradeToken(tokenId)
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
    expect(await db.getOnboardingToken(instanceId)).toBeNull()
  })

  it('signOutTokenIfUnneeded leaves an already signed-out token alone', () => {
    db.signOutToken(tokenId)
    expect(db.signOutTokenIfUnneeded(instanceId, tokenId)).toBe(false)
  })

  it('disconnectToken, which deletes the row, clears the pin', async () => {
    db.disconnectToken(tokenId)
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBeNull()
  })

  it('neither offers nor resolves a downgraded (revoked) token', async () => {
    const olderId = db.newId()
    db.default.prepare(
      'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(olderId, instanceId, 'tok-older', 'Bearer', 'read write:statuses', 'older-admin', 1)
    db.downgradeToken(tokenId)
    expect(db.isUsableToken(instanceId, tokenId)).toBe(false)
    expect(db.resolvePinnedToken(instanceId, tokenId)).toBeNull()
    expect(db.getTokensForInstance(instanceId).map(t => t.id)).toEqual([olderId])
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

  it('returns false when the scanner is enabled with no token chosen: nothing runs as it', () => {
    db.updateScannerConfig(instanceId, { enabled: true })
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(false)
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

  it('returns false when onboarding is enabled with no token chosen', async () => {
    await db.setOnboardingEnabled(instanceId, true)
    expect(db.isTokenInUseByAnyFeature(instanceId, tokenId)).toBe(false)
  })
})

describe('signOutToken keeps every tool pinned to the person', () => {
  it('keeps the scanner and onboarding pins when the same token is pinned in both', async () => {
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
    expect(db.getScannerPreferredTokenId(instanceId)).toBe(tokenId)
    expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBe(tokenId)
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
