import { afterEach, describe, expect, it, vi } from 'vitest'
import dnsPromises from 'dns/promises'

vi.mock('./db/domain-rdap-cache.js', () => ({
  getDomainRdapCacheEntry: vi.fn().mockReturnValue(null),
  setDomainRdapCacheEntry: vi.fn(),
}))
vi.mock('./ssrf.js', () => ({ fetchPublicResource: vi.fn() }))
vi.mock('./scanner-constants.js', async () => {
  const actual = await vi.importActual<typeof import('./scanner-constants.js')>('./scanner-constants.js')
  return { ...actual, isDisposableDomain: vi.fn((d: string) => d === 'mx.disposable.test') }
})

import {
  checkAbuseIpdbIp, registeredDomain, parseRdapResponse,
  checkTorExitNode, checkStopForumSpam, checkGravatar, checkIpqsEmail, checkIpqsIp,
  checkDomainMx, checkDomainRdap, checkDomainHttps,
} from './scanner-dns.js'
import { getDomainRdapCacheEntry, setDomainRdapCacheEntry } from './db/domain-rdap-cache.js'
import { fetchPublicResource } from './ssrf.js'

// fetchPublicResource resolves to undici's Response, structurally
// distinct from the DOM lib's global Response — cast test doubles
// through this alias rather than the ambient `Response`.
type FetchPublicResourceResult = Awaited<ReturnType<typeof fetchPublicResource>>

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.mocked(getDomainRdapCacheEntry).mockResolvedValue(null)
})

// Makes the RDAP leg of checkDomainMx resolve to null quickly (404 = not registered)
// without needing to fully mock the RDAP response shape.
function mockRdapNotFound() {
  vi.mocked(fetchPublicResource).mockResolvedValue({ status: 404 } as unknown as FetchPublicResourceResult)
}

function mockFetch(opts: { status?: number; body?: unknown; throwError?: Error } = {}) {
  if (opts.throwError) {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(opts.throwError))
    return
  }
  const status = opts.status ?? 200
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    status,
    ok: status >= 200 && status < 300,
    json: () => Promise.resolve(opts.body ?? {}),
  }))
}

