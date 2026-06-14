import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('invite tokens', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => {
    db = await getDb()
  })

  it('creates and retrieves an invite token', () => {
    const token = db.createInviteToken('alice')
    const tokens = db.getInviteTokens()
    expect(tokens).toHaveLength(1)
    expect(tokens[0].token).toBe(token)
    expect(tokens[0].created_by).toBe('alice')
    expect(tokens[0].used_at).toBeNull()
  })

  it('consumes an unused token exactly once', () => {
    const token = db.createInviteToken(null)
    expect(db.consumeInviteToken(token)).toBe(true)
    expect(db.consumeInviteToken(token)).toBe(false)
  })

  it('marks token as used after consumption', () => {
    const token = db.createInviteToken('bob')
    db.consumeInviteToken(token)
    const [t] = db.getInviteTokens()
    expect(t.used_at).not.toBeNull()
  })

  it('deletes an existing token', () => {
    const token = db.createInviteToken(null)
    expect(db.deleteInviteToken(token)).toBe(true)
    expect(db.getInviteTokens()).toHaveLength(0)
  })

  it('returns false when deleting a non-existent token', () => {
    expect(db.deleteInviteToken('not-a-real-token')).toBe(false)
  })

  it('does not consume an already-used token', () => {
    const token = db.createInviteToken(null)
    db.consumeInviteToken(token)
    expect(db.consumeInviteToken(token)).toBe(false)
  })
})
