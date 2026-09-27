// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { sanitizeHtml } from './sanitize.ts'

describe('sanitizeHtml', () => {
  it('passes through Mastodon-typical markup unchanged', () => {
    const html = '<p>Hello <a href="https://example.com" rel="nofollow" target="_blank">world</a></p>'
    expect(sanitizeHtml(html)).toBe(html)
  })

  it('strips script tags entirely', () => {
    const result = sanitizeHtml('<p>hi</p><script>alert(1)</script>')
    expect(result).not.toContain('<script')
    expect(result).not.toContain('alert')
    expect(result).toContain('<p>hi</p>')
  })

  it('strips inline event handler attributes', () => {
    const result = sanitizeHtml('<img src="x.png" onerror="alert(1)" alt="x">')
    expect(result).not.toContain('onerror')
    expect(result).not.toContain('alert')
  })

  it('strips javascript: URLs from href', () => {
    const result = sanitizeHtml('<a href="javascript:alert(1)">click</a>')
    expect(result).not.toContain('javascript:')
  })

  it('strips disallowed tags like form and input', () => {
    const result = sanitizeHtml('<form><input type="text"></form><p>safe</p>')
    expect(result).not.toContain('<form')
    expect(result).not.toContain('<input')
    expect(result).toContain('<p>safe</p>')
  })

  it('strips disallowed tags like svg and table', () => {
    const result = sanitizeHtml('<svg onload="alert(1)"></svg><table><tr><td>x</td></tr></table>')
    expect(result).not.toContain('<svg')
    expect(result).not.toContain('<table')
  })

  it('strips disallowed attributes like style', () => {
    const result = sanitizeHtml('<p style="background:url(evil)">text</p>')
    expect(result).not.toContain('style=')
  })

  it('allows the documented tag and attribute set', () => {
    const html = '<p><strong>bold</strong> <em>em</em> <s>strike</s> <del>del</del></p>' +
      '<pre><code>code</code></pre><blockquote>quote</blockquote>' +
      '<ul><li>one</li></ul><ol><li>two</li></ol>' +
      '<img src="a.png" alt="a" class="emoji">'
    const result = sanitizeHtml(html)
    for (const tag of ['strong', 'em', 's', 'del', 'pre', 'code', 'blockquote', 'ul', 'li', 'ol', 'img']) {
      expect(result).toContain(`<${tag}`)
    }
  })

  it('keeps only the class names Mastodon emits', () => {
    const result = sanitizeHtml('<span class="h-card"><a class="u-url mention fixed inset-0 z-50" href="https://x.example">@a</a></span><p class="h-screen">x</p>')
    expect(result).toContain('class="h-card"')
    expect(result).toContain('class="u-url mention"')
    expect(result).not.toMatch(/fixed|inset-0|z-50|h-screen/)
    expect(result).toContain('<p>x</p>')
  })

  it('handles empty input', () => {
    expect(sanitizeHtml('')).toBe('')
  })
})
