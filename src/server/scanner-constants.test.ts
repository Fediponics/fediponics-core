import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { isDisposableDomain, isAltDisposableDomain, isDomainInSet, isAliasProviderDomain } from './scanner-constants.js'

describe('isAliasProviderDomain', () => {
  it('matches a listed alias-provider domain', () => {
    expect(isAliasProviderDomain('privaterelay.appleid.com')).toBe(true)
    expect(isAliasProviderDomain('duck.com')).toBe(true)
  })

  it('matches a premium subdomain of a listed parent domain', () => {
    // The whole point of the mozmail.com entry is *.mozmail.com premium relays.
    expect(isAliasProviderDomain('abc123.mozmail.com')).toBe(true)
  })

  it('is case-insensitive', () => {
    expect(isAliasProviderDomain('AnonAddy.com')).toBe(true)
  })

  it('does not match an unrelated or lookalike domain', () => {
    expect(isAliasProviderDomain('gmail.com')).toBe(false)
    expect(isAliasProviderDomain('notmozmail.com')).toBe(false)
    expect(isAliasProviderDomain('')).toBe(false)
  })
})

describe('isDisposableDomain', () => {
  it('returns true for a known disposable domain', () => {
    expect(isDisposableDomain('guerrillamail.com')).toBe(true)
  })

  it('returns true for a subdomain of a listed domain', () => {
    expect(isDisposableDomain('foo.guerrillamail.com')).toBe(true)
  })

  it('returns true for a deep subdomain of a listed multi-part entry', () => {
    // 0-mailer.dynv6.net is listed directly; a subdomain of it should also match
    expect(isDisposableDomain('user.0-mailer.dynv6.net')).toBe(true)
  })

  it('is case-insensitive', () => {
    expect(isDisposableDomain('GuerrillaMAIL.COM')).toBe(true)
  })

  it('returns false for a legitimate email domain', () => {
    expect(isDisposableDomain('gmail.com')).toBe(false)
  })

  it('returns false for a domain that contains a disposable name only as a substring', () => {
    expect(isDisposableDomain('notguerrillamail.com')).toBe(false)
  })

  it('returns false for a single-label input (no dot)', () => {
    // Loop condition is i < labels.length - 1, so a single label never iterates
    expect(isDisposableDomain('guerrillamail')).toBe(false)
  })

  it('returns false for an empty string', () => {
    expect(isDisposableDomain('')).toBe(false)
  })
})

describe('isDomainInSet', () => {
  const set = new Set(['mailinator.com', 'trashmail.io'])

  it('matches an exact entry', () => {
    expect(isDomainInSet('mailinator.com', set)).toBe(true)
  })

  it('matches a subdomain of a listed domain', () => {
    expect(isDomainInSet('foo.mailinator.com', set)).toBe(true)
  })

  it('matches a deep subdomain', () => {
    expect(isDomainInSet('a.b.mailinator.com', set)).toBe(true)
  })

  it('is case-insensitive', () => {
    expect(isDomainInSet('FOO.Mailinator.COM', set)).toBe(true)
  })

  it('returns false for a domain that only shares a suffix substring', () => {
    expect(isDomainInSet('notmailinator.com', set)).toBe(false)
  })

  it('returns false for an unrelated domain', () => {
    expect(isDomainInSet('gmail.com', set)).toBe(false)
  })

  it('returns false for a single-label input', () => {
    expect(isDomainInSet('mailinator', set)).toBe(false)
  })

  it('returns false for an empty string', () => {
    expect(isDomainInSet('', set)).toBe(false)
  })

  it('returns false when the set is empty', () => {
    expect(isDomainInSet('mailinator.com', new Set())).toBe(false)
  })
})

// Refreshes smaller than half the list in use are rejected, so a realistic
// replacement has to be about as large as the bundled lists.
function fullSizeList(...extra: string[]): string {
  return [...extra, ...Array.from({ length: 80_000 }, (_, i) => `filler-${i}.example`)].join('\n')
}

