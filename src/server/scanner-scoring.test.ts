import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { RE2JS } from 're2js'
import type { AdminAccount, ScoringOptions } from './scanner-types.js'
import type { IpqsEmailResult, IpqsIpResult } from './scanner-dns.js'
import { DEFAULT_EMAIL_SIGNALS, DEFAULT_ACCOUNT_SIGNALS, DEFAULT_ACTIVITY_SIGNALS, DEFAULT_IP_SIGNALS } from '../shared/scanner-signal-configs.js'

vi.mock('./db/index.js', () => ({
  getIpqsCacheEntry: vi.fn().mockReturnValue(null),
  setIpqsCacheEntry: vi.fn(),
  getSfsCacheEntry: vi.fn().mockReturnValue(null),
  setSfsCacheEntry: vi.fn(),
  default: {},
}))

vi.mock('./scanner-dns.js', () => ({
  checkDomainMx: vi.fn().mockResolvedValue({ domain: 'example.com', hasMx: true, delegatesToDisposable: false, records: [], spf: 'strict', dmarc: 'strict', rdap: null }),
  checkDomainHttps: vi.fn().mockResolvedValue(true),
  checkStopForumSpam: vi.fn().mockResolvedValue(0),
  checkGravatar: vi.fn().mockResolvedValue(true),
  checkTorExitNode: vi.fn().mockResolvedValue(false),
  checkIpqsEmail: vi.fn().mockResolvedValue(null),
  checkIpqsIp: vi.fn().mockResolvedValue(null),
  checkAbuseIpdbIp: vi.fn().mockResolvedValue(null),
}))

vi.mock('./scanner-mastodon.js', () => ({
  mastodonFetch: vi.fn().mockResolvedValue({ data: [] }),
}))

vi.mock('franc', () => ({
  franc: vi.fn().mockReturnValue('und'),
}))

// 30 minutes ago — avoids age-gated signals (>20min bio/post) without being old enough for 24h signals
const THIRTY_MIN_AGO = new Date(Date.now() - 30 * 60 * 1000).toISOString()
const TWO_DAYS_AGO = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
const FIVE_SECONDS_AGO = new Date(Date.now() - 5 * 1000).toISOString()

function makeAccount(overrides: Partial<AdminAccount> = {}): AdminAccount {
  return {
    id: '1',
    username: 'alice',
    domain: null,
    email: 'alice@gmail.com',
    created_at: THIRTY_MIN_AGO,
    ip: '1.2.3.4',
    ips: [{ ip: '1.2.3.4', used_at: THIRTY_MIN_AGO }],
    confirmed: true,
    suspended: false,
    silenced: false,
    disabled: false,
    approved: true,
    invite_request: null,
    invited_by_account: null,
    account: {
      display_name: 'Alice',
      note: 'Hello there',
      avatar: 'https://example.com/av.jpg',
      header: 'https://example.com/hd.jpg',
      bot: false,
      fields: [],
      followers_count: 5,
      following_count: 5,
      statuses_count: 1,
      created_at: THIRTY_MIN_AGO,
      last_status_at: null,
    },
    ...overrides,
  }
}

async function score(account: AdminAccount, options = {}, timezone: string | null = null) {
  const { scoreAccount } = await import('./scanner-scoring.js')
  return scoreAccount(account, null, 'https://test.social', 'tok', timezone, new Map(), new Map(), options)
}

