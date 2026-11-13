import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function getDb() {
  vi.resetModules()
  return import('./index.js')
}

describe('onboarding config', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    instanceId = globalThis.crypto.randomUUID()
    db.default.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://a.test', 'cid', 'csec')
  })

  describe('getOnboardingConfig', () => {
    it('defaults to disabled with no pinned token and never reconciled when no row exists yet', async () => {
      expect(await db.getOnboardingConfig(instanceId)).toEqual({
        enabled: false, preferred_token_id: null, last_reconciled_at: null,
        last_send_warning: null, last_budget_warning: null,
        quiet_hours_start: null, quiet_hours_end: null, quiet_hours_tz: null, max_posts_per_hour: null,
      })
    })
  })

  describe('setOnboardingLastReconciledAt', () => {
    it('lazily creates the row and persists the timestamp, independent of enabled/preferred_token_id', async () => {
      await db.setOnboardingLastReconciledAt(instanceId, 1_700_000_000)
      const config = await db.getOnboardingConfig(instanceId)
      expect(config.last_reconciled_at).toBe(1_700_000_000)
      expect(config.enabled).toBe(false)
      expect(config.preferred_token_id).toBeNull()

      await db.setOnboardingLastReconciledAt(instanceId, 1_700_000_500)
      expect((await db.getOnboardingConfig(instanceId)).last_reconciled_at).toBe(1_700_000_500)
    })
  })

  describe('setOnboardingLastSendWarning', () => {
    it('lazily creates the row, persists a warning, and clears it back to null', async () => {
      await db.setOnboardingLastSendWarning(instanceId, 'token lacks write:statuses scope')
      expect((await db.getOnboardingConfig(instanceId)).last_send_warning).toBe('token lacks write:statuses scope')

      await db.setOnboardingLastSendWarning(instanceId, null)
      expect((await db.getOnboardingConfig(instanceId)).last_send_warning).toBeNull()
    })
  })

  describe('setOnboardingBudgetWarning', () => {
    it('persists and clears independently of last_send_warning', async () => {
      await db.setOnboardingLastSendWarning(instanceId, 'scope problem')
      await db.setOnboardingBudgetWarning(instanceId, 'budget problem')
      let config = await db.getOnboardingConfig(instanceId)
      expect(config.last_send_warning).toBe('scope problem')
      expect(config.last_budget_warning).toBe('budget problem')

      // Clearing one leaves the other intact (separate fields).
      await db.setOnboardingBudgetWarning(instanceId, null)
      config = await db.getOnboardingConfig(instanceId)
      expect(config.last_budget_warning).toBeNull()
      expect(config.last_send_warning).toBe('scope problem')
    })
  })

  describe('setOnboardingSendControls', () => {
    it('round-trips quiet hours and the hourly cap', async () => {
      await db.setOnboardingSendControls(instanceId, { quietHoursStart: 22, quietHoursEnd: 7, quietHoursTz: 'America/New_York', maxPostsPerHour: 30 })
      const config = await db.getOnboardingConfig(instanceId)
      expect(config.quiet_hours_start).toBe(22)
      expect(config.quiet_hours_end).toBe(7)
      expect(config.quiet_hours_tz).toBe('America/New_York')
      expect(config.max_posts_per_hour).toBe(30)
    })

    it('clears controls back to null', async () => {
      await db.setOnboardingSendControls(instanceId, { quietHoursStart: 1, quietHoursEnd: 2, quietHoursTz: 'UTC', maxPostsPerHour: 5 })
      await db.setOnboardingSendControls(instanceId, { quietHoursStart: null, quietHoursEnd: null, quietHoursTz: null, maxPostsPerHour: null })
      const config = await db.getOnboardingConfig(instanceId)
      expect(config.quiet_hours_start).toBeNull()
      expect(config.max_posts_per_hour).toBeNull()
    })
  })

  describe('setOnboardingEnabled', () => {
    it('lazily creates the row and persists the toggle', async () => {
      await db.setOnboardingEnabled(instanceId, true)
      expect((await db.getOnboardingConfig(instanceId)).enabled).toBe(true)
      await db.setOnboardingEnabled(instanceId, false)
      expect((await db.getOnboardingConfig(instanceId)).enabled).toBe(false)
    })
  })

  describe('setOnboardingPreferredToken / getOnboardingToken', () => {
    it('returns null when no tokens exist for the instance', async () => {
      expect(await db.getOnboardingToken(instanceId)).toBeNull()
    })

    it('falls back to the most recently created token when no preference is set', async () => {
      db.default.prepare(
        'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(globalThis.crypto.randomUUID(), instanceId, 'tok-old', 'Bearer', 'read', 'alice', 1000)
      db.default.prepare(
        'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(globalThis.crypto.randomUUID(), instanceId, 'tok-new', 'Bearer', 'read', 'bob', 2000)

      expect((await db.getOnboardingToken(instanceId))!.username).toBe('bob')
    })

    it('returns the pinned token even when it is not the most recent', async () => {
      const id1 = globalThis.crypto.randomUUID();
      db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id1, instanceId, 'tok-first', 'Bearer', 'read', 'alice', 1000)
      db.default.prepare(
        'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(globalThis.crypto.randomUUID(), instanceId, 'tok-second', 'Bearer', 'read', 'bob', 2000)

      await db.setOnboardingPreferredToken(instanceId, id1)

      expect((await db.getOnboardingToken(instanceId))!.username).toBe('alice')
      expect((await db.getOnboardingConfig(instanceId)).preferred_token_id).toBe(id1)
    })

    it('falls back to the most recent token when the pinned token has been deleted', async () => {
      const id1 = globalThis.crypto.randomUUID();
      db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id1, instanceId, 'tok-first', 'Bearer', 'read', 'alice', 1000)
      db.default.prepare(
        'INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(globalThis.crypto.randomUUID(), instanceId, 'tok-second', 'Bearer', 'read', 'bob', 2000)
      await db.setOnboardingPreferredToken(instanceId, id1)
      db.signOutToken(id1)

      expect((await db.getOnboardingToken(instanceId))!.username).toBe('bob')
    })

    it('is independent of the bot scanner\'s preferred token', async () => {
      const id1 = globalThis.crypto.randomUUID();
      db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id1, instanceId, 'tok-first', 'Bearer', 'read', 'alice', 1000)
      const id2 = globalThis.crypto.randomUUID();
      db.default.prepare('INSERT INTO tokens (id, instance_id, access_token, token_type, scope, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id2, instanceId, 'tok-second', 'Bearer', 'read', 'bob', 2000)

      db.setScannerPreferredToken(instanceId, id1)
      await db.setOnboardingPreferredToken(instanceId, id2)

      expect(db.getLatestTokenForInstance(instanceId)!.username).toBe('alice')
      expect((await db.getOnboardingToken(instanceId))!.username).toBe('bob')
    })
  })
})