describe('loadDisposableDomains', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn())
    vi.resetModules()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function importFresh() {
    return import('./scanner-constants.js')
  }

  it('replaces the domain set on successful fetch', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(fullSizeList('fetched-only.example', '# comment'), { status: 200 }))
    const { loadDisposableDomains: load, isDisposableDomain: isDis } = await importFresh()
    await load()
    expect(isDis('fetched-only.example')).toBe(true)
    expect(isDis('guerrillamail.com')).toBe(false)
  })

  it('drops entries covering mainstream providers, their MX hosts, or a public suffix above them', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(fullSizeList('gmail.com', 'Google.com', 'co.uk', 'com', 'bad.example'), { status: 200 }))
    const { loadDisposableDomains: load, isDisposableDomain: isDis } = await importFresh()
    await load()
    expect(isDis('bad.example')).toBe(true)
    expect(isDis('gmail.com')).toBe(false)
    expect(isDis('gmail-smtp-in.l.google.com')).toBe(false)
    expect(isDis('hotmail.co.uk')).toBe(false)
  })

  it('keeps the existing set when the fetched list is less than half its size', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('fetched-only.example\n', { status: 200 }))
    const { loadDisposableDomains: load, isDisposableDomain: isDis } = await importFresh()
    await load()
    expect(isDis('fetched-only.example')).toBe(false)
    expect(isDis('guerrillamail.com')).toBe(true)
  })

  it('keeps the existing set when fetch fails', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('network error'))
    const { loadDisposableDomains: load, isDisposableDomain: isDis } = await importFresh()
    await load()
    expect(isDis('guerrillamail.com')).toBe(true)
  })

  it('keeps the existing set when the server returns a non-ok status', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 503 }))
    const { loadDisposableDomains: load, isDisposableDomain: isDis } = await importFresh()
    await load()
    expect(isDis('guerrillamail.com')).toBe(true)
  })
})

describe('loadDisposableAltDomains', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn())
    vi.resetModules()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function importFresh() {
    return import('./scanner-constants.js')
  }

  it('replaces the alt domain set on successful fetch', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(fullSizeList('alt-only.example'), { status: 200 }))
    const { loadDisposableAltDomains: load, isAltDisposableDomain: isAlt } = await importFresh()
    await load()
    expect(isAlt('alt-only.example')).toBe(true)
  })

  it('keeps the existing alt set when the fetched list is less than half its size', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('alt-only.example\n', { status: 200 }))
    const { loadDisposableAltDomains: load, isAltDisposableDomain: isAlt } = await importFresh()
    await load()
    expect(isAlt('alt-only.example')).toBe(false)
  })

  it('keeps the existing alt set when fetch fails', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('network error'))
    const { loadDisposableAltDomains: load, isAltDisposableDomain: isAlt } = await importFresh()
    const before = isAlt('guerrillamail.com')
    await load()
    expect(isAlt('guerrillamail.com')).toBe(before)
  })

  it('keeps the existing alt set when the server returns a non-ok status', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 503 }))
    const { loadDisposableAltDomains: load, isAltDisposableDomain: isAlt } = await importFresh()
    const before = isAlt('guerrillamail.com')
    await load()
    expect(isAlt('guerrillamail.com')).toBe(before)
  })
})

// isAltDisposableDomain is exercised via loadDisposableAltDomains above;
// verify the bundled alt file contains at least one well-known domain.
describe('isAltDisposableDomain (bundled file)', () => {
  it('returns true for a domain present in the bundled alt list', () => {
    // guerrillamail.com appears in both lists
    expect(isAltDisposableDomain('guerrillamail.com')).toBe(true)
  })

  it('returns false for a legitimate domain', () => {
    expect(isAltDisposableDomain('gmail.com')).toBe(false)
  })
})
