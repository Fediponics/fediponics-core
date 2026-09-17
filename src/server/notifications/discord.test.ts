import { describe, it, expect } from 'vitest'
import { buildDiscordPayload } from './discord.js'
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

type Embed = { title: string; url?: string; color: number; fields: Array<{ name: string; value: string; inline?: boolean }> }

function embed(msg: RenderedMessage): Embed {
  return (buildDiscordPayload(msg).embeds as Embed[])[0]
}

describe('buildDiscordPayload', () => {
  it('wraps the message in a single embed', () => {
    const payload = buildDiscordPayload(makeMsg())
    expect((payload.embeds as unknown[]).length).toBe(1)
  })

  it('sets allowed_mentions.parse to [] to block @everyone / @here injection', () => {
    expect(buildDiscordPayload(makeMsg()).allowed_mentions).toEqual({ parse: [] })
  })

  it.each([
    ['red',    0xdc2626],
    ['orange', 0xea580c],
    ['yellow', 0xca8a04],
    ['blue',   0x2563eb],
    ['gray',   0x6b7280],
  ] as const)('maps color %s to integer 0x%x', (color, expected) => {
    expect(embed(makeMsg({ color })).color).toBe(expected)
  })

  it('sets embed url from link', () => {
    expect(embed(makeMsg({ link: 'https://example.com/link' })).url).toBe('https://example.com/link')
  })

  it('omits embed url when link is null', () => {
    expect(embed(makeMsg({ link: null })).url).toBeUndefined()
  })

  describe('escaping (discordEscape)', () => {
    it.each(['*', '_', '`', '~', '|', '>', '[', ']', '(', ')', '\\'])(
      'escapes %s in the embed title to prevent markdown injection',
      (char) => {
        const e = embed(makeMsg({ title: `A${char}B` }))
        expect(e.title).toContain(`\\${char}`)
      },
    )

    it('escapes a hostile [text](url) link in the title', () => {
      const e = embed(makeMsg({ title: '[evil link](https://evil.com)' }))
      expect(e.title).not.toContain('[evil link](https://evil.com)')
      expect(e.title).toContain('\\[evil link\\]')
    })

    it('escapes markdown in reason strings', () => {
      const e = embed(makeMsg({ reasons: ['**bold** `code`'] }))
      const f = e.fields.find(x => x.name === 'Reasons')!
      expect(f.value).toContain('\\*\\*bold\\*\\*')
      expect(f.value).toContain('\\`code\\`')
    })

    it('escapes markdown in sourceLine', () => {
      const e = embed(makeMsg({ sourceLine: 'Source: @admin_[bot]' }))
      const f = e.fields.find(x => x.name === 'Source')!
      expect(f.value).toContain('\\[bot\\]')
    })
  })

  describe('clamping', () => {
    it('truncates a title over 256 chars and appends ellipsis', () => {
      const e = embed(makeMsg({ title: 'x'.repeat(300) }))
      expect(e.title.length).toBe(256)
      expect(e.title.endsWith('…')).toBe(true)
    })

    it('does not truncate a title of exactly 256 chars', () => {
      const e = embed(makeMsg({ title: 'x'.repeat(256) }))
      expect(e.title.length).toBe(256)
      expect(e.title.endsWith('…')).toBe(false)
    })

    it('truncates a Reasons field value over 1024 chars and appends ellipsis', () => {
      const e = embed(makeMsg({ reasons: ['x'.repeat(1100)] }))
      const f = e.fields.find(x => x.name === 'Reasons')!
      expect(f.value.length).toBe(1024)
      expect(f.value.endsWith('…')).toBe(true)
    })
  })

  describe('optional fields', () => {
    it('omits Score field when scoreLine is null', () => {
      expect(embed(makeMsg({ scoreLine: null })).fields.some(f => f.name === 'Score')).toBe(false)
    })

    it('omits Thresholds field when thresholdLine is null', () => {
      expect(embed(makeMsg({ thresholdLine: null })).fields.some(f => f.name === 'Thresholds')).toBe(false)
    })

    it('omits Previously field when beforeStateLine is null', () => {
      expect(embed(makeMsg({ beforeStateLine: null })).fields.some(f => f.name === 'Previously')).toBe(false)
    })

    it('omits Reasons field when reasons array is empty', () => {
      expect(embed(makeMsg({ reasons: [] })).fields.some(f => f.name === 'Reasons')).toBe(false)
    })

    it('always includes the Source field regardless of other optional fields', () => {
      const msg = makeMsg({ reasons: [], scoreLine: null, thresholdLine: null, beforeStateLine: null })
      expect(embed(msg).fields.some(f => f.name === 'Source')).toBe(true)
    })
  })

  describe('field label prefix stripping', () => {
    it('strips "Score: " prefix from scoreLine value', () => {
      const f = embed(makeMsg({ scoreLine: 'Score: 75/100' })).fields.find(x => x.name === 'Score')!
      expect(f.value).toBe('75/100')
    })

    it('strips "Thresholds: " prefix from thresholdLine value', () => {
      const f = embed(makeMsg({ thresholdLine: 'Thresholds: S:50/F:60/X:70' })).fields.find(x => x.name === 'Thresholds')!
      expect(f.value).toBe('S:50/F:60/X:70')
    })

    it('strips "Previously: " prefix from beforeStateLine value', () => {
      const f = embed(makeMsg({ beforeStateLine: 'Previously: active' })).fields.find(x => x.name === 'Previously')!
      expect(f.value).toBe('active')
    })

    it('strips "Source: " prefix from sourceLine value', () => {
      const f = embed(makeMsg({ sourceLine: 'Source: scanner' })).fields.find(x => x.name === 'Source')!
      expect(f.value).toBe('scanner')
    })
  })
})
