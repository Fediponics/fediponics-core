import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import type { Response } from 'express'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

async function load() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const db = await import('./db/index.js')
  const roles = await import('./auth-roles.js')
  return { db: db.default, ...roles }
}

function makeSession(appUserId: string | null) {
  return {
    token: { id: 't1', instance_id: 'i1', access_token: 'tok', token_type: 'Bearer', scope: 'read', username: 'alice', display_name: null, color: null, app_user_id: appUserId, is_instance_admin: null },
    instance: { id: 'i1', instance_url: 'https://test.social', client_id: 'cid', client_secret: 'sec', oauth_state: null, registered_scope: null },
  }
}

function mockRes() {
  let statusCode = 200
  const res = {
    get statusCode() { return statusCode },
    status(code: number) { statusCode = code; return this as unknown as Response },
    json(_body: unknown) { return this as unknown as Response },
  }
  return res
}

describe('getAppRole', () => {
  let rawDb: Awaited<ReturnType<typeof load>>['db']
  let getAppRole: Awaited<ReturnType<typeof load>>['getAppRole']

  beforeEach(async () => {
    const ctx = await load()
    rawDb = ctx.db
    getAppRole = ctx.getAppRole
  })

  it('returns "user" when app_user_id is null', () => {
    expect(getAppRole(makeSession(null))).toBe('user')
  })

  it('returns "user" when no app_user_roles row exists', () => {
    const lastInsertRowid = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(lastInsertRowid)
    expect(getAppRole(makeSession(lastInsertRowid))).toBe('user')
  })

  it('returns the stored role for owner', () => {
    const lastInsertRowid = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(lastInsertRowid)
    const id = lastInsertRowid
    rawDb.prepare("INSERT INTO app_user_roles (app_user_id, role) VALUES (?, 'owner')").run(id)
    expect(getAppRole(makeSession(id))).toBe('owner')
  })

  it('returns the stored role for admin', () => {
    const lastInsertRowid = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(lastInsertRowid)
    const id = lastInsertRowid
    rawDb.prepare("INSERT INTO app_user_roles (app_user_id, role) VALUES (?, 'admin')").run(id)
    expect(getAppRole(makeSession(id))).toBe('admin')
  })
})

describe('requireAppAdminOrOwner', () => {
  let rawDb: Awaited<ReturnType<typeof load>>['db']
  let requireAppAdminOrOwner: Awaited<ReturnType<typeof load>>['requireAppAdminOrOwner']

  beforeEach(async () => {
    const ctx = await load()
    rawDb = ctx.db
    requireAppAdminOrOwner = ctx.requireAppAdminOrOwner
  })

  it('returns true for owner', () => {
    const lastInsertRowid = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(lastInsertRowid)
    const id = lastInsertRowid
    rawDb.prepare("INSERT INTO app_user_roles (app_user_id, role) VALUES (?, 'owner')").run(id)
    const req = { session: makeSession(id) } as never
    const res = mockRes()
    expect(requireAppAdminOrOwner(req, res as unknown as Response)).toBe(true)
    expect(res.statusCode).toBe(200)
  })

  it('returns true for admin', () => {
    const lastInsertRowid = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(lastInsertRowid)
    const id = lastInsertRowid
    rawDb.prepare("INSERT INTO app_user_roles (app_user_id, role) VALUES (?, 'admin')").run(id)
    const req = { session: makeSession(id) } as never
    const res = mockRes()
    expect(requireAppAdminOrOwner(req, res as unknown as Response)).toBe(true)
  })

  it('returns false and sends 403 for plain user', () => {
    const lastInsertRowid = globalThis.crypto.randomUUID();
    rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(lastInsertRowid)
    const id = lastInsertRowid
    const req = { session: makeSession(id) } as never
    const res = mockRes()
    expect(requireAppAdminOrOwner(req, res as unknown as Response)).toBe(false)
    expect(res.statusCode).toBe(403)
  })

  it('returns false and sends 403 when app_user_id is null', () => {
    const req = { session: makeSession(null) } as never
    const res = mockRes()
    expect(requireAppAdminOrOwner(req, res as unknown as Response)).toBe(false)
    expect(res.statusCode).toBe(403)
  })
})
