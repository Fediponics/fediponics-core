import { describe, expect, it } from 'vitest'
import { buildMatrixContent } from './matrix.js'
import type { RenderedMessage } from './types.js'

function baseMsg(overrides: Partial<RenderedMessage> = {}): RenderedMessage {
  return {
    title: '🚫 Suspended @alice on example.social',
    summary: 'Suspended @alice on example.social',
    reasons: [],
    scoreLine: 'Score: 95',
    thresholdLine: 'Thresholds: silence 70 · freeze 85 · suspend 95',
    beforeStateLine: null,
    sourceLine: 'Source: scanner (automated)',
    link: null,
    color: 'red',
    ...overrides,
  }
}

describe('buildMatrixContent', () => {
  it('produces an m.notice with matching plaintext and HTML bodies', () => {
    const c = buildMatrixContent(baseMsg({ reasons: ['Disposable email', 'IPQS fraud 92'] }))
    expect(c.msgtype).toBe('m.notice')
    expect(c.format).toBe('org.matrix.custom.html')
    const body = c.body as string
    const html = c.formatted_body as string
    expect(body).toContain('Suspended @alice')
    expect(body).toContain('• Disposable email')
    expect(html).toContain('<strong>')
    // Uses list markup, never a table (ElementX mobile drops <table>).
    expect(html).toContain('<ul>')
    expect(html).not.toContain('<table')
    expect(html).toContain('<li>Disposable email</li>')
    expect(html).toContain('Score: 95')
  })

  it('declares no intentional mentions, so a quoted "@room" never pings the room', () => {
    const c = buildMatrixContent(baseMsg({ reasons: ['Display name shared with another account in this scan batch ("@room") (+10)'] }))
    expect(c['m.mentions']).toEqual({})
  })

  it('HTML-escapes user-controlled strings to prevent injection', () => {
    const c = buildMatrixContent(baseMsg({
      title: 'Suspended @<img src=x> on example.social',
      reasons: ['bio: <script>alert(1)</script> & "quotes"'],
    }))
    const html = c.formatted_body as string
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('&amp;')
    expect(html).toContain('&quot;')
  })

  it('renders the title as a link when a link is present', () => {
    const c = buildMatrixContent(baseMsg({ link: 'https://app.test/example.social/accounts/a1' }))
    const html = c.formatted_body as string
    expect(html).toContain('<a href="https://app.test/example.social/accounts/a1">')
    expect(c.body as string).toContain('https://app.test/example.social/accounts/a1')
  })

  it('omits the reasons section when there are no reasons', () => {
    const c = buildMatrixContent(baseMsg({ reasons: [] }))
    expect(c.formatted_body as string).not.toContain('Reasons')
  })
})
