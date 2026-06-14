import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'

process.env.DB_PATH = ':memory:'
// Encrypted-at-rest webhook URLs need the key initialised before any DB call.
process.env.MASTO_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')

async function getDb() {
  vi.resetModules()
  const { initEncryption } = await import('../encryption.js')
  initEncryption()
  return import('./index.js')
}

describe('notification channels', () => {
  let db: Awaited<ReturnType<typeof getDb>>
  let instanceId: number

  beforeEach(async () => {
    db = await getDb()
    const r = db.default.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://a.test', 'cid', 'csec')
    instanceId = r.lastInsertRowid as number
  })

  function makeOtherInstance(): number {
    const r = db.default.prepare(
      'INSERT INTO instances (instance_url, client_id, client_secret) VALUES (?, ?, ?)'
    ).run('https://b.test', 'cid', 'csec')
    return r.lastInsertRowid as number
  }

  describe('addNotificationChannel', () => {
    it('stores the webhook URL encrypted at rest and exposes only a preview to callers', () => {
      const ch = db.addNotificationChannel(instanceId, 'slack', 'mod-log', 'https://hooks.slack.com/services/T/B/X')
      expect(ch.label).toBe('mod-log')
      expect(ch.kind).toBe('slack')
      expect(ch.enabled).toBe(true)
      expect(ch.webhook_url_preview).toMatch(/^https:\/\/hooks\.slack\.com\/…$/)

      // Raw row must not contain the plaintext URL.
      const raw = db.default.prepare('SELECT webhook_url FROM notification_channels WHERE id = ?').get(ch.id) as { webhook_url: string }
      expect(raw.webhook_url.startsWith('enc:v1:')).toBe(true)
      expect(raw.webhook_url).not.toContain('hooks.slack.com')
    })

    it('throws ChannelLimitError once MAX_CHANNELS_PER_INSTANCE is reached', () => {
      for (let i = 0; i < db.MAX_CHANNELS_PER_INSTANCE; i++) {
        db.addNotificationChannel(instanceId, 'slack', `ch${i}`, `https://hooks.slack.com/services/${i}`)
      }
      expect(() =>
        db.addNotificationChannel(instanceId, 'slack', 'overflow', 'https://hooks.slack.com/services/X')
      ).toThrow(db.ChannelLimitError)
    })
  })

  describe('listNotificationChannels', () => {
    it('only returns channels for the given instance', () => {
      const other = makeOtherInstance()
      db.addNotificationChannel(instanceId, 'slack', 'mine', 'https://hooks.slack.com/services/X')
      db.addNotificationChannel(other, 'discord', 'theirs', 'https://discord.com/api/webhooks/X/Y')

      const mine = db.listNotificationChannels(instanceId)
      const theirs = db.listNotificationChannels(other)
      expect(mine).toHaveLength(1)
      expect(mine[0].label).toBe('mine')
      expect(theirs).toHaveLength(1)
      expect(theirs[0].label).toBe('theirs')
    })

    it('omits the raw webhook_url field entirely', () => {
      db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
      const list = db.listNotificationChannels(instanceId)
      expect('webhook_url' in list[0]).toBe(false)
    })
  })

  describe('listEnabledNotificationChannelsForDispatch', () => {
    it('decrypts webhook URLs and skips disabled channels', () => {
      const enabled = db.addNotificationChannel(instanceId, 'slack', 'on', 'https://hooks.slack.com/services/ON')
      const disabled = db.addNotificationChannel(instanceId, 'slack', 'off', 'https://hooks.slack.com/services/OFF')
      db.updateNotificationChannel(disabled.id, instanceId, { enabled: false })

      const dispatch = db.listEnabledNotificationChannelsForDispatch(instanceId)
      expect(dispatch).toHaveLength(1)
      expect(dispatch[0].id).toBe(enabled.id)
      expect(dispatch[0].webhook_url).toBe('https://hooks.slack.com/services/ON')
    })
  })

  describe('updateNotificationChannel', () => {
    it('returns null when id belongs to a different instance (cross-tenant safety)', () => {
      const other = makeOtherInstance()
      const ch = db.addNotificationChannel(other, 'slack', 'theirs', 'https://hooks.slack.com/services/X')
      const result = db.updateNotificationChannel(ch.id, instanceId, { label: 'hijacked' })
      expect(result).toBeNull()
      // And the original is untouched.
      const stillTheirs = db.listNotificationChannels(other)
      expect(stillTheirs[0].label).toBe('theirs')
    })

    it('re-encrypts the URL when webhook_url is patched', () => {
      const ch = db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/OLD')
      db.updateNotificationChannel(ch.id, instanceId, { webhook_url: 'https://hooks.slack.com/services/NEW' })
      const raw = db.default.prepare('SELECT webhook_url FROM notification_channels WHERE id = ?').get(ch.id) as { webhook_url: string }
      expect(raw.webhook_url.startsWith('enc:v1:')).toBe(true)
      expect(raw.webhook_url).not.toContain('NEW')

      const dispatch = db.listEnabledNotificationChannelsForDispatch(instanceId)
      expect(dispatch[0].webhook_url).toBe('https://hooks.slack.com/services/NEW')
    })
  })

  describe('deleteNotificationChannel', () => {
    it('does not delete a channel belonging to a different instance', () => {
      const other = makeOtherInstance()
      const ch = db.addNotificationChannel(other, 'slack', 'theirs', 'https://hooks.slack.com/services/X')
      const ok = db.deleteNotificationChannel(ch.id, instanceId)
      expect(ok).toBe(false)
      expect(db.listNotificationChannels(other)).toHaveLength(1)
    })
  })

  describe('recordChannelDispatchResult', () => {
    it('sets last_sent_at and last_error', () => {
      const ch = db.addNotificationChannel(instanceId, 'slack', 'x', 'https://hooks.slack.com/services/X')
      db.recordChannelDispatchResult(ch.id, 'HTTP 500 something')
      const after = db.listNotificationChannels(instanceId)[0]
      expect(after.last_error).toBe('HTTP 500 something')
      expect(after.last_sent_at).not.toBeNull()

      db.recordChannelDispatchResult(ch.id, null)
      const cleared = db.listNotificationChannels(instanceId)[0]
      expect(cleared.last_error).toBeNull()
    })
  })
})