describe('checkAbuseIpdbIp', () => {
  it('maps a full AbuseIPDB v2 response into the IpqsIpResult shape', async () => {
    mockFetch({ body: { data: {
      abuseConfidenceScore: 87,
      isTor: true,
      isWhitelisted: false,
      totalReports: 3,
      numDistinctUsers: 2,
      countryCode: 'US',
      isp: 'DigitalOcean, LLC',
      domain: 'digitalocean.com',
      usageType: 'Data Center/Web Hosting/Transit',
      hostnames: ['host.digitalocean.com', ''],
      lastReportedAt: '2026-07-30T12:00:00+00:00',
    } } })
    const r = await checkAbuseIpdbIp('key', '1.2.3.4')
    expect(r).toEqual({
      fraud_score: 87,
      proxy: false,
      vpn: false,
      tor: true,
      bot_status: false,
      recent_abuse: true,
      country_code: 'US',
      isp: 'DigitalOcean, LLC',
      domain: 'digitalocean.com',
      usage_type: 'Data Center/Web Hosting/Transit',
      total_reports: 3,
      distinct_reporters: 2,
      abuse_velocity: null,
      active_vpn: null,
      active_tor: null,
      is_whitelisted: false,
      asn: null,
      mobile: null,
      hostnames: ['host.digitalocean.com'],
      is_crawler: null,
      last_reported_at: '2026-07-30T12:00:00+00:00',
    })
  })

  it('sets usage_type=null when AbuseIPDB omits usageType', async () => {
    mockFetch({ body: { data: { abuseConfidenceScore: 1 } } })
    const r = await checkAbuseIpdbIp('key', '1.2.3.4')
    expect(r?.usage_type).toBeNull()
  })

  it('sets recent_abuse=false when totalReports is 0', async () => {
    mockFetch({ body: { data: { abuseConfidenceScore: 5, totalReports: 0 } } })
    const r = await checkAbuseIpdbIp('key', '1.2.3.4')
    expect(r?.recent_abuse).toBe(false)
  })

  it('forces proxy/vpn/bot_status to false (AbuseIPDB does not provide them)', async () => {
    mockFetch({ body: { data: { abuseConfidenceScore: 100, totalReports: 99 } } })
    const r = await checkAbuseIpdbIp('key', '1.2.3.4')
    expect(r?.proxy).toBe(false)
    expect(r?.vpn).toBe(false)
    expect(r?.bot_status).toBe(false)
  })

  it('rejects malformed country codes (not exactly two uppercase letters)', async () => {
    mockFetch({ body: { data: { abuseConfidenceScore: 1, countryCode: 'usa' } } })
    const r = await checkAbuseIpdbIp('key', '1.2.3.4')
    expect(r?.country_code).toBeNull()
  })

  it('returns null country_code when the field is absent', async () => {
    mockFetch({ body: { data: { abuseConfidenceScore: 1 } } })
    const r = await checkAbuseIpdbIp('key', '1.2.3.4')
    expect(r?.country_code).toBeNull()
  })

  it('returns null and reports onError on non-2xx HTTP status', async () => {
    mockFetch({ status: 401 })
    const onError = vi.fn()
    const r = await checkAbuseIpdbIp('bad-key', '1.2.3.4', onError)
    expect(r).toBeNull()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('401'))
  })

  it('returns null and reports onError when the response has no data field', async () => {
    mockFetch({ body: { errors: ['nope'] } })
    const onError = vi.fn()
    const r = await checkAbuseIpdbIp('key', '1.2.3.4', onError)
    expect(r).toBeNull()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('unexpected response'))
  })

  // Regression guard: the catch used to swallow network/timeout errors without
  // surfacing them via onError, so admins would see "no AbuseIPDB result"
  // without any clue why.
  it('returns null and reports onError when fetch throws (network/timeout)', async () => {
    mockFetch({ throwError: new Error('socket hang up') })
    const onError = vi.fn()
    const r = await checkAbuseIpdbIp('key', '1.2.3.4', onError)
    expect(r).toBeNull()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('socket hang up'))
  })

  it('sends the API key as a Key header (not in the URL)', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      status: 200, ok: true, json: () => Promise.resolve({ data: { abuseConfidenceScore: 0 } }),
    })
    vi.stubGlobal('fetch', fetchSpy)
    await checkAbuseIpdbIp('header-secret', '1.2.3.4')
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }]
    expect(url).not.toContain('header-secret')
    expect(init.headers.Key).toBe('header-secret')
  })
})

describe('registeredDomain', () => {
  it('passes through a 2-label domain unchanged', () => {
    expect(registeredDomain('example.com')).toBe('example.com')
  })

  it('strips a single subdomain', () => {
    expect(registeredDomain('mail.example.com')).toBe('example.com')
  })

  it('strips multiple subdomains', () => {
    expect(registeredDomain('foo.bar.baz.example.com')).toBe('example.com')
  })

  it('keeps the second-to-last label when the last two form a known multi-label TLD', () => {
    expect(registeredDomain('foo.example.co.uk')).toBe('example.co.uk')
    expect(registeredDomain('mail.example.com.au')).toBe('example.com.au')
  })

  it('handles already-registered multi-label TLD domains', () => {
    expect(registeredDomain('example.co.uk')).toBe('example.co.uk')
  })

  it('lowercases the input', () => {
    expect(registeredDomain('MAIL.Example.COM')).toBe('example.com')
  })

  it('handles a single label (no TLD) without throwing', () => {
    expect(registeredDomain('localhost')).toBe('localhost')
  })

  // Regression for the autofixmax bug: subdomains broke RDAP because we
  // queried the full FQDN instead of the registered domain.
  it('strips a hostname-style subdomain like 3w.autofixmax.com', () => {
    expect(registeredDomain('3w.autofixmax.com')).toBe('autofixmax.com')
  })

  it('strips a trailing FQDN dot', () => {
    expect(registeredDomain('mail.example.com.')).toBe('example.com')
  })

  it('strips leading and repeated dots', () => {
    expect(registeredDomain('.example.com')).toBe('example.com')
    expect(registeredDomain('mail..example.com')).toBe('example.com')
  })

  it('returns empty string for empty/dot-only input', () => {
    expect(registeredDomain('')).toBe('')
    expect(registeredDomain('.')).toBe('')
    expect(registeredDomain('..')).toBe('')
  })
})