describe('scoreAccount', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  describe('base account', () => {
    it('scores clean account at 0', async () => {
      const { score: s } = await score(makeAccount())
      expect(s).toBe(0)
    })
  })

  describe('suspicious TLD check', () => {
    it('flags email with a suspicious TLD by default', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@example.xyz' }))
      expect(reasons.some(r => r.includes('Suspicious email TLD'))).toBe(true)
    })

    it('does not flag when disabled', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@example.xyz' }),
        { suspiciousTlds: { enabled: false, score: 30 } }
      )
      expect(reasons.some(r => r.includes('Suspicious email TLD'))).toBe(false)
    })

    it('applies custom score', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@example.xyz' }),
        { suspiciousTlds: { enabled: true, score: 55 } }
      )
      expect(reasons.some(r => r.includes('Suspicious email TLD') && r.includes('(+55)'))).toBe(true)
    })

    it('uses custom TLD set — does not flag TLD not in custom set', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@example.xyz' }),
        { suspiciousTlds: { enabled: true, tlds: new Set(['tk', 'ml']), score: 30 } }
      )
      expect(reasons.some(r => r.includes('Suspicious email TLD'))).toBe(false)
    })

    it('uses custom TLD set — flags TLD that is in custom set', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@example.tk' }),
        { suspiciousTlds: { enabled: true, tlds: new Set(['tk', 'ml']), score: 30 } }
      )
      expect(reasons.some(r => r.includes('Suspicious email TLD'))).toBe(true)
    })
  })

  describe('uncommon TLD check', () => {
    // .info is not in SUSPICIOUS_TLDS and not in COMMON_TLDS
    it('flags email with an uncommon TLD by default', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@example.info' }))
      expect(reasons.some(r => r.includes('Uncommon email TLD'))).toBe(true)
    })

    it('does not flag a common TLD (.io is in the default allowlist)', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@example.io' }))
      expect(reasons.some(r => r.includes('Uncommon email TLD'))).toBe(false)
    })

    it('does not flag when disabled', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@example.info' }),
        { commonTlds: { enabled: false, score: 30 } }
      )
      expect(reasons.some(r => r.includes('Uncommon email TLD'))).toBe(false)
    })

    it('applies custom score', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@example.info' }),
        { commonTlds: { enabled: true, score: 15 } }
      )
      expect(reasons.some(r => r.includes('Uncommon email TLD') && r.includes('(+15)'))).toBe(true)
    })

    it('does not flag TLD that is in custom allowlist', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@example.info' }),
        { commonTlds: { enabled: true, tlds: new Set(['com', 'info']), score: 30 } }
      )
      expect(reasons.some(r => r.includes('Uncommon email TLD'))).toBe(false)
    })
  })

  describe('subdomain check', () => {
    it('flags email with one subdomain', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@mail.example.com' }))
      expect(reasons.some(r => r.includes('subdomain'))).toBe(true)
    })

    it('score multiplies by number of subdomains', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@a.b.example.com' }),
        { subdomain: { enabled: true, score: 25 } }
      )
      // 2 subdomains × 25 = 50
      expect(reasons.some(r => r.includes('2 subdomains') && r.includes('(+50)'))).toBe(true)
    })

    it('does not flag when disabled', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@mail.example.com' }),
        { subdomain: { enabled: false, score: 25 } }
      )
      expect(reasons.some(r => r.includes('subdomain'))).toBe(false)
    })

    it('applies custom per-subdomain score', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@mail.example.com' }),
        { subdomain: { enabled: true, score: 10 } }
      )
      expect(reasons.some(r => r.includes('subdomain') && r.includes('(+10)'))).toBe(true)
    })

    it('does not flag a plain domain with no subdomains', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@example.com' }))
      expect(reasons.some(r => r.includes('subdomain'))).toBe(false)
    })
  })

  describe('IPQS email checks', () => {
    async function scoreWithIpqsEmail(overrides: Partial<AdminAccount>, ipqsResult: IpqsEmailResult | null) {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsEmail).mockResolvedValueOnce(ipqsResult)
      const { scoreAccount } = await import('./scanner-scoring.js')
      return scoreAccount(makeAccount(overrides), null, 'https://test.social', 'tok', null, new Map(), new Map(), { ipqsApiKey: 'testkey' })
    }

    it('does not call IPQS when no api key provided', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {})
      expect(dns.checkIpqsEmail).not.toHaveBeenCalled()
    })

    const baseIpqs: IpqsEmailResult = {
      fraud_score: 0, disposable: false, honeypot: false,
      spam_trap_score: 0, recent_abuse: false, leaked: false, valid: true,
    }

    it('flags honeypot email', async () => {
      const { reasons } = await scoreWithIpqsEmail({}, { ...baseIpqs, honeypot: true })
      expect(reasons.some(r => r.includes('honeypot'))).toBe(true)
    })

    it('flags high spam trap score', async () => {
      const { reasons } = await scoreWithIpqsEmail({}, { ...baseIpqs, spam_trap_score: 80 })
      expect(reasons.some(r => r.includes('spam trap score'))).toBe(true)
    })

    it('flags disposable email not in local list', async () => {
      const { reasons } = await scoreWithIpqsEmail({ email: 'user@notinourlist.example' }, { ...baseIpqs, disposable: true })
      expect(reasons.some(r => r.includes('disposable') && r.includes('IPQualityScore'))).toBe(true)
    })

    it('does not double-flag disposable already in local list', async () => {
      const { reasons } = await scoreWithIpqsEmail({ email: 'user@mailinator.com' }, { ...baseIpqs, disposable: true })
      expect(reasons.filter(r => r.includes('disposable') && r.includes('IPQualityScore')).length).toBe(0)
    })

    it('flags very high fraud score (>=85)', async () => {
      const { reasons } = await scoreWithIpqsEmail({}, { ...baseIpqs, fraud_score: 90 })
      expect(reasons.some(r => r.includes('Email fraud score ≥85'))).toBe(true)
    })

    it('flags high fraud score (>=75, <85)', async () => {
      const { reasons } = await scoreWithIpqsEmail({}, { ...baseIpqs, fraud_score: 78 })
      expect(reasons.some(r => r.includes('Email fraud score ≥75'))).toBe(true)
    })

    it('flags elevated fraud score (>=60, <75)', async () => {
      const { reasons } = await scoreWithIpqsEmail({}, { ...baseIpqs, fraud_score: 65 })
      expect(reasons.some(r => r.includes('Email fraud score ≥60'))).toBe(true)
    })

    it('does not flag low fraud score (<60)', async () => {
      const { reasons } = await scoreWithIpqsEmail({}, { ...baseIpqs, fraud_score: 40 })
      expect(reasons.some(r => r.includes('fraud score') && r.includes('IPQualityScore'))).toBe(false)
    })

    it('flags recent abuse', async () => {
      const { reasons } = await scoreWithIpqsEmail({}, { ...baseIpqs, recent_abuse: true })
      expect(reasons.some(r => r.includes('recent abuse') && r.includes('IPQualityScore'))).toBe(true)
    })

    it('flags data breach', async () => {
      const { reasons } = await scoreWithIpqsEmail({}, { ...baseIpqs, leaked: true })
      expect(reasons.some(r => r.includes('data breach'))).toBe(true)
    })

    it('adds no signals when IPQS returns null (API failure)', async () => {
      const { reasons } = await scoreWithIpqsEmail({}, null)
      expect(reasons.some(r => r.includes('IPQualityScore'))).toBe(false)
    })
  })

  describe('IPQS IP checks', () => {
    async function scoreWithIpqsIp(overrides: Partial<AdminAccount>, ipqsResult: IpqsIpResult | null) {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockResolvedValueOnce(ipqsResult)
      const { scoreAccount } = await import('./scanner-scoring.js')
      return scoreAccount(makeAccount(overrides), null, 'https://test.social', 'tok', null, new Map(), new Map(), { ipqsApiKey: 'testkey' })
    }

    it('does not call IPQS when no api key provided', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {})
      expect(dns.checkIpqsIp).not.toHaveBeenCalled()
    })

    it('does not call IPQS IP check when account has no IP', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount({ ip: null }), null, 'https://test.social', 'tok', null, new Map(), new Map(), { ipqsApiKey: 'testkey' })
      expect(dns.checkIpqsIp).not.toHaveBeenCalled()
    })

    const baseIpqsIp: IpqsIpResult = {
      fraud_score: 0, proxy: false, vpn: false, tor: false,
      bot_status: false, recent_abuse: false, country_code: null,
      isp: null, domain: null, usage_type: null,
      total_reports: null, distinct_reporters: null, abuse_velocity: null,
      active_vpn: null, active_tor: null, is_whitelisted: null, asn: null,
      mobile: null, hostnames: null, is_crawler: null, last_reported_at: null,
    }

    it('flags bot activity', async () => {
      const { reasons } = await scoreWithIpqsIp({}, { ...baseIpqsIp, bot_status: true })
      expect(reasons.some(r => r.includes('bot activity') && r.includes('IPQualityScore'))).toBe(true)
    })

    it('flags very high IP fraud score (>=85)', async () => {
      const { reasons } = await scoreWithIpqsIp({}, { ...baseIpqsIp, fraud_score: 90 })
      expect(reasons.some(r => r.includes('IP fraud score ≥85'))).toBe(true)
    })

    it('flags high IP fraud score (>=75, <85)', async () => {
      const { reasons } = await scoreWithIpqsIp({}, { ...baseIpqsIp, fraud_score: 78 })
      expect(reasons.some(r => r.includes('IP fraud score ≥75'))).toBe(true)
    })

    it('flags proxy IP', async () => {
      const { reasons } = await scoreWithIpqsIp({}, { ...baseIpqsIp, proxy: true })
      expect(reasons.some(r => r.includes('proxy') && r.includes('IPQualityScore'))).toBe(true)
    })

    it('flags VPN IP', async () => {
      const { reasons } = await scoreWithIpqsIp({}, { ...baseIpqsIp, vpn: true })
      expect(reasons.some(r => r.includes('VPN') && r.includes('IPQualityScore'))).toBe(true)
    })

    it('flags recent IP abuse', async () => {
      const { reasons } = await scoreWithIpqsIp({}, { ...baseIpqsIp, recent_abuse: true })
      expect(reasons.some(r => r.includes('recent abuse') && r.includes('IPQualityScore'))).toBe(true)
    })

    it('does not flag proxy/VPN when already detected as Tor exit node', async () => {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkTorExitNode).mockResolvedValueOnce(true)
      vi.mocked(dns.checkIpqsIp).mockResolvedValueOnce({ ...baseIpqsIp, proxy: true, vpn: true, tor: true })
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey', ipSignals: { ...DEFAULT_IP_SIGNALS, torExit: { enabled: true, score: 35 } },
      })
      expect(reasons.some(r => r.includes('Tor exit node'))).toBe(true)
      expect(reasons.some(r => r.includes('proxy') && r.includes('IPQualityScore'))).toBe(false)
      expect(reasons.some(r => r.includes('VPN') && r.includes('IPQualityScore'))).toBe(false)
    })

    it('adds no signals when IPQS returns null (API failure)', async () => {
      const { reasons } = await scoreWithIpqsIp({}, null)
      expect(reasons.some(r => r.includes('IPQualityScore'))).toBe(false)
    })

    it('flags a configured signup country and includes flag emoji in reason', async () => {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockResolvedValueOnce({ fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false, recent_abuse: false, country_code: 'RU', isp: null, domain: null, usage_type: null, total_reports: null, distinct_reporters: null, abuse_velocity: null, active_vpn: null, active_tor: null, is_whitelisted: null, asn: null, mobile: null, hostnames: null, is_crawler: null, last_reported_at: null })
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { score, reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey',
        ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: true, entries: [{ code: 'RU', score: 30 }], defaultScore: null } },
      })
      expect(score).toBeGreaterThanOrEqual(30)
      expect(reasons.some(r => r.includes('RU') && r.includes('🇷🇺') && r.includes('+30'))).toBe(true)
    })

    it('does not score a country not in the configured entries list', async () => {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockResolvedValueOnce({ fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false, recent_abuse: false, country_code: 'DE', isp: null, domain: null, usage_type: null, total_reports: null, distinct_reporters: null, abuse_velocity: null, active_vpn: null, active_tor: null, is_whitelisted: null, asn: null, mobile: null, hostnames: null, is_crawler: null, last_reported_at: null })
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey',
        ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: true, entries: [{ code: 'RU', score: 30 }], defaultScore: null } },
      })
      expect(reasons.some(r => r.includes('country') && r.includes('IPQualityScore'))).toBe(false)
    })

    it('does not score a country when the feature is disabled', async () => {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockResolvedValueOnce({ fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false, recent_abuse: false, country_code: 'RU', isp: null, domain: null, usage_type: null, total_reports: null, distinct_reporters: null, abuse_velocity: null, active_vpn: null, active_tor: null, is_whitelisted: null, asn: null, mobile: null, hostnames: null, is_crawler: null, last_reported_at: null })
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey',
        ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: false, entries: [{ code: 'RU', score: 30 }], defaultScore: null } },
      })
      expect(reasons.some(r => r.includes('country') && r.includes('IPQualityScore'))).toBe(false)
    })

    it('falls back to the default score for a country with no specific entry', async () => {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockResolvedValueOnce({ fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false, recent_abuse: false, country_code: 'DE', isp: null, domain: null, usage_type: null, total_reports: null, distinct_reporters: null, abuse_velocity: null, active_vpn: null, active_tor: null, is_whitelisted: null, asn: null, mobile: null, hostnames: null, is_crawler: null, last_reported_at: null })
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { score, reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey',
        ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: true, entries: [{ code: 'RU', score: 30 }], defaultScore: 5 } },
      })
      expect(score).toBeGreaterThanOrEqual(5)
      expect(reasons.some(r => r.includes('DE') && r.includes('+5'))).toBe(true)
    })

    it('prefers a specific country entry over the default score', async () => {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockResolvedValueOnce({ fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false, recent_abuse: false, country_code: 'RU', isp: null, domain: null, usage_type: null, total_reports: null, distinct_reporters: null, abuse_velocity: null, active_vpn: null, active_tor: null, is_whitelisted: null, asn: null, mobile: null, hostnames: null, is_crawler: null, last_reported_at: null })
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey',
        ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: true, entries: [{ code: 'RU', score: 30 }], defaultScore: 5 } },
      })
      expect(reasons.some(r => r.includes('RU') && r.includes('+30'))).toBe(true)
    })

    it('formats a negative country score without a doubled sign, and floors the total score at 0', async () => {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockResolvedValueOnce({ fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false, recent_abuse: false, country_code: 'IS', isp: null, domain: null, usage_type: null, total_reports: null, distinct_reporters: null, abuse_velocity: null, active_vpn: null, active_tor: null, is_whitelisted: null, asn: null, mobile: null, hostnames: null, is_crawler: null, last_reported_at: null })
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { score, reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey',
        ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: true, entries: [{ code: 'IS', score: -15 }], defaultScore: null } },
      })
      expect(score).toBeGreaterThanOrEqual(0)
      expect(reasons.some(r => r.includes('IS') && r.includes('(-15)'))).toBe(true)
      expect(reasons.some(r => r.includes('(+-15)'))).toBe(false)
    })
  })

  describe('multipleCountries extra-IP lookups', () => {
    const ipResult = (country_code: string): IpqsIpResult => ({
      fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false, recent_abuse: false, country_code,
      isp: null, domain: null, usage_type: null, total_reports: null, distinct_reporters: null, abuse_velocity: null,
      active_vpn: null, active_tor: null, is_whitelisted: null, asn: null, mobile: null, hostnames: null,
      is_crawler: null, last_reported_at: null,
    })
    const account = () => makeAccount({
      email: undefined,
      ips: [{ ip: '1.2.3.4', used_at: THIRTY_MIN_AGO }, { ip: '5.6.7.8', used_at: THIRTY_MIN_AGO }, { ip: '9.9.9.9', used_at: THIRTY_MIN_AGO }],
    })
    const multipleCountries = { enabled: true, bands: [{ count: 3, score: 25 }, { count: 2, score: 10 }] }
    // Restore the module-level default mocks the tests below override.
    afterEach(async () => {
      const dbIndex = await import('./db/index.js')
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockReset().mockResolvedValue(null)
      vi.mocked(dbIndex.getIpqsCacheEntry).mockReset().mockReturnValue(null as never)
    })
    const run = async (options: ScoringOptions) => {
      const { scoreAccount } = await import('./scanner-scoring.js')
      return scoreAccount(account(), null, 'https://test.social', 'tok', null, new Map(), new Map(), options)
    }

    it('looks up the other IPs, caches them, and scores the distinct countries', async () => {
      const dbIndex = await import('./db/index.js')
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockImplementation(async (_key, ip) => ipResult(ip === '1.2.3.4' ? 'US' : ip === '5.6.7.8' ? 'DE' : 'RU'))
      const r = await run({ ipqsApiKey: 'testkey', multipleCountries })
      expect(r.signals.find(s => s.key === 'multipleCountries')?.score).toBe(25)
      expect(r.ipqs_api_calls).toBe(3)
      expect(dbIndex.setIpqsCacheEntry).toHaveBeenCalledWith('ip', '5.6.7.8', expect.objectContaining({ country_code: 'DE' }), 'https://test.social')
    })

    it('uses cached results for the other IPs without calling the vendor', async () => {
      const dbIndex = await import('./db/index.js')
      const dns = await import('./scanner-dns.js')
      vi.mocked(dbIndex.getIpqsCacheEntry).mockImplementation(async (_type, ip) => ipResult(ip === '1.2.3.4' ? 'US' : 'DE') as never)
      const r = await run({ ipqsApiKey: 'testkey', multipleCountries })
      expect(dns.checkIpqsIp).not.toHaveBeenCalled()
      expect(r.signals.find(s => s.key === 'multipleCountries')?.score).toBe(10)
      expect(r.ipqs_api_calls).toBe(0)
      expect(r.ipqs_cache_hits).toBe(3)
    })

    it('feeds each IP\'s last-used time into windowed tiers', async () => {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockImplementation(async (_key, ip) => ipResult(ip === '1.2.3.4' ? 'US' : ip === '5.6.7.8' ? 'DE' : 'RU'))
      const windowed = (withinHours: number) => ({ enabled: true, bands: [{ count: 3, withinHours, score: 30 }] })
      expect((await run({ ipqsApiKey: 'testkey', multipleCountries: windowed(1) })).signals.find(s => s.key === 'multipleCountries')?.score).toBe(30)
    })

    it('dates the primary IP by the latest use in its /64', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      vi.mocked(dns.checkIpqsIp).mockImplementation(async (_key, ip) => ipResult(ip.startsWith('2001:db8:1:1') ? 'US' : 'DE'))
      const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString()
      const r = await scoreAccount(makeAccount({
        email: undefined,
        ip: '2001:db8:1:1::1',
        ips: [
          { ip: '2001:db8:1:1::1', used_at: tenDaysAgo }, { ip: '2001:db8:1:1::2', used_at: THIRTY_MIN_AGO },
          { ip: '5.6.7.8', used_at: THIRTY_MIN_AGO },
        ],
      }), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey', multipleCountries: { enabled: true, bands: [{ count: 2, withinHours: 1, score: 20 }] },
      })
      expect(r.signals.find(s => s.key === 'multipleCountries')?.score).toBe(20)
    })

    it('stops vendor calls once the run budget is spent', async () => {
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkIpqsIp).mockImplementation(async (_key, ip) => ipResult(ip === '1.2.3.4' ? 'US' : 'DE'))
      const countryLookupBudget = { remaining: 1 }
      const r = await run({ ipqsApiKey: 'testkey', multipleCountries, countryLookupBudget })
      expect(dns.checkIpqsIp).toHaveBeenCalledTimes(2) // primary + one extra
      expect(countryLookupBudget.remaining).toBe(0)
      expect(r.ipqs_api_calls).toBe(2)
      expect(r.ipqs_cache_hits).toBe(0)
      expect(r.service_errors?.some(e => e.includes('Country lookup limit'))).toBe(true)
    })

    it('makes no extra lookups when the signal is disabled or there is no vendor key', async () => {
      const dns = await import('./scanner-dns.js')
      await run({ ipqsApiKey: 'testkey' })
      expect(dns.checkIpqsIp).toHaveBeenCalledTimes(1)
      vi.mocked(dns.checkIpqsIp).mockClear()
      await run({ multipleCountries })
      expect(dns.checkIpqsIp).not.toHaveBeenCalled()
    })
  })

  describe('IPQS IP cache shape check', () => {
    it('uses a fresh cache entry (has isp/domain keys) without calling the vendor API', async () => {
      const dbIndex = await import('./db/index.js')
      const dns = await import('./scanner-dns.js')
      // email: null skips the (separate) email cache lookup, so this mock is only ever
      // consulted for the IP cache call.
      vi.mocked(dbIndex.getIpqsCacheEntry).mockResolvedValueOnce({
        fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false,
        recent_abuse: false, country_code: null, isp: 'DigitalOcean, LLC', domain: null, usage_type: null,
      total_reports: null, distinct_reporters: null, abuse_velocity: null,
      active_vpn: null, active_tor: null, is_whitelisted: null, asn: null,
      mobile: null, hostnames: null, is_crawler: null, last_reported_at: null,
      } satisfies IpqsIpResult)
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(makeAccount({ email: undefined }), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey',
        ipSignals: { ...DEFAULT_IP_SIGNALS, knownVpsHost: { enabled: true, score: 25 } },
      })
      expect(dns.checkIpqsIp).not.toHaveBeenCalled()
      expect(reasons.some(r => r.includes('known VPS/hosting provider'))).toBe(true)
    })

    it('treats a pre-diff cache entry (no isp/domain keys) as a miss and re-fetches', async () => {
      const dbIndex = await import('./db/index.js')
      const dns = await import('./scanner-dns.js')
      // Simulates a row cached before isp/domain existed on IpqsIpResult — the keys are
      // absent entirely, not just null, because JSON.stringify never wrote them.
      vi.mocked(dbIndex.getIpqsCacheEntry).mockResolvedValueOnce({
        fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false,
        recent_abuse: false, country_code: null,
      } as IpqsIpResult)
      vi.mocked(dns.checkIpqsIp).mockResolvedValueOnce({
        fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false,
        recent_abuse: false, country_code: null, isp: 'DigitalOcean, LLC', domain: null, usage_type: null,
      total_reports: null, distinct_reporters: null, abuse_velocity: null,
      active_vpn: null, active_tor: null, is_whitelisted: null, asn: null,
      mobile: null, hostnames: null, is_crawler: null, last_reported_at: null,
      })
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(makeAccount({ email: undefined }), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'testkey',
        ipSignals: { ...DEFAULT_IP_SIGNALS, knownVpsHost: { enabled: true, score: 25 } },
      })
      expect(dns.checkIpqsIp).toHaveBeenCalledTimes(1)
      expect(reasons.some(r => r.includes('known VPS/hosting provider'))).toBe(true)
    })
  })

  describe('night signup check', () => {
    // 2024-01-15 08:00 UTC = 3am America/New_York (EST = UTC-5)
    const NIGHT_UTC = '2024-01-15T08:00:00.000Z'
    // 2024-01-15 15:00 UTC = 10am America/New_York
    const DAY_UTC = '2024-01-15T15:00:00.000Z'

    it('flags account created at 3am in the configured timezone', async () => {
      const { reasons } = await score(
        makeAccount({ created_at: NIGHT_UTC }),
        {},
        'America/New_York'
      )
      expect(reasons.some(r => r.includes('middle of the night'))).toBe(true)
    })

    it('does not flag account created at 10am', async () => {
      const { reasons } = await score(
        makeAccount({ created_at: DAY_UTC }),
        {},
        'America/New_York'
      )
      expect(reasons.some(r => r.includes('middle of the night'))).toBe(false)
    })

    it('does not flag when no timezone is configured', async () => {
      const { reasons } = await score(makeAccount({ created_at: NIGHT_UTC }), {}, null)
      expect(reasons.some(r => r.includes('middle of the night'))).toBe(false)
    })

    it('does not flag when disabled', async () => {
      const { reasons } = await score(
        makeAccount({ created_at: NIGHT_UTC }),
        { nightSignup: { enabled: false, score: 35 } },
        'America/New_York'
      )
      expect(reasons.some(r => r.includes('middle of the night'))).toBe(false)
    })

    it('applies custom score', async () => {
      const { reasons } = await score(
        makeAccount({ created_at: NIGHT_UTC }),
        { nightSignup: { enabled: true, score: 20 } },
        'America/New_York'
      )
      expect(reasons.some(r => r.includes('middle of the night') && r.includes('(+20)'))).toBe(true)
    })
  })

  describe('username signals', () => {
    it('flags username ending in 6+ digits', async () => {
      const { reasons } = await score(makeAccount({ username: 'alice123456' }))
      expect(reasons.some(r => r.includes('6+ digits'))).toBe(true)
    })

    it('flags username ending in 4–5 digits', async () => {
      const { reasons } = await score(makeAccount({ username: 'alice1234' }))
      expect(reasons.some(r => r.includes('4+ digits'))).toBe(true)
    })

    it('flags username ending in 2–3 digits', async () => {
      const { reasons } = await score(makeAccount({ username: 'alice12' }))
      expect(reasons.some(r => r.includes('ends with numbers'))).toBe(true)
    })

    it('flags username with >50% digits', async () => {
      // 'a1234567' — 7 digits out of 8 chars = 87.5%
      const { reasons } = await score(makeAccount({ username: 'a1234567' }))
      expect(reasons.some(r => r.includes('>50% digits'))).toBe(true)
    })

    it('flags username with >35% digits', async () => {
      // 'user1234x' — 4 digits out of 9 chars = 44%, not >50%
      const { reasons } = await score(makeAccount({ username: 'user1234x' }))
      expect(reasons.some(r => r.includes('digit ratio'))).toBe(true)
    })

    it('flags username with almost no vowels', async () => {
      const { reasons } = await score(makeAccount({ username: 'bcdfghjklm' }))
      expect(reasons.some(r => r.includes('Almost no vowels'))).toBe(true)
    })

    it('flags username with very few vowels', async () => {
      // 'bcdfghjkla' — 1 vowel out of 10 letters = 10%, triggers <0.2 band
      const { reasons } = await score(makeAccount({ username: 'bcdfghjkla' }))
      expect(reasons.some(r => r.includes('Very few vowels'))).toBe(true)
    })

    it('flags UUID/hex string username', async () => {
      const { reasons } = await score(makeAccount({ username: 'a1b2c3d4e5f6a1b2' }))
      expect(reasons.some(r => r.includes('UUID or hex'))).toBe(true)
    })

    it('flags FirstName_LastName template', async () => {
      const { reasons } = await score(makeAccount({ username: 'Alice_Smith' }))
      expect(reasons.some(r => r.includes('FirstName_LastName'))).toBe(true)
    })

    it('flags Name+NNxx template', async () => {
      const { reasons } = await score(makeAccount({ username: 'Alice43nu' }))
      expect(reasons.some(r => r.includes('Name+NNxx'))).toBe(true)
    })

    it('flags unusually long username (>24 chars)', async () => {
      const { reasons } = await score(makeAccount({ username: 'averylongusernamethatiswaytoolong' }))
      expect(reasons.some(r => r.includes('Unusually long username'))).toBe(true)
    })

    it('flags long username (>18 chars)', async () => {
      const { reasons } = await score(makeAccount({ username: 'averylongusernameXY' })) // 19 chars
      expect(reasons.some(r => r.includes('Long username'))).toBe(true)
    })

    it('flags long consonant run in username', async () => {
      const { reasons } = await score(makeAccount({ username: 'bcdfghjkxyz' }))
      expect(reasons.some(r => r.includes('consonant run'))).toBe(true)
    })

    it('does not flag a clean short username', async () => {
      const { reasons } = await score(makeAccount({ username: 'normaluser' }))
      const usernameReasons = reasons.filter(r =>
        r.includes('digits') || r.includes('vowels') || r.includes('UUID') ||
        r.includes('consonant') || r.includes('template') || r.includes('username')
      )
      expect(usernameReasons.length).toBe(0)
    })
  })

  describe('disposable email (local list)', () => {
    it('flags a known disposable domain', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@mailinator.com' }))
      expect(reasons.some(r => r.includes('Disposable email provider'))).toBe(true)
    })

    it('does not flag a normal email domain', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@gmail.com' }))
      expect(reasons.some(r => r.includes('Disposable email provider'))).toBe(false)
    })

    it('flags a disposable domain used as a parent of a subdomain', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@foo.mailinator.com' }))
      expect(reasons.some(r => r.includes('Disposable email provider'))).toBe(true)
    })
  })

  describe('not a common email provider', () => {
    it('flags an unknown email domain', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@unknowndomain.example' }))
      expect(reasons.some(r => r.includes('not a common email provider'))).toBe(true)
    })

    it('does not flag gmail.com (default common provider list)', async () => {
      const { reasons } = await score(makeAccount({ email: 'user@gmail.com' }))
      expect(reasons.some(r => r.includes('not a common email provider'))).toBe(false)
    })

    it('uses custom provider list when notCommonProviderDomains is set', async () => {
      // gmail.com is in the default list but not in the custom list — should flag
      const { reasons } = await score(
        makeAccount({ email: 'user@gmail.com' }),
        { notCommonProviderDomains: new Set(['fastmail.com']) },
      )
      expect(reasons.some(r => r.includes('not a common email provider'))).toBe(true)
    })

    it('custom list treats listed domain as common (no flag)', async () => {
      const { reasons } = await score(
        makeAccount({ email: 'user@mycorp.example' }),
        { notCommonProviderDomains: new Set(['mycorp.example']) },
      )
      expect(reasons.some(r => r.includes('not a common email provider'))).toBe(false)
    })
  })

  describe('Gravatar reduces score', () => {
    it('subtracts points when a Gravatar exists for a non-common email domain', async () => {
      // checkGravatar mock returns true by default; example.info is not in TOP_EMAIL_DOMAINS
      const { reasons } = await score(makeAccount({ email: 'user@example.info' }), { emailSignals: { ...DEFAULT_EMAIL_SIGNALS, gravatar: { enabled: true, score: 10 } } })
      expect(reasons.some(r => r.includes('Gravatar'))).toBe(true)
      const gravatarReason = reasons.find(r => r.includes('Gravatar'))
      expect(gravatarReason).toContain('(-10)')
    })
  })

  describe('invite request signals', () => {
    it('flags a very short invite request', async () => {
      const { reasons } = await score(makeAccount({ invite_request: 'hi' }))
      expect(reasons.some(r => r.includes('short invite request'))).toBe(true)
    })

    it('flags repeated characters in invite request', async () => {
      const { reasons } = await score(makeAccount({ invite_request: 'aaaaagreat community' }))
      expect(reasons.some(r => r.includes('Repeated characters'))).toBe(true)
    })

    it('does not flag a normal invite request', async () => {
      const { reasons } = await score(makeAccount({ invite_request: 'I am a researcher interested in open-source software.' }))
      expect(reasons.some(r => r.includes('invite request'))).toBe(false)
    })

    it('flags invite request that equals the username', async () => {
      const { reasons } = await score(makeAccount({ username: 'aliceSmith42', invite_request: 'aliceSmith42' }))
      expect(reasons.some(r => r.includes('matches the username'))).toBe(true)
    })

    it('flags invite request that equals the username ignoring surrounding whitespace', async () => {
      const { reasons } = await score(makeAccount({ username: 'aliceSmith42', invite_request: '  aliceSmith42 \n' }))
      expect(reasons.some(r => r.includes('matches the username'))).toBe(true)
    })

    it('does not flag invite request that merely contains the username', async () => {
      const { reasons } = await score(makeAccount({ username: 'alice', invite_request: 'hi, I am alice and I like cats' }))
      expect(reasons.some(r => r.includes('matches the username'))).toBe(false)
    })
  })

  describe('account confirmation speed', () => {
    it('flags confirmation within 5 seconds', async () => {
      const { reasons } = await score(makeAccount({ created_at: FIVE_SECONDS_AGO, confirmed: true }))
      expect(reasons.some(r => r.includes('Email confirmed within'))).toBe(true)
    })

    it('does not flag confirmation on an old account', async () => {
      const { reasons } = await score(makeAccount({ created_at: THIRTY_MIN_AGO, confirmed: true }))
      expect(reasons.some(r => r.includes('Email confirmed within'))).toBe(false)
    })
  })

  describe('account property signals', () => {
    function withAccount(props: Partial<AdminAccount['account']>): AdminAccount {
      const a = makeAccount()
      return { ...a, account: { ...a.account, ...props } }
    }

    it('flags no avatar after 24h when enabled', async () => {
      const { reasons } = await score(
        { ...makeAccount({ created_at: TWO_DAYS_AGO }), account: { ...makeAccount().account, avatar: '/missing.png' } },
        { noAvatar: { enabled: true, score: 10 } }
      )
      expect(reasons.some(r => r.includes('No profile picture after 24+'))).toBe(true)
    })

    it('does not flag no avatar when disabled', async () => {
      const { reasons } = await score(
        { ...makeAccount({ created_at: TWO_DAYS_AGO }), account: { ...makeAccount().account, avatar: '/missing.png' } },
        { noAvatar: { enabled: false, score: 10 } }
      )
      expect(reasons.some(r => r.includes('No profile picture'))).toBe(false)
    })

    it('flags avatar set within 1 min of account creation', async () => {
      const { reasons } = await score(makeAccount({ created_at: FIVE_SECONDS_AGO }))
      expect(reasons.some(r => r.includes('Avatar set within 1 min'))).toBe(true)
    })

    it('flags account that self-identifies as a bot', async () => {
      const { reasons } = await score(withAccount({ bot: true }))
      expect(reasons.some(r => r.includes('self-identifies as a bot'))).toBe(true)
    })

    it('flags empty bio after 20+ min when enabled', async () => {
      const { reasons } = await score(withAccount({ note: '' }), { emptyBio: { enabled: true, score: 8 } })
      expect(reasons.some(r => r.includes('Empty bio'))).toBe(true)
    })

    it('does not flag empty bio when disabled', async () => {
      const { reasons } = await score(withAccount({ note: '' }), { emptyBio: { enabled: false, score: 8 } })
      expect(reasons.some(r => r.includes('Empty bio'))).toBe(false)
    })

    it('flags no header after 24h when enabled', async () => {
      const { reasons } = await score(
        { ...makeAccount({ created_at: TWO_DAYS_AGO }), account: { ...makeAccount().account, header: '/missing.png' } },
        { noHeader: { enabled: true, score: 5 } }
      )
      expect(reasons.some(r => r.includes('No header'))).toBe(true)
    })

    it('does not flag no header when noHeader is disabled', async () => {
      const { reasons } = await score(
        { ...makeAccount({ created_at: TWO_DAYS_AGO }), account: { ...makeAccount().account, header: '/missing.png' } },
        { noHeader: { enabled: false, score: 5 } }
      )
      expect(reasons.some(r => r.includes('No header'))).toBe(false)
    })

    it('flags zero posts after 20+ min', async () => {
      const { reasons } = await score(withAccount({ statuses_count: 0 }))
      expect(reasons.some(r => r.includes('Zero posts after 20+ min'))).toBe(true)
    })

    it('does not flag zero posts when noPosts is disabled', async () => {
      const { reasons } = await score(withAccount({ statuses_count: 0 }), { noPosts: { enabled: false, score: 5 } })
      expect(reasons.some(r => r.includes('Zero posts'))).toBe(false)
    })

    it('uses custom score for zero posts', async () => {
      const { reasons } = await score(withAccount({ statuses_count: 0 }), { noPosts: { enabled: true, score: 15 } })
      const m = reasons.find(r => r.includes('Zero posts'))
      expect(m).toContain('(+15)')
    })

    it('flags missing display name', async () => {
      const { reasons } = await score(withAccount({ display_name: '' }))
      expect(reasons.some(r => r.includes('No display name'))).toBe(true)
    })

    it('flags display name containing a URL', async () => {
      const { reasons } = await score(withAccount({ display_name: 'Alice https://shop.example.com' }))
      const m = reasons.find(r => r.includes('Display name contains a URL'))
      expect(m).toBeDefined()
      expect(m).not.toContain('(homoglyph)')
    })

    it('catches homoglyph URL in display name', async () => {
      // Fullwidth Ｈ — bypasses naive case-only matching
      const { reasons } = await score(withAccount({ display_name: 'Alice ｈttps://shop.example.com' }))
      const m = reasons.find(r => r.includes('Display name contains a URL'))
      expect(m).toBeDefined()
      expect(m).toContain('(homoglyph)')
    })

    it('flags all-caps display name with fullwidth letters', async () => {
      // Fullwidth Latin should normalize through normalizeKeepCase and be detected as caps
      const { reasons } = await score(withAccount({ display_name: 'ＡＬＩＣＥ' }))
      expect(reasons.some(r => r.includes('all-caps'))).toBe(true)
    })

    it('flags all-caps display name', async () => {
      const { reasons } = await score(withAccount({ display_name: 'ALICE SMITH' }))
      expect(reasons.some(r => r.includes('all-caps'))).toBe(true)
    })

    it('flags excessive emoji in display name', async () => {
      const { reasons } = await score(withAccount({ display_name: 'Alice 🎉🎊🎈🎁🎀🎗️' }))
      expect(reasons.some(r => r.includes('excessive emoji'))).toBe(true)
    })

    it('flags clean payment domain in profile fields (no homoglyph marker)', async () => {
      const { reasons } = await score({
        ...makeAccount(),
        account: {
          ...makeAccount().account,
          fields: [{ name: 'Tip', value: 'paypal.com/me/x', verified_at: null }],
        },
      })
      const m = reasons.find(r => r.includes('Profile fields contain payment/fundraising'))
      expect(m).toBeDefined()
      expect(m).not.toContain('(homoglyph)')
    })

    it('catches homoglyph payment domain in profile fields', async () => {
      // Cyrillic а in "paypal.com" — visible text, since cleanHtml strips href attributes
      const { reasons } = await score({
        ...makeAccount(),
        account: {
          ...makeAccount().account,
          fields: [{ name: 'Tip', value: 'pаypal.com/me/x', verified_at: null }],
        },
      })
      const m = reasons.find(r => r.includes('Profile fields contain payment/fundraising'))
      expect(m).toBeDefined()
      expect(m).toContain('(homoglyph)')
    })

    it('does not flag payment link when paymentDomains is disabled', async () => {
      const { reasons } = await score(
        { ...makeAccount(), account: { ...makeAccount().account, fields: [{ name: 'Tip', value: 'paypal.com/me/x', verified_at: null }] } },
        { paymentDomains: { enabled: false, score: 20 } }
      )
      expect(reasons.some(r => r.includes('payment/fundraising'))).toBe(false)
    })

    it('uses custom score for payment domain match', async () => {
      const { reasons } = await score(
        { ...makeAccount(), account: { ...makeAccount().account, fields: [{ name: 'Tip', value: 'paypal.com/me/x', verified_at: null }] } },
        { paymentDomains: { enabled: true, score: 42 } }
      )
      const m = reasons.find(r => r.includes('payment/fundraising'))
      expect(m).toContain('(+42)')
    })

    it('uses custom domain list for paymentDomains', async () => {
      const { reasons } = await score(
        { ...makeAccount(), account: { ...makeAccount().account, fields: [{ name: 'Pay', value: 'custompay.example/u/alice', verified_at: null }] } },
        { paymentDomains: { enabled: true, domains: new Set(['custompay.example']), score: 20 } }
      )
      expect(reasons.some(r => r.includes('payment/fundraising'))).toBe(true)
    })

    it('custom paymentDomains list replaces defaults (paypal.com no longer flagged)', async () => {
      const { reasons } = await score(
        { ...makeAccount(), account: { ...makeAccount().account, fields: [{ name: 'Tip', value: 'paypal.com/me/x', verified_at: null }] } },
        { paymentDomains: { enabled: true, domains: new Set(['custompay.example']), score: 20 } }
      )
      expect(reasons.some(r => r.includes('payment/fundraising'))).toBe(false)
    })

    it('flags commercial platform link in profile fields', async () => {
      const { reasons } = await score({
        ...makeAccount(),
        account: { ...makeAccount().account, fields: [{ name: 'Shop', value: 'etsy.com/shop/alice', verified_at: null }] },
      })
      expect(reasons.some(r => r.includes('commercial platform link'))).toBe(true)
    })

    it('does not flag commercial platform link when commercialDomains is disabled', async () => {
      const { reasons } = await score(
        { ...makeAccount(), account: { ...makeAccount().account, fields: [{ name: 'Shop', value: 'etsy.com/shop/alice', verified_at: null }] } },
        { commercialDomains: { enabled: false, score: 8 } }
      )
      expect(reasons.some(r => r.includes('commercial platform link'))).toBe(false)
    })

    it('uses custom domain list for commercialDomains', async () => {
      const { reasons } = await score(
        { ...makeAccount(), account: { ...makeAccount().account, fields: [{ name: 'Shop', value: 'mystore.example/products', verified_at: null }] } },
        { commercialDomains: { enabled: true, domains: new Set(['mystore.example']), score: 8 } }
      )
      expect(reasons.some(r => r.includes('commercial platform link'))).toBe(true)
    })

    it('custom commercialDomains list replaces defaults (etsy.com no longer flagged)', async () => {
      const { reasons } = await score(
        { ...makeAccount(), account: { ...makeAccount().account, fields: [{ name: 'Shop', value: 'etsy.com/shop/alice', verified_at: null }] } },
        { commercialDomains: { enabled: true, domains: new Set(['mystore.example']), score: 8 } }
      )
      expect(reasons.some(r => r.includes('commercial platform link'))).toBe(false)
    })

    it('flags 2+ profile fields added within 1 min of account creation', async () => {
      const { reasons } = await score({
        ...makeAccount({ created_at: FIVE_SECONDS_AGO }),
        account: {
          ...makeAccount().account,
          fields: [
            { name: 'Website', value: '<a href="https://example.com">example.com</a>', verified_at: null },
            { name: 'Shop', value: '<a href="https://shop.example.com">shop</a>', verified_at: null },
          ],
        },
      })
      expect(reasons.some(r => r.includes('profile links added within 1 min'))).toBe(true)
    })
  })

  describe('business/commercial signals', () => {
    function withNote(note: string): AdminAccount {
      const a = makeAccount()
      return { ...a, account: { ...a.account, note } }
    }

    it('flags business entity suffix in display name', async () => {
      const a = makeAccount()
      const { reasons } = await score({ ...a, account: { ...a.account, display_name: 'Acme Corp LLC' } })
      const m = reasons.find(r => r.includes('business entity suffix'))
      expect(m).toBeDefined()
      expect(m).not.toContain('(homoglyph)')
    })

    it('catches homoglyph business entity suffix', async () => {
      // "LLC" with Cyrillic С (U+0421)
      const a = makeAccount()
      const { reasons } = await score({ ...a, account: { ...a.account, display_name: 'Acme LLС' } })
      const m = reasons.find(r => r.includes('business entity suffix'))
      expect(m).toBeDefined()
      expect(m).toContain('(homoglyph)')
    })

    it('flags price/currency pattern in profile text', async () => {
      const { reasons } = await score(withNote('Get it for $99'))
      expect(reasons.some(r => r.includes('price/currency'))).toBe(true)
    })

    it('flags phone number in profile text', async () => {
      const { reasons } = await score(withNote('Call us: +1 555-123-4567'))
      expect(reasons.some(r => r.includes('phone number'))).toBe(true)
    })

    it('flags commercial emoji in profile text', async () => {
      const { reasons } = await score(withNote('🛒 visit our page'))
      expect(reasons.some(r => r.includes('commercial/business emoji'))).toBe(true)
    })
  })

  describe('invisible/zero-width chars', () => {
    function withNote(note: string): AdminAccount {
      const a = makeAccount()
      return { ...a, account: { ...a.account, note } }
    }

    it('flags zero-width space in bio', async () => {
      const { reasons } = await score(withNote('Hello​world'))
      const m = reasons.find(r => r.includes('invisible/zero-width'))
      expect(m).toBeDefined()
      expect(m).toContain('U+200B')
    })

    it('flags right-to-left override in display name', async () => {
      const a = makeAccount()
      const { reasons } = await score({ ...a, account: { ...a.account, display_name: 'Alice‮X' } })
      const m = reasons.find(r => r.includes('invisible/zero-width'))
      expect(m).toBeDefined()
      expect(m).toContain('U+202E')
    })

    it('does not flag emoji ZWJ sequences (👨‍👩‍👧‍👦)', async () => {
      const a = makeAccount()
      const { reasons } = await score({ ...a, account: { ...a.account, display_name: 'Family 👨‍👩‍👧‍👦' } })
      expect(reasons.some(r => r.includes('invisible/zero-width'))).toBe(false)
    })

    it('reports the count of invisible chars found', async () => {
      const { reasons } = await score(withNote('a​b​c⁠d'))
      const m = reasons.find(r => r.includes('invisible/zero-width'))
      expect(m).toBeDefined()
      expect(m).toContain('3 invisible/zero-width')
    })

    it('does not flag when disabled', async () => {
      const { reasons } = await score(
        withNote('Hello​world'),
        { accountSignals: { ...DEFAULT_ACCOUNT_SIGNALS, invisibleChars: { enabled: false, score: 25 } } }
      )
      expect(reasons.some(r => r.includes('invisible/zero-width'))).toBe(false)
    })

    it('uses custom score', async () => {
      const { reasons } = await score(
        withNote('Hello​world'),
        { accountSignals: { ...DEFAULT_ACCOUNT_SIGNALS, invisibleChars: { enabled: true, score: 42 } } }
      )
      const m = reasons.find(r => r.includes('invisible/zero-width'))
      expect(m).toContain('(+42)')
    })
  })

  describe('commercial keyword lists', () => {
    function withNote(note: string): AdminAccount {
      const a = makeAccount()
      return { ...a, account: { ...a.account, note } }
    }

    it('flags English commercial keyword in bio by default', async () => {
      const { reasons } = await score(withNote('visit our online store for hot deals'))
      expect(reasons.some(r => r.includes('English commercial keywords'))).toBe(true)
    })

    it('score multiplies by number of keyword matches', async () => {
      const { reasons } = await score(withNote('promo affiliate discount coupon'))
      const reason = reasons.find(r => r.includes('English commercial keywords'))
      expect(reason).toBeDefined()
      expect(reason).toContain('x4')
    })

    it('does not flag when the list is disabled', async () => {
      const { reasons } = await score(
        withNote('promo affiliate coupon'),
        { commercialKeywordLists: [{ code: 'en', label: 'English', enabled: false, score: 12, custom: null }] }
      )
      expect(reasons.some(r => r.includes('English commercial keywords'))).toBe(false)
    })

    it('applies custom score per match', async () => {
      const { reasons } = await score(
        withNote('affiliate discount'),
        { commercialKeywordLists: [{ code: 'en', label: 'English', enabled: true, score: 5, custom: null }] }
      )
      const reason = reasons.find(r => r.includes('English commercial keywords'))
      expect(reason).toContain('(+10)') // 2 matches × 5pts
    })

    it('uses custom word list instead of default', async () => {
      const { reasons } = await score(
        withNote('superdeal megasale'),
        { commercialKeywordLists: [{ code: 'en', label: 'English', enabled: true, score: 12, custom: ['superdeal', 'megasale'] }] }
      )
      expect(reasons.some(r => r.includes('English commercial keywords'))).toBe(true)
    })

    it('does not flag default words when a custom list replaces them', async () => {
      const { reasons } = await score(
        withNote('promo affiliate'),
        { commercialKeywordLists: [{ code: 'en', label: 'English', enabled: true, score: 12, custom: ['superdeal'] }] }
      )
      expect(reasons.some(r => r.includes('English commercial keywords'))).toBe(false)
    })

    it('flags Vietnamese commercial keyword', async () => {
      const { reasons } = await score(withNote('mua hàng ngay hôm nay'))
      expect(reasons.some(r => r.includes('Vietnamese commercial keywords'))).toBe(true)
    })

    it('flags unaccented Vietnamese variant', async () => {
      const { reasons } = await score(withNote('mua hang gia re'))
      expect(reasons.some(r => r.includes('Vietnamese commercial keywords'))).toBe(true)
    })

    it('counts a single accented Vietnamese occurrence once, not twice, with homoglyph matching on', async () => {
      const { reasons } = await score(withNote('mua hàng ngay hôm nay'))
      const match = reasons.find(r => r.includes('Vietnamese commercial keywords'))
      expect(match).toBeDefined()
      expect(match).toContain('x1:')
    })

    it('folds Vietnamese đ so accented đ-terms are still caught', async () => {
      const { reasons } = await score(withNote('đầu tư ngay hôm nay'))
      const match = reasons.find(r => r.includes('Vietnamese commercial keywords'))
      expect(match).toBeDefined()
      expect(match).toContain('x1:')
    })

    it('flags Russian commercial keyword', async () => {
      const { reasons } = await score(withNote('купить товары оптом'))
      expect(reasons.some(r => r.includes('Russian commercial keywords'))).toBe(true)
    })

    it('catches Cyrillic-lookalike homoglyph evasion on English keywords', async () => {
      // "coupon" with Cyrillic о (U+043E) — bypasses naive lowercase-only matching
      const { reasons } = await score(withNote('grab a cоupon today'))
      const match = reasons.find(r => r.includes('English commercial keywords'))
      expect(match).toBeDefined()
      expect(match).toContain('(homoglyph)')
    })

    it('catches zero-width-space evasion', async () => {
      const { reasons } = await score(withNote('s​h​o​p now'))
      const match = reasons.find(r => r.includes('English commercial keywords'))
      expect(match).toBeDefined()
      expect(match).toContain('(homoglyph)')
    })

    it('does not append (homoglyph) marker for natural ASCII matches', async () => {
      const { reasons } = await score(withNote('promo affiliate coupon'))
      const match = reasons.find(r => r.includes('English commercial keywords'))
      expect(match).toBeDefined()
      expect(match).not.toContain('(homoglyph)')
    })

    it('unions matches across simple + normalized passes (Russian keyword + English homoglyph)', async () => {
      // Russian keyword survives in the simple pass (Cyrillic-text-against-Russian-list
      // works); English keyword only appears via homoglyph normalization. Both must fire.
      const { reasons } = await score(withNote('купить cоupon ru'))
      expect(reasons.some(r => r.includes('Russian commercial keywords'))).toBe(true)
      const enMatch = reasons.find(r => r.includes('English commercial keywords'))
      expect(enMatch).toBeDefined()
      expect(enMatch).toContain('(homoglyph)')
    })

    it('still counts homoglyph match when simple text contains same keyword spelling', async () => {
      // Both "coupon" (clean) and "cоupon" (Cyrillic о) — counts must reflect both,
      // marker must still fire.
      const { reasons } = await score(withNote('coupon and cоupon here'))
      const match = reasons.find(r => r.includes('English commercial keywords'))
      expect(match).toBeDefined()
      expect(match).toContain('x2')
      expect(match).toContain('(homoglyph)')
    })

    it('flags custom language list', async () => {
      const { reasons } = await score(
        withNote('comprar ahora descuento'),
        { commercialKeywordLists: [{ code: 'es', label: 'Spanish', enabled: true, score: 12, custom: ['comprar', 'descuento'] }] }
      )
      expect(reasons.some(r => r.includes('Spanish commercial keywords'))).toBe(true)
    })

    it('does not flag when keyword lists array is empty', async () => {
      const { reasons } = await score(withNote('shop affiliate buy'), { commercialKeywordLists: [] })
      expect(reasons.some(r => r.includes('commercial keywords'))).toBe(false)
    })

    it('escapes regex special chars in custom words', async () => {
      const { reasons } = await score(
        withNote('buy.now'),
        { commercialKeywordLists: [{ code: 'en', label: 'English', enabled: true, score: 12, custom: ['buy.now'] }] }
      )
      expect(reasons.some(r => r.includes('English commercial keywords'))).toBe(true)
    })
  })

  describe('custom keyword groups', () => {
    it('flags a keyword from a custom group found in the bio', async () => {
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: 'Check out my awesome deals!' } }
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'promo', label: 'Promo', enabled: true, score: 10, words: ['deals'], targets: { displayName: true, bio: true, posts: true } }],
      })
      expect(reasons.some(r => r.includes('"Promo" keywords'))).toBe(true)
    })

    it('does not flag when the group is disabled', async () => {
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: 'Check out my awesome deals!' } }
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'promo', label: 'Promo', enabled: false, score: 10, words: ['deals'], targets: { displayName: true, bio: true, posts: true } }],
      })
      expect(reasons.some(r => r.includes('"Promo" keywords'))).toBe(false)
    })

    it('uses custom score per match', async () => {
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: 'Check out my awesome deals!' } }
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'promo', label: 'Promo', enabled: true, score: 7, words: ['deals'], targets: { displayName: true, bio: true, posts: true } }],
      })
      const m = reasons.find(r => r.includes('"Promo" keywords'))
      expect(m).toContain('(+7)')
    })

    it('respects targets: bio-only group does not scan display name', async () => {
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, display_name: 'deals maven', note: 'Nothing suspicious here.' } }
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'promo', label: 'Promo', enabled: true, score: 10, words: ['deals'], targets: { displayName: false, bio: true, posts: true } }],
      })
      expect(reasons.some(r => r.includes('"Promo" keywords'))).toBe(false)
    })

    it('matches a keyword in the username when the username target is on', async () => {
      const account = makeAccount({ username: 'casino_king', account: { ...makeAccount().account, display_name: '', note: '' } })
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'gamble', label: 'Gamble', enabled: true, score: 10, words: ['casino'], targets: { displayName: false, bio: false, posts: false, username: true, email: false }, wordBoundary: false }],
      })
      expect(reasons.some(r => r.includes('"Gamble" keywords'))).toBe(true)
    })

    it('does not scan the username when the username target is off', async () => {
      const account = makeAccount({ username: 'casino_king', account: { ...makeAccount().account, display_name: '', note: '' } })
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'gamble', label: 'Gamble', enabled: true, score: 10, words: ['casino'], targets: { displayName: true, bio: true, posts: true }, wordBoundary: false }],
      })
      expect(reasons.some(r => r.includes('"Gamble" keywords'))).toBe(false)
    })

    it('matches a keyword in the email when the email target is on', async () => {
      const account = makeAccount({ email: 'promo@spamdomain.biz', account: { ...makeAccount().account, display_name: '', note: '' } })
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'dom', label: 'Domains', enabled: true, score: 10, words: ['spamdomain'], targets: { displayName: false, bio: false, posts: false, username: false, email: true }, wordBoundary: false }],
      })
      expect(reasons.some(r => r.includes('"Domains" keywords'))).toBe(true)
    })

    it('does not throw or match when the email target is on but the account has no email (remote account)', async () => {
      const account = makeAccount({ email: undefined, account: { ...makeAccount().account, display_name: '', note: '' } })
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'dom', label: 'Domains', enabled: true, score: 10, words: ['spamdomain'], targets: { displayName: false, bio: false, posts: false, username: false, email: true }, wordBoundary: false }],
      })
      expect(reasons.some(r => r.includes('"Domains" keywords'))).toBe(false)
    })

    it('a group with targets omitted (legacy) does not scan the username', async () => {
      const account = makeAccount({ username: 'casino_king', account: { ...makeAccount().account, display_name: '', note: '' } })
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'gamble', label: 'Gamble', enabled: true, score: 10, words: ['casino'], wordBoundary: false }],
      })
      expect(reasons.some(r => r.includes('"Gamble" keywords'))).toBe(false)
    })

    it('keeps per-target matchers separate: a username-only and an email-only group each match only their own field', async () => {
      const account = makeAccount({
        username: 'casino_king',
        email: 'promo@spamdomain.biz',
        account: { ...makeAccount().account, display_name: '', note: '' },
      })
      const { reasons } = await score(account, {
        customKeywordGroups: [
          // "spamdomain" lives only in the email; scanning the username must not find it.
          { id: 'user', label: 'UserOnly', enabled: true, score: 10, words: ['spamdomain'], targets: { displayName: false, bio: false, posts: false, username: true, email: false }, wordBoundary: false },
          // "casino" lives only in the username; scanning the email must not find it.
          { id: 'mail', label: 'MailOnly', enabled: true, score: 10, words: ['casino'], targets: { displayName: false, bio: false, posts: false, username: false, email: true }, wordBoundary: false },
        ],
      })
      expect(reasons.some(r => r.includes('"UserOnly" keywords'))).toBe(false)
      expect(reasons.some(r => r.includes('"MailOnly" keywords'))).toBe(false)
    })

    it('matches a keyword spanning a targeted profile field and the username together', async () => {
      const a = makeAccount()
      const account = makeAccount({ username: 'casino_king', account: { ...a.account, display_name: 'deals maven', note: '' } })
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'mix', label: 'Mix', enabled: true, score: 10, words: ['deals', 'casino'], targets: { displayName: true, bio: false, posts: false, username: true, email: false }, wordBoundary: false }],
      })
      const m = reasons.find(r => r.includes('"Mix" keywords'))
      expect(m).toBeDefined()
      expect(m).toContain('x2')
    })

    it('does not match mid-word by default (wordBoundary omitted)', async () => {
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: 'wholesaledeals available now' } }
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'promo', label: 'Promo', enabled: true, score: 10, words: ['deals'], targets: { displayName: true, bio: true, posts: true } }],
      })
      expect(reasons.some(r => r.includes('"Promo" keywords'))).toBe(false)
    })

    it('matches mid-word when wordBoundary is false', async () => {
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: 'wholesaledeals available now' } }
      const { reasons } = await score(account, {
        customKeywordGroups: [{ id: 'promo', label: 'Promo', enabled: true, score: 10, words: ['deals'], targets: { displayName: true, bio: true, posts: true }, wordBoundary: false }],
      })
      expect(reasons.some(r => r.includes('"Promo" keywords'))).toBe(true)
    })

    describe('regex mode (useRegex: true)', () => {
      it('matches using the pattern, not a literal phrase', async () => {
        const a = makeAccount()
        const account = { ...a, account: { ...a.account, note: 'dm me for prices' } }
        const { reasons } = await score(account, {
          customKeywordGroups: [{ id: 'g', label: 'Prices', enabled: true, score: 10, words: ['pric(e|ing)s?'], targets: { displayName: true, bio: true, posts: true }, useRegex: true }],
        })
        expect(reasons.some(r => r.includes('"Prices" (with regex) keywords'))).toBe(true)
      })

      it('ignores wordBoundary in regex mode — the pattern controls matching directly', async () => {
        const a = makeAccount()
        const account = { ...a, account: { ...a.account, note: 'wholesaledeals available now' } }
        const { reasons } = await score(account, {
          customKeywordGroups: [{ id: 'g', label: 'Deals', enabled: true, score: 10, words: ['deals'], targets: { displayName: true, bio: true, posts: true }, useRegex: true, wordBoundary: true }],
        })
        // "deals" as a bare regex matches mid-word regardless of wordBoundary,
        // same as native regex mode ignoring \b unless the pattern adds it.
        expect(reasons.some(r => r.includes('"Deals" (with regex) keywords'))).toBe(true)
      })

      it('skips a group whose only pattern is invalid rather than throwing', async () => {
        const a = makeAccount()
        const account = { ...a, account: { ...a.account, note: 'casino night' } }
        const { reasons } = await score(account, {
          customKeywordGroups: [{ id: 'g', label: 'Broken', enabled: true, score: 10, words: ['[unterminated'], targets: { displayName: true, bio: true, posts: true }, useRegex: true }],
        })
        expect(reasons.some(r => r.includes('"Broken" keywords'))).toBe(false)
      })

      it('respects field targets the same way literal mode does', async () => {
        const a = makeAccount()
        const account = { ...a, account: { ...a.account, display_name: 'deals maven', note: 'Nothing suspicious here.' } }
        const { reasons } = await score(account, {
          customKeywordGroups: [{ id: 'g', label: 'Deals', enabled: true, score: 10, words: ['deals'], targets: { displayName: false, bio: true, posts: true }, useRegex: true }],
        })
        expect(reasons.some(r => r.includes('"Deals" keywords'))).toBe(false)
      })

      it('matches via the precompiled RE2 path used during real scans', async () => {
        const a = makeAccount()
        const account = { ...a, account: { ...a.account, note: 'buy now, prices slashed' } }
        const { reasons } = await score(account, {
          compiledRegexes: {
            paymentRe: null,
            commercialRe: null,
            kwPatterns: [],
            customGroupPatterns: [
              { label: 'Prices', score: 10, pattern: { kind: 're2', value: RE2JS.compile('pric(e|ing)s?', RE2JS.CASE_INSENSITIVE) }, targets: { displayName: true, bio: true, posts: true } },
            ],
          },
        })
        expect(reasons.some(r => r.includes('"Prices" (with regex) keywords'))).toBe(true)
      })

      it('does not add the "(with regex)" note for a literal-mode group', async () => {
        const a = makeAccount()
        const account = { ...a, account: { ...a.account, note: 'casino night' } }
        const { reasons } = await score(account, {
          customKeywordGroups: [{ id: 'g', label: 'Gambling', enabled: true, score: 10, words: ['casino'], targets: { displayName: true, bio: true, posts: true } }],
        })
        expect(reasons.some(r => r.includes('"Gambling" keywords'))).toBe(true)
        expect(reasons.some(r => r.includes('with regex'))).toBe(false)
      })
    })

    // Real scans use opts.compiledRegexes (precompiled once per scan) rather than
    // customKeywordGroups (rebuilt per account); it must honor targets too.
    describe('precompiled regex path (used during real scans)', () => {
      it('respects targets: bio-only group does not scan display name', async () => {
        const a = makeAccount()
        const account = { ...a, account: { ...a.account, display_name: 'deals maven', note: 'Nothing suspicious here.' } }
        const { reasons } = await score(account, {
          compiledRegexes: {
            paymentRe: null,
            commercialRe: null,
            kwPatterns: [],
            customGroupPatterns: [
              { label: 'Promo', score: 10, pattern: { kind: 'native', value: /\b(deals)\b/gi }, targets: { displayName: false, bio: true, posts: true } },
            ],
          },
        })
        expect(reasons.some(r => r.includes('"Promo" keywords'))).toBe(false)
      })

      it('flags a match when the keyword is in a targeted field', async () => {
        const a = makeAccount()
        const account = { ...a, account: { ...a.account, note: 'Check out my awesome deals!' } }
        const { reasons } = await score(account, {
          compiledRegexes: {
            paymentRe: null,
            commercialRe: null,
            kwPatterns: [],
            customGroupPatterns: [
              { label: 'Promo', score: 10, pattern: { kind: 'native', value: /\b(deals)\b/gi }, targets: { displayName: true, bio: true, posts: true } },
            ],
          },
        })
        expect(reasons.some(r => r.includes('"Promo" keywords'))).toBe(true)
      })

      it('scans the username when the username target is on', async () => {
        const account = makeAccount({ username: 'casino_king', account: { ...makeAccount().account, display_name: '', note: '' } })
        const { reasons } = await score(account, {
          compiledRegexes: {
            paymentRe: null,
            commercialRe: null,
            kwPatterns: [],
            customGroupPatterns: [
              { label: 'Gamble', score: 10, pattern: { kind: 'native', value: /(casino)/gi }, targets: { displayName: false, bio: false, posts: false, username: true, email: false } },
            ],
          },
        })
        expect(reasons.some(r => r.includes('"Gamble" keywords'))).toBe(true)
      })

      it('scans the email when the email target is on', async () => {
        const account = makeAccount({ email: 'promo@spamdomain.biz', account: { ...makeAccount().account, display_name: '', note: '' } })
        const { reasons } = await score(account, {
          compiledRegexes: {
            paymentRe: null,
            commercialRe: null,
            kwPatterns: [],
            customGroupPatterns: [
              { label: 'Domains', score: 10, pattern: { kind: 'native', value: /(spamdomain)/gi }, targets: { displayName: false, bio: false, posts: false, username: false, email: true } },
            ],
          },
        })
        expect(reasons.some(r => r.includes('"Domains" keywords'))).toBe(true)
      })

      it('does not scan the email when the email target is off even if the pattern would match', async () => {
        const account = makeAccount({ email: 'promo@spamdomain.biz', account: { ...makeAccount().account, display_name: '', note: '' } })
        const { reasons } = await score(account, {
          compiledRegexes: {
            paymentRe: null,
            commercialRe: null,
            kwPatterns: [],
            customGroupPatterns: [
              { label: 'Domains', score: 10, pattern: { kind: 'native', value: /(spamdomain)/gi }, targets: { displayName: true, bio: true, posts: true, username: false, email: false } },
            ],
          },
        })
        expect(reasons.some(r => r.includes('"Domains" keywords'))).toBe(false)
      })
    })
  })

  describe('homoglyph matching toggle', () => {
    function withNote(note: string): AdminAccount {
      const a = makeAccount()
      return { ...a, account: { ...a.account, note } }
    }

    it('does not catch Cyrillic evasion when disabled', async () => {
      // "coupon" with Cyrillic о — surrounding words are not keywords so this is the only possible match
      const { reasons } = await score(
        withNote('a cоupon around'),
        { homoglyphMatching: { enabled: false } }
      )
      expect(reasons.some(r => r.includes('English commercial keywords'))).toBe(false)
    })

    it('does not catch zero-width-space evasion when disabled', async () => {
      const { reasons } = await score(
        withNote('a s​h​o​p now around'),
        { homoglyphMatching: { enabled: false } }
      )
      expect(reasons.some(r => r.includes('English commercial keywords'))).toBe(false)
    })

    it('still catches plain ASCII keywords when disabled', async () => {
      const { reasons } = await score(
        withNote('visit our online store for hot deals'),
        { homoglyphMatching: { enabled: false } }
      )
      const match = reasons.find(r => r.includes('English commercial keywords'))
      expect(match).toBeDefined()
      expect(match).not.toContain('(homoglyph)')
    })

    it('does not catch fullwidth URL in display name when disabled', async () => {
      // ｈttps with fullwidth ｈ — only caught via normalization
      const a = makeAccount()
      const { reasons } = await score(
        { ...a, account: { ...a.account, display_name: 'Alice ｈttps://shop.example.com' } },
        { homoglyphMatching: { enabled: false } }
      )
      expect(reasons.some(r => r.includes('Display name contains a URL'))).toBe(false)
    })

    it('does not catch Cyrillic payment domain in post when disabled', async () => {
      // paypal.com with Cyrillic а — only caught via normalization
      const { reasons } = await score(
        withNote('check out pаypal.com'),
        { homoglyphMatching: { enabled: false } }
      )
      expect(reasons.some(r => r.includes('payment/fundraising platform link'))).toBe(false)
    })
  })

  describe('language check', () => {
    // franc is mocked globally to return 'und' (undetermined) — tests that need a
    // detected language override the mock with an ISO 639-3 code (e.g. 'spa' → 'es').
    async function scoreWithLang(account: AdminAccount, instanceLanguage: string, options = {}) {
      const { scoreAccount } = await import('./scanner-scoring.js')
      return scoreAccount(account, instanceLanguage, 'https://test.social', 'tok', null, new Map(), new Map(), options)
    }

    async function mockDetectedLanguage(code: string) {
      const { franc } = await import('franc')
      vi.mocked(franc).mockReturnValue(code)
    }

    afterEach(async () => {
      const { franc } = await import('franc')
      vi.mocked(franc).mockReturnValue('und')
    })

    const longBio = 'This biography is long enough to trigger language detection and should exceed one hundred characters in total length.'

    it('flags when detected bio language differs from instance language', async () => {
      await mockDetectedLanguage('spa')
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: longBio } }
      const { reasons } = await scoreWithLang(account, 'en')
      expect(reasons.some(r => r.includes("Bio/reason language (es) doesn't match instance language (en)"))).toBe(true)
    })

    it('does not flag when detected bio language matches instance language', async () => {
      await mockDetectedLanguage('eng')
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: longBio } }
      const { reasons } = await scoreWithLang(account, 'en')
      expect(reasons.some(r => r.includes("doesn't match instance language"))).toBe(false)
    })

    it('skips the check when bio language cannot be determined', async () => {
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: longBio } }
      const { reasons } = await scoreWithLang(account, 'en')
      expect(reasons.some(r => r.includes("doesn't match instance language"))).toBe(false)
    })

    it('does not flag when languageCheck is disabled', async () => {
      await mockDetectedLanguage('spa')
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: longBio } }
      const { reasons } = await scoreWithLang(account, 'en', { languageCheck: { enabled: false } })
      expect(reasons.some(r => r.includes("doesn't match instance language"))).toBe(false)
    })

    it('uses configurable score when provided', async () => {
      await mockDetectedLanguage('spa')
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: longBio } }
      const { reasons } = await scoreWithLang(account, 'en', { languageCheck: { enabled: true, score: 42 } })
      const match = reasons.find(r => r.includes("doesn't match instance language"))
      expect(match).toContain('(+42)')
    })

    it('does not flag when bio is shorter than 100 characters', async () => {
      const a = makeAccount()
      const account = { ...a, account: { ...a.account, note: 'Short bio.' } }
      const { reasons } = await scoreWithLang(account, 'en')
      expect(reasons.some(r => r.includes("doesn't match instance language"))).toBe(false)
    })
  })

  describe('post content signals', () => {
    function makePost(overrides: {
      content?: string
      tags?: { name: string }[]
      mentions?: { id: string; username: string; acct: string; url: string }[]
      created_at?: string
    } = {}) {
      return {
        content: overrides.content ?? '<p>Hello world</p>',
        tags: overrides.tags ?? [],
        mentions: overrides.mentions ?? [],
        created_at: overrides.created_at ?? THIRTY_MIN_AGO,
      }
    }

    async function scoreWithPosts(
      posts: ReturnType<typeof makePost>[],
      accountOverrides: Partial<AdminAccount> = {}
    ) {
      const mastodon = await import('./scanner-mastodon.js')
      vi.mocked(mastodon.mastodonFetch).mockResolvedValueOnce({ data: posts, next: null })
      const base = makeAccount(accountOverrides)
      const a = { ...base, account: { ...base.account, statuses_count: posts.length } }
      const { scoreAccount } = await import('./scanner-scoring.js')
      return scoreAccount(a, null, 'https://test.social', 'tok', null, new Map(), new Map(), {})
    }

    it('flags duplicate posts (>50% identical)', async () => {
      const posts = [
        makePost({ content: '<p>Buy now!</p>' }),
        makePost({ content: '<p>Buy now!</p>' }),
        makePost({ content: '<p>Buy now!</p>' }),
        makePost({ content: '<p>Buy now!</p>' }),
        makePost({ content: '<p>Something different</p>' }),
      ]
      const { reasons } = await scoreWithPosts(posts)
      const m = reasons.find(r => r.includes('duplicate posts'))
      expect(m).toBeDefined()
      expect(m).not.toContain('(homoglyph)')
    })

    it('does not flag when all posts are unique', async () => {
      const posts = [
        makePost({ content: '<p>Post one</p>' }),
        makePost({ content: '<p>Post two</p>' }),
        makePost({ content: '<p>Post three</p>' }),
      ]
      const { reasons } = await scoreWithPosts(posts)
      expect(reasons.some(r => r.includes('duplicate posts'))).toBe(false)
    })

    it('catches homoglyph-rotated reposts (collapses via normalization)', async () => {
      // Same payload, rotating Cyrillic confusables — simple lowercase wouldn't dedupe these.
      const posts = [
        makePost({ content: '<p>Buy now!</p>' }),
        makePost({ content: '<p>Buу now!</p>' }), // Cyrillic у
        makePost({ content: '<p>Buy nоw!</p>' }), // Cyrillic о
        makePost({ content: '<p>Buу nоw!</p>' }), // both
        makePost({ content: '<p>Something different</p>' }),
      ]
      const { reasons } = await scoreWithPosts(posts)
      const m = reasons.find(r => r.includes('duplicate posts'))
      expect(m).toBeDefined()
      expect(m).toContain('(homoglyph)')
    })

    it('flags excessive hashtag use (avg >10)', async () => {
      const tags = Array.from({ length: 11 }, (_, i) => ({ name: `tag${i}` }))
      const { reasons } = await scoreWithPosts([makePost({ tags })])
      expect(reasons.some(r => r.includes('Excessive hashtag'))).toBe(true)
    })

    it('flags high hashtag use (avg >5)', async () => {
      const tags = Array.from({ length: 6 }, (_, i) => ({ name: `tag${i}` }))
      const { reasons } = await scoreWithPosts([makePost({ tags })])
      expect(reasons.some(r => r.includes('High hashtag'))).toBe(true)
    })

    it('flags excessive mentions (avg >5)', async () => {
      const mentions = Array.from({ length: 6 }, (_, i) => ({ id: `${i}`, username: `u${i}`, acct: `u${i}`, url: '' }))
      const { reasons } = await scoreWithPosts([makePost({ mentions })])
      expect(reasons.some(r => r.includes('Excessive mentions'))).toBe(true)
    })

    it('flags high mention rate (avg >2)', async () => {
      const mentions = Array.from({ length: 3 }, (_, i) => ({ id: `${i}`, username: `u${i}`, acct: `u${i}`, url: '' }))
      const { reasons } = await scoreWithPosts([makePost({ mentions })])
      expect(reasons.some(r => r.includes('High mention rate'))).toBe(true)
    })

    it('flags URL-only posts when >70% of posts are just a URL', async () => {
      const posts = [
        makePost({ content: 'https://example.com/spam1' }),
        makePost({ content: 'https://example.com/spam2' }),
        makePost({ content: 'https://example.com/spam3' }),
        makePost({ content: '<p>Hello there</p>' }),
      ]
      const { reasons } = await scoreWithPosts(posts)
      expect(reasons.some(r => r.includes('contain only a URL'))).toBe(true)
    })

    it('flags burst posting — 5+ posts within 2 min', async () => {
      const base = Date.now()
      const posts = Array.from({ length: 5 }, (_, i) =>
        makePost({ created_at: new Date(base - i * 20_000).toISOString() }) // 20 s apart, 80 s window
      )
      const { reasons } = await scoreWithPosts(posts)
      expect(reasons.some(r => r.includes('burst posting'))).toBe(true)
    })

    it('flags first post within 2 min of registration', async () => {
      const accountCreated = new Date(Date.now() - 30 * 60_000)
      const postCreated = new Date(accountCreated.getTime() + 60_000) // 1 min after signup
      const { reasons } = await scoreWithPosts(
        [makePost({ created_at: postCreated.toISOString() })],
        { created_at: accountCreated.toISOString() }
      )
      expect(reasons.some(r => r.includes('Posted within') && r.includes('min of registration'))).toBe(true)
    })

    it('flags very high post rate (>20 posts/hr)', async () => {
      // 30-min-old account, statuses_count=11 → 11/0.5hr = 22/hr
      const mastodon = await import('./scanner-mastodon.js')
      vi.mocked(mastodon.mastodonFetch).mockResolvedValueOnce({ data: [], next: null })
      const base = makeAccount({ created_at: THIRTY_MIN_AGO })
      const a = { ...base, account: { ...base.account, statuses_count: 11 } }
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(a, null, 'https://test.social', 'tok', null, new Map(), new Map(), {})
      expect(reasons.some(r => r.includes('Very high post rate'))).toBe(true)
    })
  })

  describe('shared IP scoring', () => {
    it('flags IP shared with 2+ other accounts in the batch', async () => {
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map([['1.2.3.4', 3]]), new Map(), {})
      expect(reasons.some(r => r.includes('IP shared with') && r.includes('other accounts'))).toBe(true)
    })

    it('flags IP shared with 1 other account', async () => {
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map([['1.2.3.4', 2]]), new Map(), {})
      expect(reasons.some(r => r.includes('IP shared with another account'))).toBe(true)
    })

    it('does not flag a unique IP', async () => {
      const { scoreAccount } = await import('./scanner-scoring.js')
      const { reasons } = await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {})
      expect(reasons.some(r => r.includes('IP shared'))).toBe(false)
    })

    it('matches IPv6 addresses on /64 prefix, not exact', async () => {
      const { scoreAccount } = await import('./scanner-scoring.js')
      const account = makeAccount({
        ip: '2405:201:5c03:16e:31ab:c65f:ad25:e484',
        ips: [{ ip: '2405:201:5c03:16e:31ab:c65f:ad25:e484', used_at: THIRTY_MIN_AGO }],
      })
      // The seenIps map is keyed by /64 bucket — two other accounts in the same
      // ISP allocation but with different lower 64 bits.
      const { reasons } = await scoreAccount(account, null, 'https://test.social', 'tok', null,
        new Map([['2405:201:5c03:16e::/64', 3]]), new Map(), {})
      expect(reasons.some(r => r.includes('IP shared with 2 other accounts'))).toBe(true)
      expect(reasons.some(r => r.includes('2405:201:5c03:16e::/64'))).toBe(true)
    })

    it('does not match across different IPv6 /64 prefixes', async () => {
      const { scoreAccount } = await import('./scanner-scoring.js')
      const account = makeAccount({
        ip: '2405:201:5c03:16e:31ab:c65f:ad25:e484',
        ips: [{ ip: '2405:201:5c03:16e:31ab:c65f:ad25:e484', used_at: THIRTY_MIN_AGO }],
      })
      // Different /64 prefix in seenIps — should not flag.
      const { reasons } = await scoreAccount(account, null, 'https://test.social', 'tok', null,
        new Map([['2405:201:5c03:999::/64', 5]]), new Map(), {})
      expect(reasons.some(r => r.includes('IP shared'))).toBe(false)
    })
  })

  describe('skips external I/O when signal is disabled', () => {
    it('does not call checkTorExitNode when torExit is disabled', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipSignals: { ...DEFAULT_IP_SIGNALS, torExit: { enabled: false, score: 35 } },
      })
      expect(dns.checkTorExitNode).not.toHaveBeenCalled()
    })

    it('does not call checkStopForumSpam when stopForumSpam is disabled', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount({ email: 'user@example.info' }), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        emailSignals: { ...DEFAULT_EMAIL_SIGNALS, stopForumSpam: { enabled: false, score: 100, useBlacklist: false, hashEmail: false } },
      })
      expect(dns.checkStopForumSpam).not.toHaveBeenCalled()
    })

    it('does not call checkGravatar when gravatar is disabled', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount({ email: 'user@example.info' }), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        emailSignals: { ...DEFAULT_EMAIL_SIGNALS, gravatar: { enabled: false, score: 10 } },
      })
      expect(dns.checkGravatar).not.toHaveBeenCalled()
    })

    it('does not call checkDomainHttps when domainUnreachable is disabled', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount({ email: 'user@example.info' }), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        emailSignals: { ...DEFAULT_EMAIL_SIGNALS, domainUnreachable: { enabled: false, score: 3 } },
      })
      expect(dns.checkDomainHttps).not.toHaveBeenCalled()
    })

    it('does not fetch first following when firstFollowBskyBridgy is disabled', async () => {
      const mastodon = await import('./scanner-mastodon.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      const base = makeAccount()
      const account = { ...base, account: { ...base.account, statuses_count: 0, following_count: 5 } }
      await scoreAccount(account, null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        activitySignals: { ...DEFAULT_ACTIVITY_SIGNALS, firstFollowBskyBridgy: { enabled: false, score: 40 } },
      })
      expect(mastodon.mastodonFetch).not.toHaveBeenCalled()
    })
  })

  describe('AbuseIPDB vendor routing', () => {
    // Regression: previously the IPQS email endpoint was called whenever
    // ipqsApiKey was set, even when the active vendor was AbuseIPDB. Since
    // AbuseIPDB has no email endpoint, this surfaced as
    // "IPQualityScore email: Invalid or unauthorized key" service errors.
    it('does not call IPQS email endpoint when ipVendor is abuseipdb', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'abuseipdb-key', ipVendor: 'abuseipdb',
      })
      expect(dns.checkIpqsEmail).not.toHaveBeenCalled()
    })

    it('routes IP checks to checkAbuseIpdbIp when ipVendor is abuseipdb', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'abuseipdb-key', ipVendor: 'abuseipdb',
      })
      expect(dns.checkAbuseIpdbIp).toHaveBeenCalledTimes(1)
      expect(dns.checkIpqsIp).not.toHaveBeenCalled()
    })

    it('routes IP checks to checkIpqsIp when ipVendor is ipqs', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(makeAccount(), null, 'https://test.social', 'tok', null, new Map(), new Map(), {
        ipqsApiKey: 'ipqs-key', ipVendor: 'ipqs',
      })
      expect(dns.checkIpqsIp).toHaveBeenCalledTimes(1)
      expect(dns.checkAbuseIpdbIp).not.toHaveBeenCalled()
    })
  })

  describe('email + subaddress normalization', () => {
    it('passes normalized email (+ tag stripped) to IPQS', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(
        makeAccount({ email: 'user+spam@gmail.com' }),
        null, 'https://test.social', 'tok', null, new Map(), new Map(),
        { ipqsApiKey: 'testkey' }
      )
      expect(dns.checkIpqsEmail).toHaveBeenCalledWith('testkey', 'user@gmail.com', expect.any(Function))
    })

    it('passes normalized email to StopForumSpam (+ tag stripped)', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      // example.info is not a top email domain so StopForumSpam is actually called
      await scoreAccount(
        makeAccount({ email: 'user+spam@example.info' }),
        null, 'https://test.social', 'tok', null, new Map(), new Map(), { emailSignals: { ...DEFAULT_EMAIL_SIGNALS, stopForumSpam: { enabled: true, score: 100, useBlacklist: false, hashEmail: false } } }
      )
      expect(dns.checkStopForumSpam).toHaveBeenCalledWith('user@example.info', undefined, expect.any(Function), false)
    })

    it('asks for a hashed lookup by default and caches it apart from plain lookups', async () => {
      const dns = await import('./scanner-dns.js')
      const dbMod = await import('./db/index.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      vi.mocked(dbMod.getSfsCacheEntry).mockClear()
      vi.mocked(dbMod.setSfsCacheEntry).mockClear()
      await scoreAccount(
        makeAccount({ email: 'user@example.info' }),
        null, 'https://test.social', 'tok', null, new Map(), new Map(),
        { emailSignals: { ...DEFAULT_EMAIL_SIGNALS, stopForumSpam: { ...DEFAULT_EMAIL_SIGNALS.stopForumSpam, enabled: true } } }
      )
      expect(dns.checkStopForumSpam).toHaveBeenCalledWith('user@example.info', undefined, expect.any(Function), true)
      expect(dbMod.getSfsCacheEntry).toHaveBeenCalledWith('md5:user@example.info')
      expect(dbMod.setSfsCacheEntry).toHaveBeenCalledWith('md5:user@example.info', 0)
    })

    it('does not call StopForumSpam by default', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(
        makeAccount({ email: 'user@example.info' }),
        null, 'https://test.social', 'tok', null, new Map(), new Map(), {}
      )
      expect(dns.checkStopForumSpam).not.toHaveBeenCalled()
    })

    it('passes the configured region to StopForumSpam', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(
        makeAccount({ email: 'user+spam@example.info' }),
        null, 'https://test.social', 'tok', null, new Map(), new Map(), { sfsRegion: 'eu', emailSignals: { ...DEFAULT_EMAIL_SIGNALS, stopForumSpam: { enabled: true, score: 100, useBlacklist: false, hashEmail: false } } }
      )
      expect(dns.checkStopForumSpam).toHaveBeenCalledWith('user@example.info', 'eu', expect.any(Function), false)
    })

    it('passes normalized email to Gravatar (+ tag stripped)', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(
        makeAccount({ email: 'user+spam@example.info' }),
        null, 'https://test.social', 'tok', null, new Map(), new Map(), { emailSignals: { ...DEFAULT_EMAIL_SIGNALS, gravatar: { enabled: true, score: 10 } } }
      )
      expect(dns.checkGravatar).toHaveBeenCalledWith('user@example.info', expect.any(Function))
    })

    it('does not call Gravatar by default', async () => {
      const dns = await import('./scanner-dns.js')
      const { scoreAccount } = await import('./scanner-scoring.js')
      await scoreAccount(
        makeAccount({ email: 'user@example.info' }),
        null, 'https://test.social', 'tok', null, new Map(), new Map(), {}
      )
      expect(dns.checkGravatar).not.toHaveBeenCalled()
    })

    it('does not flag local-part digits that are only in the + tag', async () => {
      // 'alice+123456' triggers the 6+ digit regex without normalization; stripped it's just 'alice'
      const { reasons } = await score(makeAccount({ email: 'alice+123456@gmail.com' }))
      expect(reasons.some(r => r.includes('digit'))).toBe(false)
    })
  })

  describe('score cap', () => {
    it('caps the final score at 100', async () => {
      // Stop Forum Spam alone adds 100 pts; combined with other signals would exceed that
      const dns = await import('./scanner-dns.js')
      vi.mocked(dns.checkStopForumSpam).mockResolvedValueOnce(1)
      const { scoreAccount } = await import('./scanner-scoring.js')
      // use example.info so the domain goes through the DNS check path (not a top email domain)
      const a = makeAccount({ email: 'spammer@example.info', username: 'bcdfgh123456' })
      const { score: s } = await scoreAccount(a, null, 'https://test.social', 'tok', null, new Map(), new Map(), {})
      expect(s).toBe(100)
    })
  })
})

