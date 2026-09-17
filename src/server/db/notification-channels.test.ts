import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
// Encrypted-at-rest webhook URLs need the key initialised before any DB call.
process.env.FEDIPONICS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

async function getDb() {
  vi.resetModules()
  const { initEncryption } = await import('../encryption.js')
  initEncryption()
  return import('./index.js')
}

describe('notification channels', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: string

  beforeEach(async () => {
    db = await getDb()
    instanceId = globalThis.crypto.randomUUID()
    db.default.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(instanceId, 'https://a.test', 'cid', 'csec')
  })

  function makeOtherInstance(): string {
    const id = globalThis.crypto.randomUUID()
    db.default.prepare(
      'INSERT INTO instances (id, instance_url, client_id, client_secret) VALUES (?, ?, ?, ?)'
    ).run(id, 'https://b.test', 'cid', 'csec')
    return id
  }

  describe('addNotificationChannel', () => {
    it('stores the webhook URL encrypted at rest and exposes only a preview to callers', async () => {
      const ch = await db.addNotificationChannel(instanceId, 'slack', 'mod-log', 'https://hooks.slack.com/services/T/B/X')
      expect(ch.label).toBe('mod-log')
      expect(ch.kind).toBe('slack')
      expect(ch.enabled).toBe(true)
      expect(ch.webhook_url_preview).toMatch(/^https:\/\/hooks\.slack\.com\/…$/)

      // Raw row must not contain the plaintext URL.
      const raw = db.default.prepare('SELECT webhook_url FROM notification_channels WHERE id = ?').get(ch.id) as { webhook_url: string }
      expect(raw.webhook_url.startsWith('enc:v1:')).toBe(true)
      expect(raw.webhook_url).not.toContain('hooks.slack.com')
    })

    it('throws ChannelLimitError once MAX_CHANNELS_PER_INSTANCE is reached', async () => {
      for (let i = 0; i < db.MAX_CHANNELS_PER_INSTANCE; i++) {
        await db.addNotificationChannel(instanceId, 'slack', `ch${i}`, `https://hooks.slack.com/services/${i}`)
      }
      await expect(
        db.addNotificationChannel(instanceId, 'slack', 'overflow', 'https://hooks.slack.com/services/X')
      ).rejects.toThrow(db.ChannelLimitError)
    })

    it('defaults events to scanner_action only, preserving pre-existing behavior', async () => {
      const ch = await db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
      expect(ch.events).toEqual(['scanner_action'])
    })

    it('accepts an explicit events list', async () => {
      const ch = await db.addNotificationChannel(
        instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X', null,
        ['scanner_action', 'account_registered'],
      )
      expect(ch.events).toEqual(['scanner_action', 'account_registered'])
    })
  })

  describe('listNotificationChannels', () => {
    it('only returns channels for the given instance', async () => {
      const other = makeOtherInstance()
      await db.addNotificationChannel(instanceId, 'slack', 'mine', 'https://hooks.slack.com/services/X')
      await db.addNotificationChannel(other, 'discord', 'theirs', 'https://discord.com/api/webhooks/X/Y')

      const mine = await db.listNotificationChannels(instanceId)
      const theirs = await db.listNotificationChannels(other)
      expect(mine).toHaveLength(1)
      expect(mine[0].label).toBe('mine')
      expect(theirs).toHaveLength(1)
      expect(theirs[0].label).toBe('theirs')
    })

    it('omits the raw webhook_url field entirely', async () => {
      await db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
      const list = await db.listNotificationChannels(instanceId)
      expect('webhook_url' in list[0]).toBe(false)
    })
  })

  describe('listEnabledNotificationChannelsForDispatch', () => {
    it('decrypts webhook URLs and skips disabled channels', async () => {
      const enabled = await db.addNotificationChannel(instanceId, 'slack', 'on', 'https://hooks.slack.com/services/ON')
      const disabled = await db.addNotificationChannel(instanceId, 'slack', 'off', 'https://hooks.slack.com/services/OFF')
      await db.updateNotificationChannel(disabled.id, instanceId, { enabled: false })

      const dispatch = await db.listEnabledNotificationChannelsForDispatch(instanceId, 'scanner_action')
      expect(dispatch).toHaveLength(1)
      expect(dispatch[0].id).toBe(enabled.id)
      expect(dispatch[0].webhook_url).toBe('https://hooks.slack.com/services/ON')
    })

    it('skips a row with a corrupt config blob and still returns healthy channels', async () => {
      const good = await db.addNotificationChannel(instanceId, 'slack', 'good', 'https://hooks.slack.com/services/GOOD')
      const bad = await db.addNotificationChannel(instanceId, 'matrix', 'bad', 'https://matrix.example.org', { room: '!abc:example.org', token: 'syt_x' })
      // Overwrite the config with garbage that can't be decrypted.
      db.default.prepare('UPDATE notification_channels SET config = ? WHERE id = ?').run('not-a-valid-ciphertext', bad.id)

      const dispatch = await db.listEnabledNotificationChannelsForDispatch(instanceId, 'scanner_action')
      expect(dispatch).toHaveLength(1)
      expect(dispatch[0].id).toBe(good.id)

      // The corrupt channel's error should be recorded so it shows up in the UI.
      const after = (await db.listNotificationChannels(instanceId)).find(c => c.id === bad.id)!
      expect(after.last_error).toMatch(/decrypt/i)
    })

    it('only returns channels subscribed to the requested event kind', async () => {
      const scannerOnly = await db.addNotificationChannel(instanceId, 'slack', 'scanner-only', 'https://hooks.slack.com/services/A')
      const signupsOnly = await db.addNotificationChannel(
        instanceId, 'slack', 'signups-only', 'https://hooks.slack.com/services/B', null, ['account_registered'],
      )
      const both = await db.addNotificationChannel(
        instanceId, 'slack', 'both', 'https://hooks.slack.com/services/C', null, ['scanner_action', 'account_registered'],
      )

      const forScannerActions = await db.listEnabledNotificationChannelsForDispatch(instanceId, 'scanner_action')
      expect(forScannerActions.map(c => c.id).sort()).toEqual([scannerOnly.id, both.id].sort())

      const forSignups = await db.listEnabledNotificationChannelsForDispatch(instanceId, 'account_registered')
      expect(forSignups.map(c => c.id).sort()).toEqual([signupsOnly.id, both.id].sort())
    })
  })

  describe('hasEnabledChannelSubscribedTo', () => {
    it('returns false when no channel is subscribed to the event kind', async () => {
      await db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
      expect(await db.hasEnabledChannelSubscribedTo(instanceId, 'account_registered')).toBe(false)
    })

    it('returns true once a channel subscribes to the event kind', async () => {
      await db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X', null, ['account_registered'])
      expect(await db.hasEnabledChannelSubscribedTo(instanceId, 'account_registered')).toBe(true)
    })

    it('ignores a disabled channel even if subscribed', async () => {
      const ch = await db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X', null, ['account_registered'])
      await db.updateNotificationChannel(ch.id, instanceId, { enabled: false })
      expect(await db.hasEnabledChannelSubscribedTo(instanceId, 'account_registered')).toBe(false)
    })
  })

  describe('updateNotificationChannel', () => {
    it('returns null when id belongs to a different instance (cross-tenant safety)', async () => {
      const other = makeOtherInstance()
      const ch = await db.addNotificationChannel(other, 'slack', 'theirs', 'https://hooks.slack.com/services/X')
      const result = await db.updateNotificationChannel(ch.id, instanceId, { label: 'hijacked' })
      expect(result).toBeNull()
      // And the original is untouched.
      const stillTheirs = await db.listNotificationChannels(other)
      expect(stillTheirs[0].label).toBe('theirs')
    })

    it('re-encrypts the URL when webhook_url is patched', async () => {
      const ch = await db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/OLD')
      await db.updateNotificationChannel(ch.id, instanceId, { webhook_url: 'https://hooks.slack.com/services/NEW' })
      const raw = db.default.prepare('SELECT webhook_url FROM notification_channels WHERE id = ?').get(ch.id) as { webhook_url: string }
      expect(raw.webhook_url.startsWith('enc:v1:')).toBe(true)
      expect(raw.webhook_url).not.toContain('NEW')

      const dispatch = await db.listEnabledNotificationChannelsForDispatch(instanceId, 'scanner_action')
      expect(dispatch[0].webhook_url).toBe('https://hooks.slack.com/services/NEW')
    })

    it('updates the events subscription', async () => {
      const ch = await db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
      const updated = await db.updateNotificationChannel(ch.id, instanceId, { events: ['account_registered'] })
      expect(updated?.events).toEqual(['account_registered'])
    })

    it('falls back to scanner_action for an empty or invalid events list', async () => {
      const ch = await db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
      // @ts-expect-error exercising the runtime fallback for malformed input
      const updated = await db.updateNotificationChannel(ch.id, instanceId, { events: ['not_a_real_kind'] })
      expect(updated?.events).toEqual(['scanner_action'])
    })
  })

  describe('deleteNotificationChannel', () => {
    it('does not delete a channel belonging to a different instance', async () => {
      const other = makeOtherInstance()
      const ch = await db.addNotificationChannel(other, 'slack', 'theirs', 'https://hooks.slack.com/services/X')
      const ok = await db.deleteNotificationChannel(ch.id, instanceId)
      expect(ok).toBe(false)
      expect(await db.listNotificationChannels(other)).toHaveLength(1)
    })
  })

  describe('recordChannelDispatchResult', () => {
    it('sets last_sent_at and last_error', async () => {
      const ch = await db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
      await db.recordChannelDispatchResult(ch.id, 'HTTP 500 something')
      const after = (await db.listNotificationChannels(instanceId))[0]
      expect(after.last_error).toBe('HTTP 500 something')
      expect(after.last_sent_at).not.toBeNull()

      await db.recordChannelDispatchResult(ch.id, null)
      const cleared = (await db.listNotificationChannels(instanceId))[0]
      expect(cleared.last_error).toBeNull()
    })
  })
})