describe('parseRdapResponse', () => {
  // Real-shape response captured from rdap.verisign.com via rdap.org for
  // autofixmax.com — exercises every field we care about.
  const realResponse: Record<string, unknown> = {
    objectClassName: 'domain',
    handle: '3088624737_DOMAIN_COM-VRSN',
    ldhName: 'AUTOFIXMAX.COM',
    status: ['client transfer prohibited'],
    entities: [
      {
        objectClassName: 'entity',
        roles: ['registrar'],
        vcardArray: [
          'vcard',
          [
            ['version', {}, 'text', '4.0'],
            ['fn', {}, 'text', 'NameCheap, Inc.'],
          ],
        ],
      },
    ],
    events: [
      { eventAction: 'registration', eventDate: '2026-04-16T14:26:24Z' },
      { eventAction: 'expiration', eventDate: '2027-04-16T14:26:24Z' },
      { eventAction: 'last changed', eventDate: '2026-05-24T17:28:06Z' },
      { eventAction: 'last update of RDAP database', eventDate: '2026-06-01T23:43:43Z' },
    ],
    secureDNS: { delegationSigned: false },
  }

  it('parses a complete real RDAP response', () => {
    expect(parseRdapResponse(realResponse)).toEqual({
      registration_date: '2026-04-16T14:26:24Z',
      expiration_date: '2027-04-16T14:26:24Z',
      last_changed_date: '2026-05-24T17:28:06Z',
      registrar: 'NameCheap, Inc.',
      status: ['client transfer prohibited'],
      dnssec: false,
    })
  })

  it('returns dnssec=true when delegationSigned is true', () => {
    expect(parseRdapResponse({ ...realResponse, secureDNS: { delegationSigned: true } }).dnssec).toBe(true)
  })

  it('returns dnssec=false when secureDNS is absent', () => {
    const { secureDNS: _omit, ...withoutSecureDNS } = realResponse
    expect(parseRdapResponse(withoutSecureDNS).dnssec).toBe(false)
  })

  it('returns null event dates when the events array is missing', () => {
    const r = parseRdapResponse({})
    expect(r.registration_date).toBeNull()
    expect(r.expiration_date).toBeNull()
    expect(r.last_changed_date).toBeNull()
  })

  it('returns null registrar when no entity has the registrar role', () => {
    const r = parseRdapResponse({ entities: [{ roles: ['abuse'], vcardArray: ['vcard', [['fn', {}, 'text', 'Abuse Co']]] }] })
    expect(r.registrar).toBeNull()
  })

  it('returns null registrar when the registrar entity has no fn vcard field', () => {
    const r = parseRdapResponse({ entities: [{ roles: ['registrar'], vcardArray: ['vcard', [['version', {}, 'text', '4.0']]] }] })
    expect(r.registrar).toBeNull()
  })

  it('returns empty status[] when status is missing', () => {
    expect(parseRdapResponse({}).status).toEqual([])
  })

  it('drops non-string status entries (defensive)', () => {
    const r = parseRdapResponse({ status: ['ok', 42, null, 'active'] })
    expect(r.status).toEqual(['ok', 'active'])
  })

  it('tolerates entities array being absent', () => {
    expect(parseRdapResponse({ status: ['ok'] }).registrar).toBeNull()
  })
})

