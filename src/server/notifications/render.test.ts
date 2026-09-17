import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { renderEvent } from './render.js'
import type { ScannerActionEvent } from './types.js'

function makeEvent(overrides: Partial<ScannerActionEvent> = {}): ScannerActionEvent {
  return {
    kind: 'scanner_action',
    instanceId: '1',
    instanceUrl: 'https://mastodon.example',
    action: 'suspended',
    source: 'scanner',
    trigger: null,
    accountId: '123456',
    username: 'spambot',
    score: 75,
    rawScore: 75,
    reasons: ['suspicious username', 'no avatar'],
    beforeState: null,
    thresholds: null,
    actorUsername: null,
    ...overrides,
  }
}

describe('renderEvent', () => {
  beforeEach(() => { delete process.env.APP_URL })
  afterEach(() => { delete process.env.APP_URL })

  it('builds title with emoji, verb, username, and hostname', () => {
    const msg = renderEvent(makeEvent())
    expect(msg.title).toBe('🚫 Suspended @spambot on mastodon.example')
  })

  it('builds summary without emoji', () => {
    const msg = renderEvent(makeEvent())
    expect(msg.summary).toBe('Suspended @spambot on mastodon.example')
  })

  it('uses accountId as identifier when username is null', () => {
    const msg = renderEvent(makeEvent({ username: null }))
    expect(msg.title).toContain('123456')
    expect(msg.title).not.toContain('@')
  })

  it('strips path from instanceUrl, keeping only hostname', () => {
    const msg = renderEvent(makeEvent({ instanceUrl: 'https://social.example/some/path' }))
    expect(msg.title).toContain('social.example')
    expect(msg.title).not.toContain('/some/path')
  })

  describe('action colors and verbs', () => {
    it.each([
      ['suspended',   'red',    'Suspended'],
      ['frozen',      'yellow', 'Froze'],
      ['silenced',    'orange', 'Silenced'],
      ['sensitized',  'orange', 'Marked sensitive'],
      ['unsuspended', 'blue',   'Unsuspended'],
      ['unfrozen',    'blue',   'Unfroze'],
      ['unsilenced',  'blue',   'Unsilenced'],
      ['approved',    'blue',   'Approved'],
      ['rejected',    'gray',   'Rejected'],
    ] as const)('%s → color=%s, verb=%s', (action, color, verb) => {
      const msg = renderEvent(makeEvent({ action: action as ScannerActionEvent['action'] }))
      expect(msg.color).toBe(color)
      expect(msg.title).toContain(verb)
    })

    it('unknown action falls back to gray with the raw action name', () => {
      const msg = renderEvent(makeEvent({ action: 'nuked' as ScannerActionEvent['action'] }))
      expect(msg.color).toBe('gray')
      expect(msg.title).toContain('nuked')
    })
  })

  describe('scoreLine', () => {
    it('shows score when raw equals score', () => {
      expect(renderEvent(makeEvent({ score: 75, rawScore: 75 })).scoreLine).toBe('Score: 75')
    })
    it('shows both when raw differs from score', () => {
      expect(renderEvent(makeEvent({ score: 75, rawScore: 90 })).scoreLine).toBe('Score: 75 (raw 90)')
    })
    it('is null when score is null', () => {
      expect(renderEvent(makeEvent({ score: null, rawScore: null })).scoreLine).toBeNull()
    })
  })

  describe('thresholdLine', () => {
    it('includes all three thresholds', () => {
      const msg = renderEvent(makeEvent({ thresholds: { silence: 30, freeze: 50, suspend: 70 } }))
      expect(msg.thresholdLine).toContain('silence 30')
      expect(msg.thresholdLine).toContain('freeze 50')
      expect(msg.thresholdLine).toContain('suspend 70')
    })
    it('is null when thresholds are null', () => {
      expect(renderEvent(makeEvent({ thresholds: null })).thresholdLine).toBeNull()
    })
  })

  describe('beforeStateLine', () => {
    it('lists active flags from before state', () => {
      const msg = renderEvent(makeEvent({
        beforeState: { suspended: true, silenced: false, disabled: false, approved: true, confirmed: true },
      }))
      expect(msg.beforeStateLine).toBe('Previously: suspended')
    })
    it('lists multiple flags', () => {
      const msg = renderEvent(makeEvent({
        beforeState: { suspended: true, silenced: true, disabled: false, approved: true, confirmed: true },
      }))
      expect(msg.beforeStateLine).toContain('suspended')
      expect(msg.beforeStateLine).toContain('silenced')
    })
    it('is null when no flags are set', () => {
      const msg = renderEvent(makeEvent({
        beforeState: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
      }))
      expect(msg.beforeStateLine).toBeNull()
    })
    it('is null when beforeState is null', () => {
      expect(renderEvent(makeEvent({ beforeState: null })).beforeStateLine).toBeNull()
    })
  })

  describe('sourceLine', () => {
    it('labels scanner source with no trigger recorded', () => {
      expect(renderEvent(makeEvent({ source: 'scanner', trigger: null })).sourceLine).toBe('Source: scanner (automated)')
    })
    it('labels scanner source triggered by the interval poller', () => {
      expect(renderEvent(makeEvent({ source: 'scanner', trigger: 'interval' })).sourceLine).toBe('Source: scanner (interval)')
    })
    it('labels scanner source triggered by a webhook', () => {
      expect(renderEvent(makeEvent({ source: 'scanner', trigger: 'webhook' })).sourceLine).toBe('Source: scanner (webhook)')
    })
    it('labels scanner source triggered manually', () => {
      expect(renderEvent(makeEvent({ source: 'scanner', trigger: 'manual' })).sourceLine).toBe('Source: scanner (manual run)')
    })
    it('labels scanner source triggered via the bot API', () => {
      expect(renderEvent(makeEvent({ source: 'scanner', trigger: 'api' })).sourceLine).toBe('Source: scanner (API)')
    })
    it('labels admin source with actor username', () => {
      const msg = renderEvent(makeEvent({ source: 'admin', actorUsername: 'moderator' }))
      expect(msg.sourceLine).toContain('@moderator')
    })
    it('labels admin source without actor username', () => {
      const msg = renderEvent(makeEvent({ source: 'admin', actorUsername: null }))
      expect(msg.sourceLine).toBe('Source: admin (manual)')
    })
  })

  describe('reasons', () => {
    it('includes up to 12 reasons', () => {
      const reasons = Array.from({ length: 15 }, (_, i) => `reason-${i}`)
      expect(renderEvent(makeEvent({ reasons })).reasons).toHaveLength(12)
    })
    it('returns empty array for null reasons', () => {
      expect(renderEvent(makeEvent({ reasons: null })).reasons).toEqual([])
    })
    it('returns empty array for empty reasons', () => {
      expect(renderEvent(makeEvent({ reasons: [] })).reasons).toEqual([])
    })
  })

  describe('link', () => {
    it('generates an account link when APP_URL is set', () => {
      process.env.APP_URL = 'https://app.example.com'
      const msg = renderEvent(makeEvent())
      expect(msg.link).toBe('https://app.example.com/mastodon.example/accounts/123456')
    })
    it('is null when APP_URL is not set', () => {
      expect(renderEvent(makeEvent()).link).toBeNull()
    })
    it('is null when APP_URL is malformed', () => {
      process.env.APP_URL = 'not a url'
      expect(renderEvent(makeEvent()).link).toBeNull()
    })
  })

  it('throws for an unknown event kind', () => {
    expect(() => renderEvent({ ...makeEvent(), kind: 'unknown' as 'scanner_action' })).toThrow()
  })

  describe('account_registered', () => {
    it('builds a title and summary for a new signup', () => {
      const msg = renderEvent({
        kind: 'account_registered',
        instanceId: '1',
        instanceUrl: 'https://mastodon.example',
        accountId: '123456',
        username: 'newuser',
      })
      expect(msg.title).toBe('🆕 New account @newuser on mastodon.example')
      expect(msg.summary).toBe('New account @newuser registered on mastodon.example')
      expect(msg.sourceLine).toBe('Source: signup webhook')
      expect(msg.color).toBe('blue')
      expect(msg.scoreLine).toBeNull()
    })

    it('falls back to accountId when username is null', () => {
      const msg = renderEvent({
        kind: 'account_registered',
        instanceId: '1',
        instanceUrl: 'https://mastodon.example',
        accountId: '123456',
        username: null,
      })
      expect(msg.title).toContain('123456')
      expect(msg.title).not.toContain('@')
    })

    it('generates an account link when APP_URL is set', () => {
      process.env.APP_URL = 'https://app.example.com'
      const msg = renderEvent({
        kind: 'account_registered',
        instanceId: '1',
        instanceUrl: 'https://mastodon.example',
        accountId: '123456',
        username: 'newuser',
      })
      expect(msg.link).toBe('https://app.example.com/mastodon.example/accounts/123456')
    })
  })

  describe('iftas_sync_error', () => {
    it('builds a title and summary naming the host and list', () => {
      const msg = renderEvent({
        kind: 'iftas_sync_error',
        instanceId: '1',
        instanceUrl: 'https://mastodon.example',
        listId: 'dni',
        message: 'Mastodon GET /api/v1/admin/domain_blocks → 401',
      })
      expect(msg.title).toBe('⚠️ IFTAS sync failing on mastodon.example')
      expect(msg.summary).toContain('mastodon.example')
      expect(msg.summary).toContain('dni')
      expect(msg.sourceLine).toBe('List: dni')
      expect(msg.color).toBe('red')
      expect(msg.reasons).toEqual(['Mastodon GET /api/v1/admin/domain_blocks → 401'])
      expect(msg.link).toBeNull()
    })
  })
})
