import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('setHomeSignupMode / getHomeSignupMode', () => {
  let db: Awaited<ReturnType<typeof getDb>>

  beforeEach(async () => {
    db = await getDb()
  })

  it('defaults to open', () => {
    expect(db.getHomeSignupMode()).toBe('open')
  })

  it('round-trips invite_only', () => {
    db.setHomeSignupMode('invite_only')
    expect(db.getHomeSignupMode()).toBe('invite_only')
  })

  it('round-trips closed', () => {
    db.setHomeSignupMode('closed')
    expect(db.getHomeSignupMode()).toBe('closed')
  })

  it('can change back to open', () => {
    db.setHomeSignupMode('closed')
    db.setHomeSignupMode('open')
    expect(db.getHomeSignupMode()).toBe('open')
  })

  it('is independent of per-instance signup mode', () => {
    db.setHomeSignupMode('invite_only')
    // Setting a per-instance mode should not affect the app-wide home mode
    db.setSignupMode('https://home.social', 'closed')
    expect(db.getHomeSignupMode()).toBe('invite_only')
  })
})