describe('checkTorExitNode', () => {
  it('returns true when the reversed-IP DNSEL query resolves', async () => {
    vi.spyOn(dnsPromises, 'resolve4').mockResolvedValue(['127.0.0.2'])
    const result = await checkTorExitNode('1.2.3.4')
    expect(result).toBe(true)
  })

  it('queries the reversed IP under the dnsel.torproject.org zone', async () => {
    const spy = vi.spyOn(dnsPromises, 'resolve4').mockResolvedValue(['127.0.0.2'])
    await checkTorExitNode('1.2.3.4')
    expect(spy).toHaveBeenCalledWith('4.3.2.1.dnsel.torproject.org')
  })

  it('returns false without calling onError on ENOTFOUND (the normal not-a-Tor-exit case)', async () => {
    const err = Object.assign(new Error('not found'), { code: 'ENOTFOUND' })
    vi.spyOn(dnsPromises, 'resolve4').mockRejectedValue(err)
    const onError = vi.fn()
    const result = await checkTorExitNode('1.2.3.4', onError)
    expect(result).toBe(false)
    expect(onError).not.toHaveBeenCalled()
  })

  it('returns false and reports onError for a non-ENOTFOUND failure', async () => {
    const err = Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })
    vi.spyOn(dnsPromises, 'resolve4').mockRejectedValue(err)
    const onError = vi.fn()
    const result = await checkTorExitNode('1.2.3.4', onError)
    expect(result).toBe(false)
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('timeout'))
  })
})

describe('checkStopForumSpam', () => {
  it('returns the frequency when the email appears in the database', async () => {
    mockFetch({ body: { success: 1, email: { appears: 1, frequency: 42 } } })
    const result = await checkStopForumSpam('spammer@example.com')
    expect(result).toBe(42)
  })

  it('defaults frequency to 1 when appears=1 but frequency is missing', async () => {
    mockFetch({ body: { success: 1, email: { appears: 1 } } })
    const result = await checkStopForumSpam('spammer@example.com')
    expect(result).toBe(1)
  })

  it('returns 0 when the email does not appear', async () => {
    mockFetch({ body: { success: 1, email: { appears: 0 } } })
    const result = await checkStopForumSpam('clean@example.com')
    expect(result).toBe(0)
  })

  it('returns null when success is not 1', async () => {
    mockFetch({ body: { success: 0 } })
    const result = await checkStopForumSpam('clean@example.com')
    expect(result).toBe(null)
  })

  it('returns null and reports onError on non-2xx HTTP status', async () => {
    mockFetch({ status: 500 })
    const onError = vi.fn()
    const result = await checkStopForumSpam('x@example.com', 'global', onError)
    expect(result).toBe(null)
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('500'))
  })

  it('returns null and reports onError when fetch throws', async () => {
    mockFetch({ throwError: new Error('network down') })
    const onError = vi.fn()
    const result = await checkStopForumSpam('x@example.com', 'global', onError)
    expect(result).toBe(null)
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('network down'))
  })

  it('queries api.stopforumspam.org by default', async () => {
    mockFetch({ body: { success: 1, email: { appears: 0 } } })
    await checkStopForumSpam('x@example.com')
    expect(fetch).toHaveBeenCalledWith('https://api.stopforumspam.org/api', expect.anything())
  })

  it('sends the email in a POST body, never in the URL', async () => {
    mockFetch({ body: { success: 1, email: { appears: 0 } } })
    await checkStopForumSpam('x@example.com')
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
    expect(url).not.toContain('example.com')
    expect(init.method).toBe('POST')
    expect((init.body as URLSearchParams).get('email')).toBe('x@example.com')
    expect((init.body as URLSearchParams).has('json')).toBe(true)
  })

  it('sends only an MD5 of the address when hashing, and reads the emailhash result', async () => {
    mockFetch({ body: { success: 1, emailhash: { appears: 1, frequency: 7 } } })
    const result = await checkStopForumSpam('test@example.com', 'global', undefined, true)
    const body = (vi.mocked(fetch).mock.calls[0] as [string, RequestInit])[1].body as URLSearchParams
    expect(body.get('emailhash')).toBe('55502f40dc8b7c769880b10874abc9d0')
    expect(body.has('email')).toBe(false)
    expect(body.toString()).not.toContain('example.com')
    expect(result).toBe(7)
  })

  it('hashes the lowercased, trimmed address, as Stop Forum Spam stores it', async () => {
    mockFetch({ body: { success: 1, emailhash: { appears: 0 } } })
    await checkStopForumSpam(' Test@Example.COM ', 'global', undefined, true)
    const body = (vi.mocked(fetch).mock.calls[0] as [string, RequestInit])[1].body as URLSearchParams
    expect(body.get('emailhash')).toBe('55502f40dc8b7c769880b10874abc9d0')
  })

  it('queries europe.stopforumspam.org when region is "eu"', async () => {
    mockFetch({ body: { success: 1, email: { appears: 0 } } })
    await checkStopForumSpam('x@example.com', 'eu')
    expect(fetch).toHaveBeenCalledWith('https://europe.stopforumspam.org/api', expect.anything())
  })
})

