import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

// maybeRefreshActiveUsers reaches the instance through instanceFetch (undici),
// which never goes through globalThis.fetch, so mock the ssrf module directly.
const instanceFetchSpy = vi.fn()
vi.mock('./ssrf.js', async () => {
  const actual = await vi.importActual<typeof import('./ssrf.js')>('./ssrf.js')
  return { ...actual, instanceFetch: instanceFetchSpy }
})

async function load() {
  vi.resetModules()
  const { initEncryption } = await import('./encryption.js')
  initEncryption()
  const db = await import('./db/index.js')
  const scanner = await import('./scanner.js')
  return { db, scanner }
}

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

describe('maybeRefreshActiveUsers', () => {
  let db: Awaited<ReturnType<typeof load>>['db']
  let scanner: Awaited<ReturnType<typeof load>>['scanner']

  beforeEach(async () => {
    instanceFetchSpy.mockReset()
    ;({ db, scanner } = await load())
  })

  function seedInstance(url = 'https://a.test') {
    return db.insertInstance(url, 'cid', 'sec', 'read admin:read admin:write')
  }

  it('fetches and stores active_month when the value has never been set', async () => {
    const inst = seedInstance()
    instanceFetchSpy.mockResolvedValue(jsonResponse({ usage: { users: { active_month: 137 } } }))

    await scanner.maybeRefreshActiveUsers(inst.id, 'https://a.test')

    expect(instanceFetchSpy).toHaveBeenCalledTimes(1)
    expect(instanceFetchSpy.mock.calls[0][0]).toBe('https://a.test/api/v2/instance')
    expect(db.getInstanceDetail(inst.id)!.active_users).toBe(137)
  })

  it('skips the fetch when the cached value is still fresh', async () => {
    const inst = seedInstance()
    db.setInstanceActiveUsers(inst.id, 50) // sets active_users_updated_at to now

    await scanner.maybeRefreshActiveUsers(inst.id, 'https://a.test')

    expect(instanceFetchSpy).not.toHaveBeenCalled()
    expect(db.getInstanceDetail(inst.id)!.active_users).toBe(50)
  })

  it('re-fetches when the cached value is older than the max age', async () => {
    const inst = seedInstance()
    db.setInstanceActiveUsers(inst.id, 50)
    // Backdate the timestamp past the staleness threshold.
    const stale = Math.floor(Date.now() / 1000) - scanner.ACTIVE_USERS_MAX_AGE_SECONDS - 1
    db.default.prepare('UPDATE instances SET active_users_updated_at = ? WHERE id = ?').run(stale, inst.id)
    instanceFetchSpy.mockResolvedValue(jsonResponse({ usage: { users: { active_month: 200 } } }))

    await scanner.maybeRefreshActiveUsers(inst.id, 'https://a.test')

    expect(instanceFetchSpy).toHaveBeenCalledTimes(1)
    expect(db.getInstanceDetail(inst.id)!.active_users).toBe(200)
  })

  it('leaves the stored value untouched on a non-ok response', async () => {
    const inst = seedInstance()
    db.setInstanceActiveUsers(inst.id, 50)
    const stale = Math.floor(Date.now() / 1000) - scanner.ACTIVE_USERS_MAX_AGE_SECONDS - 1
    db.default.prepare('UPDATE instances SET active_users_updated_at = ? WHERE id = ?').run(stale, inst.id)
    instanceFetchSpy.mockResolvedValue(jsonResponse({}, 503))
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await scanner.maybeRefreshActiveUsers(inst.id, 'https://a.test')

    expect(db.getInstanceDetail(inst.id)!.active_users).toBe(50)
    errSpy.mockRestore()
  })

  it('does not write when active_month is missing or non-numeric', async () => {
    const inst = seedInstance()
    instanceFetchSpy.mockResolvedValue(jsonResponse({ usage: { users: {} } }))

    await scanner.maybeRefreshActiveUsers(inst.id, 'https://a.test')

    expect(instanceFetchSpy).toHaveBeenCalledTimes(1)
    expect(db.getInstanceDetail(inst.id)!.active_users).toBeNull()
  })

  it('swallows fetch rejections without throwing', async () => {
    const inst = seedInstance()
    instanceFetchSpy.mockRejectedValue(new Error('network down'))
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(scanner.maybeRefreshActiveUsers(inst.id, 'https://a.test')).resolves.toBeUndefined()
    expect(db.getInstanceDetail(inst.id)!.active_users).toBeNull()
    errSpy.mockRestore()
  })
})
