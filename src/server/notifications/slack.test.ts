import { describe, it, expect } from 'vitest'
import { buildSlackPayload } from './slack.js'
import { buildZulipPayload } from './zulip.js'
import type { RenderedMessage } from './types.js'

function makeMsg(overrides: Partial<RenderedMessage> = {}): RenderedMessage {
  return {
    title: 'Suspended @spambot on mastodon.example',
    summary: 'Suspended @spambot on mastodon.example',
    reasons: ['suspicious username', 'no avatar'],
    scoreLine: 'Score: 75',
    thresholdLine: 'Thresholds: S:50/F:60/X:70',
    beforeStateLine: 'Previously: active',
    sourceLine: 'Source: scanner',
    link: 'https://mastodon.example/admin/accounts/123',
    color: 'red',
    ...overrides,
  }
}

type Attachment = {
  color: string
  title: string
  title_link?: string
  fields: Array<{ title: string; value: string; short: boolean }>
  fallback: string
}

function attachment(msg: RenderedMessage): Attachment {
  return (buildSlackPayload(msg).attachments as Attachment[])[0]
}

describe('buildSlackPayload', () => {
  it('returns a text field and an attachments array with one item', () => {
    const payload = buildSlackPayload(makeMsg())
    expect(typeof payload.text).toBe('string')
    expect((payload.attachments as unknown[]).length).toBe(1)
  })

  it.each([
    ['red',    '#dc2626'],
    ['orange', '#ea580c'],
    ['yellow', '#ca8a04'],
    ['blue',   '#2563eb'],
    ['gray',   '#6b7280'],
  ] as const)('maps color %s to hex string %s', (color, expected) => {
    expect(attachment(makeMsg({ color })).color).toBe(expected)
  })

  it('sets title_link from link', () => {
    expect(attachment(makeMsg({ link: 'https://example.com/link' })).title_link).toBe('https://example.com/link')
  })

  it('omits title_link when link is null', () => {
    expect(attachment(makeMsg({ link: null })).title_link).toBeUndefined()
  })

  it('sets fallback to the escaped summary', () => {
    const msg = makeMsg({ summary: 'Hello <world>' })
    const a = attachment(msg)
    expect(a.fallback).toBe('Hello &lt;world&gt;')
  })

  describe('escaping (slackEscape)', () => {
    it('escapes & < > in the top-level text field', () => {
      const payload = buildSlackPayload(makeMsg({ summary: 'A&B <tag> and >arrow' }))
      expect(payload.text).toBe('A&amp;B &lt;tag&gt; and &gt;arrow')
    })

    it('escapes < > & in the attachment title', () => {
      const a = attachment(makeMsg({ title: 'User <@channel> joined' }))
      expect(a.title).toContain('&lt;@channel&gt;')
    })

    it('escapes < > in reason strings (prevents Slack link injection)', () => {
      const a = attachment(makeMsg({ reasons: ['<https://evil.com|click me>'] }))
      const f = a.fields.find(x => x.title === 'Reasons')!
      expect(f.value).toContain('&lt;')
      expect(f.value).not.toContain('<https://evil.com|click me>')
    })

    it('escapes & in sourceLine', () => {
      const a = attachment(makeMsg({ sourceLine: 'Source: admin & scanner' }))
      const f = a.fields.find(x => x.title === 'Source')!
      expect(f.value).toContain('admin &amp; scanner')
    })
  })

  describe('clamping', () => {
    it('truncates text over 256 chars with ellipsis', () => {
      const payload = buildSlackPayload(makeMsg({ summary: 'x'.repeat(300) }))
      expect((payload.text as string).length).toBe(256)
      expect((payload.text as string).endsWith('…')).toBe(true)
    })

    it('truncates Reasons field value over 1024 chars with ellipsis', () => {
      const a = attachment(makeMsg({ reasons: ['x'.repeat(1100)] }))
      const f = a.fields.find(x => x.title === 'Reasons')!
      expect(f.value.length).toBe(1024)
      expect(f.value.endsWith('…')).toBe(true)
    })
  })

  describe('optional fields', () => {
    it('omits Score field when scoreLine is null', () => {
      expect(attachment(makeMsg({ scoreLine: null })).fields.some(f => f.title === 'Score')).toBe(false)
    })

    it('omits Thresholds field when thresholdLine is null', () => {
      expect(attachment(makeMsg({ thresholdLine: null })).fields.some(f => f.title === 'Thresholds')).toBe(false)
    })

    it('omits Previously field when beforeStateLine is null', () => {
      expect(attachment(makeMsg({ beforeStateLine: null })).fields.some(f => f.title === 'Previously')).toBe(false)
    })

    it('omits Reasons field when reasons array is empty', () => {
      expect(attachment(makeMsg({ reasons: [] })).fields.some(f => f.title === 'Reasons')).toBe(false)
    })

    it('always includes the Source field', () => {
      const msg = makeMsg({ reasons: [], scoreLine: null, thresholdLine: null, beforeStateLine: null })
      expect(attachment(msg).fields.some(f => f.title === 'Source')).toBe(true)
    })
  })

  describe('field label prefix stripping', () => {
    it('strips "Score: " prefix from scoreLine value', () => {
      const f = attachment(makeMsg({ scoreLine: 'Score: 75/100' })).fields.find(x => x.title === 'Score')!
      expect(f.value).toBe('75/100')
    })

    it('strips "Source: " prefix from sourceLine value', () => {
      const f = attachment(makeMsg({ sourceLine: 'Source: scanner' })).fields.find(x => x.title === 'Source')!
      expect(f.value).toBe('scanner')
    })
  })
})

describe('buildZulipPayload', () => {
  it('produces an identical payload to buildSlackPayload for ordinary content (Zulip accepts Slack-compat webhooks)', () => {
    const msg = makeMsg()
    expect(buildZulipPayload(msg)).toEqual(buildSlackPayload(msg))
  })

  it('defangs Zulip wildcard mentions and markdown links in every text field', () => {
    const hostile = '@**all** see [here](https://evil.example)'
    const msg = makeMsg({
      title: hostile, summary: hostile, reasons: [hostile], scoreLine: hostile,
      thresholdLine: hostile, beforeStateLine: hostile, sourceLine: hostile,
    })
    const json = JSON.stringify(buildZulipPayload(msg))
    expect(json).not.toContain('**')
    expect(json).not.toContain('[here]')
  })

  it('keeps the link this app built intact', () => {
    const msg = makeMsg({ link: 'https://app.example/host/accounts/1' })
    const attachment = (buildZulipPayload(msg).attachments as { title_link?: string }[])[0]
    expect(attachment.title_link).toBe('https://app.example/host/accounts/1')
  })
})