describe('checkGravatar', () => {
  it('returns true on a 200 response (avatar exists)', async () => {
    mockFetch({ status: 200 })
    expect(await checkGravatar('person@example.com')).toBe(true)
  })

  it('returns false on a 404 response (no avatar, d=404)', async () => {
    mockFetch({ status: 404 })
    expect(await checkGravatar('nobody@example.com')).toBe(false)
  })

  it('returns false and reports onError when fetch throws', async () => {
    mockFetch({ throwError: new Error('dns failure') })
    const onError = vi.fn()
    expect(await checkGravatar('x@example.com', onError)).toBe(false)
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('dns failure'))
  })

  it('hashes the trimmed, lowercased email into the avatar URL', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ status: 200, ok: true, json: () => Promise.resolve({}) })
    vi.stubGlobal('fetch', fetchSpy)
    await checkGravatar('  Person@Example.com  ')
    await checkGravatar('person@example.com')
    const [urlA] = fetchSpy.mock.calls[0] as [string]
    const [urlB] = fetchSpy.mock.calls[1] as [string]
    expect(urlA).toBe(urlB)
  })
})

describe('checkIpqsEmail', () => {
  it('maps a full response into the IpqsEmailResult shape', async () => {
    mockFetch({ body: {
      success: true, fraud_score: 80, disposable: true, honeypot: true,
      spam_trap_score: 5, recent_abuse: true, leaked: true, valid: false,
    } })
    const result = await checkIpqsEmail('key', 'x@example.com')
    expect(result).toEqual({
      fraud_score: 80, disposable: true, honeypot: true,
      spam_trap_score: 5, recent_abuse: true, leaked: true, valid: false,
    })
  })

  it('defaults numeric/boolean fields when absent from a successful response', async () => {
    mockFetch({ body: { success: true } })
    const result = await checkIpqsEmail('key', 'x@example.com')
    expect(result).toEqual({
      fraud_score: 0, disposable: false, honeypot: false,
      spam_trap_score: 0, recent_abuse: false, leaked: false, valid: false,
    })
  })

  it('returns null and reports onError when success is falsy', async () => {
    mockFetch({ body: { success: false, message: 'invalid key' } })
    const onError = vi.fn()
    const result = await checkIpqsEmail('bad-key', 'x@example.com', onError)
    expect(result).toBeNull()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('invalid key'))
  })

  it('returns null on non-2xx HTTP status without throwing', async () => {
    mockFetch({ status: 500 })
    expect(await checkIpqsEmail('key', 'x@example.com')).toBeNull()
  })

  it('returns null when fetch throws', async () => {
    mockFetch({ throwError: new Error('boom') })
    expect(await checkIpqsEmail('key', 'x@example.com')).toBeNull()
  })
})

