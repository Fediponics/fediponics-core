// Property tests: one key per server, whichever spelling arrives, and the
// sign-in and bot-scanner paths agree on that key.
import net from 'net'
import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { canonicalInstanceUrl, normalizeHttpsInstanceUrl } from './instance-lock.js'

const RUNS = { numRuns: 2000 }

const tricky = fc.constantFrom(
  '/', '\\', ':', '@', '.', '%', '?', '#', ' ', '\t', '\n', '%2f', '%40', '%2e', 'evil.com', ':443', ':80', ':8443', '..', '[', ']',
)
const junk = fc.array(tricky, { maxLength: 6 }).map(p => p.join(''))
const port = fc.oneof(fc.constant(''), fc.integer({ min: 1, max: 65535 }).map(p => `:${p}`))
// Arbitrary input built around a real domain, so the parser accepts a useful share of it.
const raw = fc.tuple(fc.constantFrom('', 'https://', 'http://', 'HTTPS://', 'ftp://'), junk, fc.domain(), port, junk)
  .map(([scheme, pre, host, p, post]) => `${scheme}${pre}${host}${p}${post}`)
// Ways the same https server can be written.
const spellings = (host: string) => [
  host, host.toUpperCase(), `${host}.`, `${host}/`, `${host}:443`, `https://${host}`, `HTTPS://${host.toUpperCase()}./`, `  https://${host}:443/  `,
]

describe('canonicalInstanceUrl — properties', () => {
  it('is idempotent', () => {
    fc.assert(fc.property(fc.oneof(raw, fc.string()), (r) => {
      const c = canonicalInstanceUrl(r)
      if (c !== null) expect(canonicalInstanceUrl(c)).toBe(c)
    }), RUNS)
  })

  it('never returns credentials, a path, a query or a fragment', () => {
    fc.assert(fc.property(fc.oneof(raw, fc.string()), (r) => {
      const c = canonicalInstanceUrl(r)
      if (c === null) return
      const u = new URL(c)
      expect(['http:', 'https:']).toContain(u.protocol)
      expect(u.username + u.password + u.search + u.hash).toBe('')
      expect(u.pathname).toBe('/')
      expect(c).toBe(`${u.protocol}//${u.host}`)
    }), RUNS)
  })

  // Catches `good.social@evil.com`, where a reader and the parser see different hosts.
  it('only accepts input whose host is the first thing a reader sees', () => {
    fc.assert(fc.property(fc.oneof(raw, fc.string()), (r) => {
      const c = canonicalInstanceUrl(r)
      // `0` or `2130706433` become dotted IPs; the SSRF guard covers those.
      if (c === null || net.isIPv4(new URL(c).hostname)) return
      // Drop what the parser ignores: tabs and newlines, extra slashes, an empty `user@`.
      const shown = r.trim().replace(/[\t\n\r]/g, '').replace(/^https?:/i, '').replace(/^[/\\]+/, '').replace(/^:?@/, '').toLowerCase()
      expect(shown.startsWith(new URL(c).hostname), `${JSON.stringify(r)} -> ${c}`).toBe(true)
    }), RUNS)
  })

  it('gives every spelling of one server the same key', () => {
    fc.assert(fc.property(fc.domain(), (host) => {
      const expected = `https://${new URL(`https://${host}`).hostname.replace(/\.+$/, '')}`
      for (const s of spellings(host)) expect(canonicalInstanceUrl(s), s).toBe(expected)
    }), RUNS)
  })

  it('keeps different servers apart', () => {
    fc.assert(fc.property(fc.domain(), fc.domain(), (a, b) => {
      fc.pre(a.toLowerCase() !== b.toLowerCase())
      expect(canonicalInstanceUrl(a)).not.toBe(canonicalInstanceUrl(b))
    }), RUNS)
  })
})

describe('normalizeHttpsInstanceUrl — properties', () => {
  it('agrees with canonicalInstanceUrl on any https URL sign-in would accept', () => {
    fc.assert(fc.property(raw, (r) => {
      const c = canonicalInstanceUrl(r)
      fc.pre(c !== null && c.startsWith('https://') && /^https:\/\//i.test(r.trim()))
      expect(normalizeHttpsInstanceUrl(r.trim())).toBe(c)
    }), RUNS)
  })

  it('names the same host the URL parser connects to, and never anything but https', () => {
    fc.assert(fc.property(fc.oneof(raw, fc.string()), (r) => {
      const n = normalizeHttpsInstanceUrl(r)
      if (n === null) return
      const parsed = new URL(r)
      expect(parsed.protocol).toBe('https:')
      expect(new URL(n).host).toBe(parsed.host.replace(/\.+(?=:|$)/, ''))
    }), RUNS)
  })
})