describe('scoreAccount — batch username signals', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('counts only the higher of similar username and username template when both match', async () => {
    const { scoreAccount } = await import('./scanner-scoring.js')
    const { DEFAULT_USERNAME_SIGNALS } = await import('../shared/scanner-signal-configs.js')
    const batch = ['victor12345678', 'victor87654321', 'victor11223344']
    const usernameSignals = {
      ...Object.fromEntries(Object.entries(DEFAULT_USERNAME_SIGNALS).map(([k, v]) => [k, { ...v, enabled: false }])),
      similarUsername: { ...DEFAULT_USERNAME_SIGNALS.similarUsername, enabled: true, score: 20 },
      usernameTemplate: { ...DEFAULT_USERNAME_SIGNALS.usernameTemplate, enabled: true, score: 25 },
    }
    const { signals } = await scoreAccount(
      makeAccount({ username: 'victor12345678' }), null, 'https://test.social', 'tok', null,
      new Map(), new Map(), { usernameSignals } as ScoringOptions, undefined, batch,
    )
    const batchKeys = signals.filter((s) => s.key === 'similarUsername' || s.key === 'usernameTemplate')
    // 2 others: half score on both, similar 10 and template 13; only the template counts.
    expect(batchKeys).toEqual([expect.objectContaining({ key: 'usernameTemplate', score: 13 })])
  })

  it('counts only the highest of similar username, template and numbered series', async () => {
    const { scoreAccount } = await import('./scanner-scoring.js')
    const { DEFAULT_USERNAME_SIGNALS } = await import('../shared/scanner-signal-configs.js')
    const batch = [11, 14, 17, 22, 26, 28, 32, 33, 35, 36, 38].map((n) => `namo${n}lotus`)
    const usernameSignals = {
      ...Object.fromEntries(Object.entries(DEFAULT_USERNAME_SIGNALS).map(([k, v]) => [k, { ...v, enabled: false }])),
      similarUsername: { ...DEFAULT_USERNAME_SIGNALS.similarUsername, enabled: true },
      usernameTemplate: { ...DEFAULT_USERNAME_SIGNALS.usernameTemplate, enabled: true },
      numberedUsername: { ...DEFAULT_USERNAME_SIGNALS.numberedUsername, enabled: true },
    }
    const { signals } = await scoreAccount(
      makeAccount({ username: 'namo14lotus' }), null, 'https://test.social', 'tok', null,
      new Map(), new Map(), { usernameSignals } as ScoringOptions, undefined, batch,
    )
    const batchKeys = signals.filter((s) => ['similarUsername', 'usernameTemplate', 'numberedUsername'].includes(s.key))
    // 10 others: similar 35 at its 8+ tier, numbered 45 at its 8+ tier.
    expect(batchKeys).toEqual([expect.objectContaining({ key: 'numberedUsername', score: 45 })])
  })
})