describe('checkIpqsIp', () => {
  it('maps a full response into the IpqsIpResult shape', async () => {
    mockFetch({ body: {
      success: true, fraud_score: 90, proxy: true, vpn: true, tor: true,
      bot_status: true, recent_abuse: true, country_code: 'US',
      ISP: 'DigitalOcean, LLC', host: 'server.digitalocean.com',
      connection_type: 'Data Center', abuse_velocity: 'high',
      active_vpn: true, active_tor: false, mobile: false, is_crawler: false, ASN: 14061,
    } })
    const result = await checkIpqsIp('key', '1.2.3.4')
    expect(result).toEqual({
      fraud_score: 90, proxy: true, vpn: true, tor: true,
      bot_status: true, recent_abuse: true, country_code: 'US',
      isp: 'DigitalOcean, LLC', domain: 'server.digitalocean.com', usage_type: 'Data Center',
      total_reports: null, distinct_reporters: null, abuse_velocity: 'high',
      active_vpn: true, active_tor: false, is_whitelisted: null, asn: 14061,
      mobile: false, hostnames: null, is_crawler: false, last_reported_at: null,
    })
  })

  it('rejects a malformed country_code (not two uppercase letters)', async () => {
    mockFetch({ body: { success: true, country_code: 'us' } })
    const result = await checkIpqsIp('key', '1.2.3.4')
    expect(result?.country_code).toBeNull()
  })

  it('returns null and reports onError when success is falsy', async () => {
    mockFetch({ body: { success: false, message: 'rate limited' } })
    const onError = vi.fn()
    const result = await checkIpqsIp('key', '1.2.3.4', undefined, onError)
    expect(result).toBeNull()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('rate limited'))
  })

  it('includes optional username/email/userLanguage in the query params when provided', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      status: 200, ok: true, json: () => Promise.resolve({ success: true }),
    })
    vi.stubGlobal('fetch', fetchSpy)
    await checkIpqsIp('key', '1.2.3.4', { username: 'alice', email: 'a@example.com', userLanguage: 'en' })
    const [url] = fetchSpy.mock.calls[0] as [string]
    expect(url).toContain('username=alice')
    expect(url).toContain('email=a%40example.com')
    expect(url).toContain('user_language=en')
  })

  it('returns null on non-2xx HTTP status without throwing', async () => {
    mockFetch({ status: 500 })
    expect(await checkIpqsIp('key', '1.2.3.4')).toBeNull()
  })

  it('returns null when fetch throws', async () => {
    mockFetch({ throwError: new Error('boom') })
    expect(await checkIpqsIp('key', '1.2.3.4')).toBeNull()
  })
})

