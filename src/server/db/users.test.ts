import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('signup mode', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => {
    db = await getDb()
  })

  it('defaults to open for an unknown instance', () => {
    expect(db.getSignupMode('https://unknown.example')).toBe('open')
  })

  it('round-trips signup mode', () => {
    db.setSignupMode('https://example.social', 'invite_only')
    expect(db.getSignupMode('https://example.social')).toBe('invite_only')
  })

  it('updates signup mode when set twice', () => {
    db.setSignupMode('https://example.social', 'closed')
    db.setSignupMode('https://example.social', 'open')
    expect(db.getSignupMode('https://example.social')).toBe('open')
  })
})

describe('anyUsersExist / instanceHasUsers', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => {
    db = await getDb()
  })

  it('returns false when no users exist', () => {
    expect(db.anyUsersExist()).toBe(false)
  })

  it('returns false for instanceHasUsers on empty db', () => {
    expect(db.instanceHasUsers('https://example.social')).toBe(false)
  })

  it('detects users after inserting via raw db', async () => {
    const rawDb = (await import('./index.js')).default
    rawDb.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)').run('https://example.social', 'cid', 'csecret')
    const instanceId = (rawDb.prepare('SELECT id FROM instances WHERE instance_url = ?').get('https://example.social') as { id: number }).id
    const appUserId = (rawDb.prepare('INSERT INTO app_users DEFAULT VALUES').run()).lastInsertRowid
    rawDb.prepare('INSERT INTO tokens (instance_id, access_token, username, app_user_id) VALUES (?, ?, ?, ?)').run(instanceId, 'tok', 'alice', appUserId)
    rawDb.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(appUserId, 'owner')
    expect(db.anyUsersExist()).toBe(true)
    expect(db.instanceHasUsers('https://example.social')).toBe(true)
    expect(db.instanceHasUsers('https://other.social')).toBe(false)
  })
})

describe('invite-only: new user from a never-seen instance', () => {
  // Scenario: home instance is invite_only, a user from a brand-new instance
  // attempts to sign up. The auth callback uses getHomeSignupMode() for unknown
  // instances once any users exist, so the invite_only gate must apply and a
  // valid token must be required.
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => {
    db = await getDb()
    // Establish an owner on the home instance with invite_only mode
    const rawDb = db.default
    rawDb.prepare('INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)').run('https://home.social', 'cid', 'csecret')
    const instanceId = (rawDb.prepare('SELECT id FROM instances WHERE instance_url = ?').get('https://home.social') as { id: number }).id
    const appUserId = (rawDb.prepare('INSERT INTO app_users DEFAULT VALUES').run()).lastInsertRowid
    rawDb.prepare('INSERT INTO tokens (instance_id, access_token, username, app_user_id) VALUES (?, ?, ?, ?)').run(instanceId, 'tok', 'owner', appUserId)
    rawDb.prepare('INSERT INTO app_user_roles (app_user_id, role) VALUES (?, ?)').run(appUserId, 'owner')
    db.setHomeSignupMode('invite_only')
  })

  it('getHomeSignupMode returns invite_only after setHomeSignupMode', () => {
    expect(db.getHomeSignupMode()).toBe('invite_only')
  })

  it('new instance has no users, so getHomeSignupMode governs its mode', () => {
    expect(db.instanceHasUsers('https://new.social')).toBe(false)
    expect(db.anyUsersExist()).toBe(true)
    // auth.ts logic: hasInstanceUsers || !anyUsersExist() → false → use getHomeSignupMode()
    const mode = db.instanceHasUsers('https://new.social') || !db.anyUsersExist()
      ? db.getSignupMode('https://new.social')
      : db.getHomeSignupMode()
    expect(mode).toBe('invite_only')
  })

  it('a valid invite token allows the new user through', () => {
    const token = db.createInviteToken('owner')
    expect(db.consumeInviteToken(token)).toBe(true)
  })

  it('an invalid or missing invite token is rejected', () => {
    expect(db.consumeInviteToken('not-a-real-token')).toBe(false)
  })

  it('a consumed token cannot be reused by a second signup attempt', () => {
    const token = db.createInviteToken('owner')
    db.consumeInviteToken(token)
    expect(db.consumeInviteToken(token)).toBe(false)
  })
})
