import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

async function getDb() {
  vi.resetModules()
  const { initEncryption } = await import('../encryption.js')
  initEncryption()
  return import('./index.js')
}

describe('instances', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let rawDb: Awaited<ReturnType<typeof getDb>>['default']

  beforeEach(async () => {
    db = await getDb()
    rawDb = db.default
  })

  function seedInstance(url = 'https://a.test', clientSecret = 'sec') {
    // Insert via insertInstance so client_secret is encrypted
    return db.insertInstance(url, 'cid', clientSecret, 'read admin:read admin:write')
  }

  describe('insertInstance / getInstanceByUrl / getInstanceById', () => {
    it('round-trips client_secret through encryption', () => {
      const inst = seedInstance('https://enc.test', 'super-secret')
      const byUrl = db.getInstanceByUrl('https://enc.test')!
      expect(byUrl.client_secret).toBe('super-secret')
      const byId = db.getInstanceById(inst.id)!
      expect(byId.client_secret).toBe('super-secret')
    })

    it('returns null for unknown url / id', () => {
      expect(db.getInstanceByUrl('https://missing.test')).toBeNull()
      expect(db.getInstanceById('no-such-instance')).toBeNull()
    })
  })

  describe('getInstanceIdByHostname', () => {
    it('resolves hostname to instance', () => {
      const inst = seedInstance('https://host.test')
      const result = db.getInstanceIdByHostname('host.test')
      expect(result?.id).toBe(inst.id)
      expect(result?.instance_url).toBe('https://host.test')
    })

    it('returns null for unknown hostname', () => {
      expect(db.getInstanceIdByHostname('nope.test')).toBeNull()
    })
  })

  describe('updateInstanceCredentials', () => {
    it('replaces client_id, client_secret, and registered_scope', () => {
      const inst = seedInstance()
      db.updateInstanceCredentials(inst.id, 'new-cid', 'new-sec', 'read')
      const updated = db.getInstanceById(inst.id)!
      expect(updated.client_id).toBe('new-cid')
      expect(updated.client_secret).toBe('new-sec')
      expect(updated.registered_scope).toBe('read')
    })

    it('keeps the app it replaces, so tokens issued to it can still be revoked', () => {
      const inst = seedInstance()
      db.updateInstanceCredentials(inst.id, 'new-cid', 'new-sec', 'read')
      const updated = db.getInstanceById(inst.id)!
      expect(updated.prev_client_id).toBe('cid')
      expect(updated.prev_client_secret).toBe(inst.client_secret)
    })

    it('does not record cleared credentials as the previous app', () => {
      const inst = seedInstance()
      db.clearInstanceCredentials(inst.id)
      db.updateInstanceCredentials(inst.id, 'new-cid', 'new-sec', 'read')
      expect(db.getInstanceById(inst.id)!.prev_client_id).toBeNull()
    })
  })

  describe('clearInstanceCredentials', () => {
    it('returns true and blanks out credentials', () => {
      const inst = seedInstance()
      expect(db.clearInstanceCredentials(inst.id)).toBe(true)
      const row = rawDb.prepare('SELECT client_id, client_secret FROM instances WHERE id = ?').get(inst.id) as { client_id: string; client_secret: string }
      expect(row.client_id).toBe('')
      expect(row.client_secret).toBe('')
    })

    it('returns false for unknown id', () => {
      expect(db.clearInstanceCredentials('no-such-instance')).toBe(false)
    })
  })

  describe('setInstanceNotes / setInstanceActiveUsers', () => {
    it('setInstanceNotes persists notes', () => {
      const inst = seedInstance()
      db.setInstanceNotes(inst.id, 'my notes')
      const detail = db.getInstanceDetail(inst.id)!
      expect(detail.notes).toBe('my notes')
    })

    it('setInstanceActiveUsers stores the count', () => {
      const inst = seedInstance()
      db.setInstanceActiveUsers(inst.id, 42)
      const detail = db.getInstanceDetail(inst.id)!
      expect(detail.active_users).toBe(42)
    })
  })

  describe('getInstanceActivatedAt', () => {
    it('is null until the first activation, then keeps that time', () => {
      const inst = seedInstance()
      expect(db.getInstanceActivatedAt(inst.id)).toBeNull()
      const before = Math.floor(Date.now() / 1000)
      db.markInstanceActivated(inst.id)
      const first = db.getInstanceActivatedAt(inst.id)!
      expect(first).toBeGreaterThanOrEqual(before)
      rawDb.prepare('UPDATE instances SET activated_at = 100 WHERE id = ?').run(inst.id)
      db.markInstanceActivated(inst.id)
      expect(db.getInstanceActivatedAt(inst.id)).toBe(100)
    })

    it('returns null for an unknown instance', () => {
      expect(db.getInstanceActivatedAt('no-such-instance')).toBeNull()
    })
  })

  describe('getInstanceActiveUsersUpdatedAt', () => {
    it('returns null before active_users has ever been set', () => {
      const inst = seedInstance()
      expect(db.getInstanceActiveUsersUpdatedAt(inst.id)).toBeNull()
    })

    it('returns a recent unix timestamp after setInstanceActiveUsers', () => {
      const inst = seedInstance()
      const before = Math.floor(Date.now() / 1000)
      db.setInstanceActiveUsers(inst.id, 42)
      const updatedAt = db.getInstanceActiveUsersUpdatedAt(inst.id)!
      expect(updatedAt).toBeGreaterThanOrEqual(before)
      expect(updatedAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 1)
    })

    it('returns null for an unknown instance', () => {
      expect(db.getInstanceActiveUsersUpdatedAt('no-such-instance')).toBeNull()
    })
  })

  describe('getInstanceDetail', () => {
    it('returns null for unknown instance', () => {
      expect(db.getInstanceDetail('no-such-instance')).toBeNull()
    })

    it('lists users attached to the instance', () => {
      const inst = seedInstance()
      const appUser = globalThis.crypto.randomUUID()
      rawDb.prepare('INSERT INTO app_users (id) VALUES (?)').run(appUser)
      rawDb.prepare('INSERT INTO tokens (id, instance_id, access_token, scope, username, app_user_id) VALUES (?, ?, ?, ?, ?, ?)').run(globalThis.crypto.randomUUID(), inst.id, 'tok', 'read', 'alice', appUser)
      const detail = db.getInstanceDetail(inst.id)!
      expect(detail.users).toHaveLength(1)
      expect(detail.users[0].username).toBe('alice')
    })

    it('has_credentials is false when client_id is empty', () => {
      const inst = seedInstance()
      db.clearInstanceCredentials(inst.id)
      expect(db.getInstanceDetail(inst.id)!.has_credentials).toBe(false)
    })
  })

  describe('listInstances', () => {
    beforeEach(() => {
      seedInstance('https://alpha.test')
      seedInstance('https://beta.test')
      seedInstance('https://gamma.test')
    })

    it('returns all instances with total count', () => {
      const { instances, total } = db.listInstances()
      expect(total).toBe(3)
      expect(instances).toHaveLength(3)
    })

    it('filters by search string', () => {
      const { instances, total } = db.listInstances({ search: 'beta' })
      expect(total).toBe(1)
      expect(instances[0].instance_url).toBe('https://beta.test')
    })

    it('filters case-insensitively', () => {
      const { instances, total } = db.listInstances({ search: 'BETA' })
      expect(total).toBe(1)
      expect(instances[0].instance_url).toBe('https://beta.test')
    })

    // Regression guard: SQLite's LOWER() only folds ASCII, while
    // .toLowerCase() is Unicode-aware. Pre-lowering the search term in JS
    // and comparing against SQL LOWER(column) would fail to match an
    // exact-case search containing a non-ASCII uppercase letter. Wrapping
    // both sides in SQL LOWER() (see like-utils.ts) keeps them consistent.
    it('matches an exact-case search containing non-ASCII characters', () => {
      seedInstance('https://Émile.test')
      const { instances, total } = db.listInstances({ search: 'Émile' })
      expect(total).toBe(1)
      expect(instances[0].instance_url).toBe('https://Émile.test')
    })

    it('reports whether timeline scan is on', () => {
      const delta = seedInstance('https://delta.test')
      rawDb.prepare('INSERT INTO timeline_scan_config (instance_id, enabled) VALUES (?, 1)').run(delta.id)
      const { instances } = db.listInstances()
      expect(instances.find(i => i.instance_url === 'https://delta.test')!.timeline_scan_enabled).toBe(true)
      expect(instances.find(i => i.instance_url === 'https://alpha.test')!.timeline_scan_enabled).toBe(false)
    })

    it('sorts instances with timeline scan switched on first', () => {
      const beta = db.listInstances({ search: 'beta' }).instances[0]
      rawDb.prepare('INSERT INTO timeline_scan_config (instance_id, enabled) VALUES (?, 1)').run(beta.instance_id)
      expect(db.listInstances({ sort: 'timeline_scan' }).instances[0].instance_url).toBe('https://beta.test')
    })

    it('counts signed-out users apart from those holding a token, with the sign-in outcome', () => {
      const delta = seedInstance('https://delta.test')
      const insertToken = (accessToken: string) => rawDb.prepare(
        "INSERT INTO tokens (id, instance_id, access_token, token_type) VALUES (?, ?, ?, 'Bearer')",
      ).run(db.newId(), delta.id, accessToken)
      insertToken('live')
      insertToken(db.ERASED_CREDENTIAL)
      insertToken(db.ERASED_CREDENTIAL)
      db.recordSignInFailure(delta.id, 'invite_required')
      const row = db.listInstances({ search: 'delta' }).instances[0]
      expect(row).toMatchObject({ user_count: 1, signed_out_count: 2, activated_at: null, last_sign_in_failure: 'invite_required', turned_away_reason: 'invite_required' })
    })

    it('respects limit and offset', () => {
      const page1 = db.listInstances({ limit: 2, offset: 0 })
      const page2 = db.listInstances({ limit: 2, offset: 2 })
      expect(page1.instances).toHaveLength(2)
      expect(page2.instances).toHaveLength(1)
    })
  })

  describe('getInstanceStats', () => {
    it('returns zeros when no instances', () => {
      const stats = db.getInstanceStats()
      expect(stats.total_instances).toBe(0)
    })

    it('counts total instances and scanner-enabled ones', () => {
      const inst1 = seedInstance('https://s1.test')
      const inst2 = seedInstance('https://s2.test')
      rawDb.prepare('UPDATE bot_scanner_config SET enabled = 1 WHERE instance_id = ?').run(inst1.id)
      rawDb.prepare('UPDATE bot_scanner_config SET enabled = 0 WHERE instance_id = ?').run(inst2.id)
      const stats = db.getInstanceStats()
      expect(stats.total_instances).toBe(2)
      expect(stats.scanner_instances).toBe(1)
    })
  })

  describe('getInstanceSetting / setInstanceSetting', () => {
    it('stores and retrieves a plain setting', () => {
      db.setInstanceSetting('https://a.test', 'signup_mode', 'hello')
      expect(db.getInstanceSetting('https://a.test', 'signup_mode')).toBe('hello')
    })

    it('encrypts and decrypts sensitive keys (ipqs_api_key)', () => {
      db.setInstanceSetting('https://a.test', 'ipqs_api_key', 'secret-key-value')
      const raw = rawDb.prepare("SELECT value FROM instance_settings WHERE instance_url = ? AND key = 'ipqs_api_key'").get('https://a.test') as { value: string }
      expect(raw.value).not.toBe('secret-key-value') // stored encrypted
      expect(db.getInstanceSetting('https://a.test', 'ipqs_api_key')).toBe('secret-key-value')
    })

    it('deletes the setting when value is null', () => {
      db.setInstanceSetting('https://a.test', 'signup_mode', 'hello')
      db.setInstanceSetting('https://a.test', 'signup_mode', null)
      expect(db.getInstanceSetting('https://a.test', 'signup_mode')).toBeNull()
    })

    it('returns null for missing keys', () => {
      expect(db.getInstanceSetting('https://a.test', 'signup_mode')).toBeNull()
    })
  })
})