describe('checkDomainMx', () => {
  it('returns sorted MX records with hasMx true and flags a disposable exchange', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockResolvedValueOnce([
      { exchange: 'mx2.example.com', priority: 20 },
      { exchange: 'mx.disposable.test', priority: 5 },
    ])
    vi.spyOn(dnsPromises, 'resolveTxt').mockRejectedValue(new Error('ENODATA'))
    const result = await checkDomainMx('example.com')
    expect(result.hasMx).toBe(true)
    expect(result.records).toEqual([
      { exchange: 'mx.disposable.test', priority: 5, isDisposable: true },
      { exchange: 'mx2.example.com', priority: 20, isDisposable: false },
    ])
    expect(result.delegatesToDisposable).toBe(true)
  })

  it('returns hasMx=false and empty records when resolveMx rejects', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValueOnce(new Error('ENOTFOUND'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockRejectedValue(new Error('ENODATA'))
    const result = await checkDomainMx('nodomain.example')
    expect(result.hasMx).toBe(false)
    expect(result.records).toEqual([])
    expect(result.delegatesToDisposable).toBe(false)
  })

  it('lowercases the returned domain', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockRejectedValue(new Error('x'))
    const result = await checkDomainMx('EXAMPLE.com')
    expect(result.domain).toBe('example.com')
  })

  it('spf: missing when no v=spf1 TXT record exists', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockImplementation(async (host: string) =>
      host === 'example.com' ? [['no spf here']] : Promise.reject(new Error('ENODATA')))
    const result = await checkDomainMx('example.com')
    expect(result.spf).toBe('missing')
  })

  it('spf: strict for a hard-fail (-all) record', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockImplementation(async (host: string) =>
      host === 'example.com' ? [['v=spf1 include:_spf.example.com -all']] : Promise.reject(new Error('ENODATA')))
    const result = await checkDomainMx('example.com')
    expect(result.spf).toBe('strict')
  })

  it('spf: permissive for a soft/pass-all record (?all/+all)', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockImplementation(async (host: string) =>
      host === 'example.com' ? [['v=spf1 include:_spf.example.com ?all']] : Promise.reject(new Error('ENODATA')))
    const result = await checkDomainMx('example.com')
    expect(result.spf).toBe('permissive')
  })

  it('dmarc: missing when no v=DMARC1 TXT record exists at _dmarc.<domain>', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockRejectedValue(new Error('ENODATA'))
    const result = await checkDomainMx('example.com')
    expect(result.dmarc).toBe('missing')
  })

  it('dmarc: strict for p=reject', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockImplementation(async (host: string) =>
      host === '_dmarc.example.com' ? [['v=DMARC1; p=reject']] : Promise.reject(new Error('ENODATA')))
    const result = await checkDomainMx('example.com')
    expect(result.dmarc).toBe('strict')
  })

  it('dmarc: none for p=none', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockImplementation(async (host: string) =>
      host === '_dmarc.example.com' ? [['v=DMARC1; p=none']] : Promise.reject(new Error('ENODATA')))
    const result = await checkDomainMx('example.com')
    expect(result.dmarc).toBe('none')
  })

  it('dmarc: weak for a record with no p= policy field', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockImplementation(async (host: string) =>
      host === '_dmarc.example.com' ? [['v=DMARC1; rua=mailto:x@example.com']] : Promise.reject(new Error('ENODATA')))
    const result = await checkDomainMx('example.com')
    expect(result.dmarc).toBe('weak')
  })

  it('includes the RDAP result inline when available', async () => {
    vi.mocked(fetchPublicResource).mockResolvedValueOnce({
      status: 200, ok: true,
      headers: { get: () => null },
      text: async () => JSON.stringify({ events: [], status: [] }),
    } as unknown as FetchPublicResourceResult)
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockRejectedValue(new Error('x'))
    const result = await checkDomainMx('rdap-inline.example')
    expect(result.rdap).not.toBeNull()
    expect(result.rdap?.registrar).toBeNull()
  })

  it('sets rdap to null when the RDAP lookup fails', async () => {
    mockRdapNotFound()
    vi.spyOn(dnsPromises, 'resolveMx').mockRejectedValue(new Error('x'))
    vi.spyOn(dnsPromises, 'resolveTxt').mockRejectedValue(new Error('x'))
    const result = await checkDomainMx('example.com')
    expect(result.rdap).toBeNull()
  })
})

