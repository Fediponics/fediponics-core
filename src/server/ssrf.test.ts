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

describe('hardenedFetch — IP-literal hosts', () => {
  // Node never calls `lookup` for an IP literal, so this is also what stops a
  // public host redirecting to one (each redirect hop connects the same way).
  it.each(['http://127.0.0.1:3000/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]:3000/', 'http://10.0.0.1/'])(
    'rejects %s at connect time', async (url) => {
      const err = await hardenedFetch(url, { signal: AbortSignal.timeout(2_000) }).catch((e: unknown) => e)
      expect(findSsrfInChain(err)).toBeInstanceOf(SsrfBlockedError)
    },
  )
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

// WHATWG URL parsing canonicalises IPv6 literals — [::ffff:127.0.0.1]
// becomes [::ffff:7f00:1] — and undici skips DNS (and so hardenedLookup)
// for IP literals. The classifier is the only line of defence for these.
describe('isPrivateHost — IPv6 spellings of private IPv4 after URL parsing', () => {
  const hostOf = (url: string) => new URL(url).hostname

  it.each([
    'http://[::ffff:169.254.169.254]/',  // mapped, hex-normalised to ::ffff:a9fe:a9fe
    'https://[::ffff:127.0.0.1]:3000/',
    'http://[::ffff:10.0.0.1]/',
    'http://[::127.0.0.1]/',             // IPv4-compatible
    'http://[::ffff:0:127.0.0.1]/',      // SIIT
    'http://[64:ff9b::169.254.169.254]/', // NAT64 well-known prefix
    'http://[64:ff9b:1::1]/',            // local-use NAT64
    'http://[2002:a9fe:a9fe::1]/',       // 6to4 of 169.254.169.254
    'http://[2001:0:4136:e378::1]/',     // Teredo
    'http://[fec0::1]/',                 // deprecated site-local
    'http://[0:0:0:0:0:0:0:1]/',         // uncompressed loopback
  ])('blocks %s', (url) => {
    expect(isPrivateHost(hostOf(url))).toBe(true)
  })

  it.each([
    'https://[::ffff:93.184.216.34]/',
    'https://[64:ff9b::93.184.216.34]/',
    'https://[2002:5db8:d822::1]/',       // 6to4 of 93.184.216.34
    'https://[2606:2800:220:1:248:1893:25c8:1946]/',
  ])('allows public %s', (url) => {
    expect(isPrivateHost(hostOf(url))).toBe(false)
  })
})

describe('isPrivateIp — reserved IPv4 ranges', () => {
  it.each(['192.0.0.1', '192.0.2.1', '198.18.0.1', '198.19.255.255', '198.51.100.1', '203.0.113.1', '255.255.255.255'])(
    'blocks %s', (ip) => { expect(isPrivateIp(ip)).toBe(true) },
  )

  it.each(['8.8.8.8', '198.20.0.1', '192.0.3.1', '203.0.114.1'])(
    'allows %s', (ip) => { expect(isPrivateIp(ip)).toBe(false) },
  )
})

describe('isPrivateIp — private and shared IPv4 ranges at their edges', () => {
  it.each(['172.16.0.1', '172.31.255.255', '100.64.0.1', '100.127.255.255', '0.0.0.0', '127.0.0.1', '10.255.255.255', '192.168.1.1', '169.254.169.254', '224.0.0.1'])(
    'blocks %s', (ip) => { expect(isPrivateIp(ip)).toBe(true) },
  )

  it.each(['172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '169.253.0.1', '223.255.255.255'])(
    'allows %s', (ip) => { expect(isPrivateIp(ip)).toBe(false) },
  )
})

describe('isPrivateIp — reserved IPv6 ranges and spellings', () => {
  it.each([
    '2001:db8::1',        // documentation
    '100::1',             // discard-only
    'fe80::1%eth0',       // link-local with a zone id
    '::ffff:7f00:1',      // mapped loopback in hex
    'FE80::1',            // upper case
  ])('blocks %s', (ip) => { expect(isPrivateIp(ip)).toBe(true) })

  it.each([
    '2001:db9::1',        // just past documentation
    '100:0:0:1::1',       // just past discard-only
    '2606:4700::1111',
  ])('allows %s', (ip) => { expect(isPrivateIp(ip)).toBe(false) })

  it('is not fooled by a hostname that only looks like an address', () => {
    expect(isPrivateIp('example.com')).toBe(false)
  })
})

describe('assertPublicHostname — IP literals', () => {
  it('accepts a public IP literal without a DNS lookup', async () => {
    const lookup = vi.spyOn(dnsPromises, 'lookup')
    await expect(assertPublicHostname('93.184.216.34')).resolves.toBeUndefined()
    expect(lookup).not.toHaveBeenCalled()
  })

  it.each(['172.20.0.1', '100.100.100.100', '[2001:db8::1]'])('refuses private literal %s', async (host) => {
    await expect(assertPublicHostname(host)).rejects.toBeInstanceOf(SsrfBlockedError)
  })
})

describe('ALLOW_TEST_INSTANCE', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules() })

  it('refuses to load in production, since it turns off SSRF protection', async () => {
    vi.resetModules()
    vi.stubEnv('ALLOW_TEST_INSTANCE', 'http://localhost:3001')
    vi.stubEnv('NODE_ENV', 'production')
    await expect(import('./ssrf.js')).rejects.toThrow(/must not be set in production/)
  })

  it('loads outside production', async () => {
    vi.resetModules()
    vi.stubEnv('ALLOW_TEST_INSTANCE', 'http://localhost:3001')
    vi.stubEnv('NODE_ENV', 'test')
    const mod = await import('./ssrf.js')
    expect(mod.ALLOW_TEST_INSTANCES).toEqual(['http://localhost:3001'])
  })
})
