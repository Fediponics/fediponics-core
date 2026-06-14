import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkAbuseIpdbIp, registeredDomain, parseRdapResponse } from './scanner-dns.js'

afterEach(() => vi.unstubAllGlobals())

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
      totalReports: 3,
      countryCode: 'US',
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
    })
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