describe('checkDomainRdap', () => {
  it('returns the cached entry without fetching when a cache hit exists', async () => {
    vi.mocked(getDomainRdapCacheEntry).mockResolvedValueOnce({
      data: { registrar: 'Cached Inc', registration_date: null, expiration_date: null, last_changed_date: null, status: [], dnssec: false },
    })
    const result = await checkDomainRdap('cached.example.com')
    expect(result?.registrar).toBe('Cached Inc')
    expect(fetchPublicResource).not.toHaveBeenCalled()
  })

  it('returns null for an empty registered domain (e.g. dot-only input) without fetching', async () => {
    const result = await checkDomainRdap('.')
    expect(result).toBeNull()
    expect(fetchPublicResource).not.toHaveBeenCalled()
  })

  it('fetches and caches on a cache miss', async () => {
    vi.mocked(fetchPublicResource).mockResolvedValueOnce({
      status: 200, ok: true, headers: { get: () => null },
      text: async () => JSON.stringify({ events: [], status: ['active'] }),
    } as unknown as FetchPublicResourceResult)
    // 2-label input so registeredDomain() passes it through unchanged.
    const result = await checkDomainRdap('freshdomain.example')
    expect(result?.status).toEqual(['active'])
    expect(setDomainRdapCacheEntry).toHaveBeenCalledWith('freshdomain.example', expect.objectContaining({ status: ['active'] }))
  })

  it('caches a null result on 404 (domain not registered)', async () => {
    mockRdapNotFound()
    const result = await checkDomainRdap('notregistered.example')
    expect(result).toBeNull()
    expect(setDomainRdapCacheEntry).toHaveBeenCalledWith('notregistered.example', null)
  })

  it('does not cache a transient error (5xx) so the next scan retries', async () => {
    vi.mocked(fetchPublicResource).mockResolvedValueOnce({ status: 503, ok: false, headers: { get: () => null } } as unknown as FetchPublicResourceResult)
    const result = await checkDomainRdap('transient.example')
    expect(result).toBeNull()
    expect(setDomainRdapCacheEntry).not.toHaveBeenCalled()
  })

  it('returns null and does not throw when fetchPublicResource throws (e.g. SSRF-blocked)', async () => {
    vi.mocked(fetchPublicResource).mockRejectedValueOnce(new Error('blocked'))
    const result = await checkDomainRdap('blocked.example')
    expect(result).toBeNull()
  })

  it('rejects an oversized response via the content-length header', async () => {
    vi.mocked(fetchPublicResource).mockResolvedValueOnce({
      status: 200, ok: true,
      headers: { get: (h: string) => h === 'content-length' ? String(2_000_000) : null },
    } as unknown as FetchPublicResourceResult)
    const result = await checkDomainRdap('huge.example')
    expect(result).toBeNull()
    expect(setDomainRdapCacheEntry).not.toHaveBeenCalled()
  })

  it('dedupes concurrent lookups for the same domain into a single fetch', async () => {
    let resolveFetch!: (v: unknown) => void
    vi.mocked(fetchPublicResource).mockReturnValueOnce(
      new Promise((resolve) => { resolveFetch = resolve }) as unknown as Promise<FetchPublicResourceResult>
    )
    const p1 = checkDomainRdap('dedupe.example')
    const p2 = checkDomainRdap('dedupe.example')
    resolveFetch({
      status: 200, ok: true, headers: { get: () => null },
      text: async () => JSON.stringify({ events: [], status: [] }),
    })
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual(r2)
    expect(fetchPublicResource).toHaveBeenCalledTimes(1)
  })
})

describe('checkDomainHttps', () => {
  it('returns true on a 200 response', async () => {
    vi.mocked(fetchPublicResource).mockResolvedValueOnce({ status: 200 } as unknown as FetchPublicResourceResult)
    expect(await checkDomainHttps('example.com')).toBe(true)
  })

  it('returns false on a non-200 response', async () => {
    vi.mocked(fetchPublicResource).mockResolvedValueOnce({ status: 404 } as unknown as FetchPublicResourceResult)
    expect(await checkDomainHttps('example.com')).toBe(false)
  })

  it('returns false without throwing when fetchPublicResource throws (e.g. SSRF-blocked)', async () => {
    vi.mocked(fetchPublicResource).mockRejectedValueOnce(new Error('blocked'))
    expect(await checkDomainHttps('10.0.0.1')).toBe(false)
  })

  it('requests HEAD with redirect follow over https', async () => {
    const spy = vi.mocked(fetchPublicResource).mockResolvedValueOnce({ status: 200 } as unknown as FetchPublicResourceResult)
    await checkDomainHttps('example.com')
    expect(spy).toHaveBeenCalledWith('https://example.com', expect.objectContaining({ method: 'HEAD', redirect: 'follow' }))
  })
})
