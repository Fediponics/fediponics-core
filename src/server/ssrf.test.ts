import { describe, it, expect, vi, afterEach } from 'vitest'
import dns from 'dns'
import dnsPromises from 'dns/promises'
import {
  isPrivateIp,
  isPrivateHost,
  assertPublicHostname,
  hardenedLookup,
  hardenedFetch,
  fetchPublicResource,
  findSsrfInChain,
  SsrfBlockedError,
} from './ssrf.js'
import { mastodonFetch } from './scanner-mastodon.js'

afterEach(() => vi.restoreAllMocks())

describe('isPrivateIp — IPv6', () => {
  it('treats ::1 (loopback) as private', () => {
    expect(isPrivateIp('::1')).toBe(true)
  })
  it('treats :: (unspecified) as private', () => {
    expect(isPrivateIp('::')).toBe(true)
  })
  it('treats fe80::1 (link-local) as private', () => {
    expect(isPrivateIp('fe80::1')).toBe(true)
  })
  it('treats fc00::1 (ULA) as private', () => {
    expect(isPrivateIp('fc00::1')).toBe(true)
  })
  it('treats fd12::1 (ULA) as private', () => {
    expect(isPrivateIp('fd12::1')).toBe(true)
  })
  it('treats ff01::1 (multicast) as private', () => {
    expect(isPrivateIp('ff01::1')).toBe(true)
  })
  it('treats IPv4-mapped private address as private', () => {
    expect(isPrivateIp('::ffff:10.0.0.1')).toBe(true)
    expect(isPrivateIp('::ffff:192.168.1.1')).toBe(true)
  })
  it('treats IPv4-mapped public address as public', () => {
    expect(isPrivateIp('::ffff:93.184.216.34')).toBe(false)
  })
  it('treats a public IPv6 address as public', () => {
    expect(isPrivateIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false)
  })
})

describe('isPrivateHost', () => {
  it('treats empty string as private', () => {
    expect(isPrivateHost('')).toBe(true)
  })
  it('treats localhost as private', () => {
    expect(isPrivateHost('localhost')).toBe(true)
  })
  it('treats *.localhost subdomains as private', () => {
    expect(isPrivateHost('app.localhost')).toBe(true)
  })
  it('treats a literal private IP as private', () => {
    expect(isPrivateHost('10.0.0.1')).toBe(true)
  })
  it('treats a literal public IP as public', () => {
    expect(isPrivateHost('93.184.216.34')).toBe(false)
  })
})

describe('assertPublicHostname — DNS lookup failure', () => {
  it('throws SsrfBlockedError when DNS lookup rejects', async () => {
    vi.spyOn(dnsPromises, 'lookup').mockRejectedValue(new Error('ENOTFOUND'))
    await expect(assertPublicHostname('nonexistent.test'))
      .rejects.toBeInstanceOf(SsrfBlockedError)
  })
})

describe('hardenedLookup — all: false branch', () => {
  it('passes through a public IP unchanged', async () => {
    vi.spyOn(dns, 'lookup').mockImplementation(
      ((_h: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
        if (!opts.all) cb(null, '93.184.216.34', 4)
      }) as unknown as typeof dns.lookup,
    )
    const [addr, family] = await new Promise<[string, number]>((resolve, reject) => {
      hardenedLookup('example.com', { all: false }, (err, a, f) => err ? reject(err) : resolve([a, f]))
    })
    expect(addr).toBe('93.184.216.34')
    expect(family).toBe(4)
  })

  it('callbacks with SsrfBlockedError when the single resolved address is private', async () => {
    vi.spyOn(dns, 'lookup').mockImplementation(
      ((_h: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
        if (!opts.all) cb(null, '10.0.0.5', 4)
      }) as unknown as typeof dns.lookup,
    )
    const err = await new Promise<unknown>(resolve => {
      hardenedLookup('internal.corp', { all: false }, (e) => resolve(e))
    })
    expect(err).toBeInstanceOf(SsrfBlockedError)
    expect((err as Error).message).toContain('10.0.0.5')
  })
})

describe('hardenedFetch — DNS-rebind protection at connect time', () => {
  it('rejects when DNS resolves to a private IP, even without pre-flight checks', async () => {
    // Force every DNS lookup the undici Agent performs to return 127.0.0.1.
    // hardenedLookup wraps dnsCb.lookup and should surface SsrfBlockedError
    // to undici's connector before any TCP traffic.
    vi.spyOn(dns, 'lookup').mockImplementation(
      ((_h: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
        if (opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }])
        else cb(null, '127.0.0.1', 4)
      }) as unknown as typeof dns.lookup,
    )
    const err = await hardenedFetch('https://rebind.test/anything', {
      signal: AbortSignal.timeout(2_000),
    }).catch((e: unknown) => e)
    const ssrf = findSsrfInChain(err)
    expect(ssrf).toBeInstanceOf(SsrfBlockedError)
    expect(ssrf!.message).toMatch(/127\.0\.0\.1/)
  })
})

describe('fetchPublicResource', () => {
  it('rejects non-http(s) schemes', async () => {
    await expect(fetchPublicResource('file:///etc/passwd'))
      .rejects.toBeInstanceOf(SsrfBlockedError)
  })

  it('rejects invalid URLs', async () => {
    await expect(fetchPublicResource('not a url'))
      .rejects.toBeInstanceOf(SsrfBlockedError)
  })

  it('rejects literal private IPs in the hostname before any fetch', async () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true)
    await expect(fetchPublicResource('https://127.0.0.1/admin'))
      .rejects.toBeInstanceOf(SsrfBlockedError)
  })

  it('closes the DNS-rebind TOCTOU: passes pre-flight (public) then blocks at connect time (private)', async () => {
    // First resolution — used by assertPublicHostname — returns a public IP.
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '93.184.216.34', family: 4 }] as unknown as dns.LookupAddress,
    )
    // Second resolution — used by the undici Agent for the actual TCP connect —
    // flips to a private IP, simulating an attacker rebinding DNS between checks.
    vi.spyOn(dns, 'lookup').mockImplementation(
      ((_h: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
        if (opts.all) cb(null, [{ address: '169.254.169.254', family: 4 }])
        else cb(null, '169.254.169.254', 4)
      }) as unknown as typeof dns.lookup,
    )
    const err = await fetchPublicResource('https://flippy.test/x', {
      signal: AbortSignal.timeout(2_000),
    }).catch((e: unknown) => e)
    const ssrf = findSsrfInChain(err)
    expect(ssrf).toBeInstanceOf(SsrfBlockedError)
    expect(ssrf!.message).toMatch(/169\.254\.169\.254/)
  })
})

describe('scanner-mastodon — uses the hardened dispatcher', () => {
  it('refuses to connect when the instance hostname resolves to a private IP', async () => {
    vi.spyOn(dns, 'lookup').mockImplementation(
      ((_h: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
        if (opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }])
        else cb(null, '127.0.0.1', 4)
      }) as unknown as typeof dns.lookup,
    )
    const err = await mastodonFetch('https://rebind.test', 'token', '/api/v1/admin/accounts')
      .catch((e: unknown) => e)
    const ssrf = findSsrfInChain(err)
    expect(ssrf).toBeInstanceOf(SsrfBlockedError)
    expect(ssrf!.message).toMatch(/127\.0\.0\.1/)
  })
})
