import { describe, it, expect } from 'vitest'
import { ipBucket, scoreIpSignals, sharedIpScore } from './scanner-scoring-ip.js'
import { DEFAULT_IP_SIGNALS } from '../shared/scanner-signal-configs.js'
import type { IpqsIpResult } from './scanner-dns.js'

describe('ipBucket', () => {
  it('returns IPv4 addresses unchanged', () => {
    expect(ipBucket('1.2.3.4')).toBe('1.2.3.4')
    expect(ipBucket('192.168.0.1')).toBe('192.168.0.1')
  })

  it('groups full IPv6 addresses by /64 prefix', () => {
    expect(ipBucket('2405:201:5c03:16e:31ab:c65f:ad25:e484')).toBe('2405:201:5c03:16e::/64')
    expect(ipBucket('2405:201:5c03:16e:2097:f525:10a3:e335')).toBe('2405:201:5c03:16e::/64')
  })

  it('produces the same bucket for two IPv6 addresses on the same /64', () => {
    const a = ipBucket('2405:201:5c03:16e:31ab:c65f:ad25:e484')
    const b = ipBucket('2405:201:5c03:16e:2097:f525:10a3:e335')
    expect(a).toBe(b)
  })

  it('expands :: shorthand when computing the prefix', () => {
    expect(ipBucket('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(ipBucket('2001:db8::1234:5678')).toBe('2001:db8:0:0::/64')
  })

  it('strips leading zeros in each hextet', () => {
    expect(ipBucket('2001:0db8:0001:000a:1:2:3:4')).toBe('2001:db8:1:a::/64')
  })

  it('falls back to exact match for IPv4-mapped IPv6', () => {
    expect(ipBucket('::ffff:1.2.3.4')).toBe('::ffff:1.2.3.4')
  })

  it('falls back to exact match for malformed input', () => {
    expect(ipBucket('not:an:ip')).toBe('not:an:ip')
    expect(ipBucket('2001::xyz::1')).toBe('2001::xyz::1')
  })
})

describe('sharedIpScore', () => {
  // Calibrated against the default sharedIp.score=30.
  it('returns 0 for a unique IP (count<2)', () => {
    expect(sharedIpScore(0, 30)).toBe(0)
    expect(sharedIpScore(1, 30)).toBe(0)
  })

  it('scores a household pair gently (count=2)', () => {
    expect(sharedIpScore(2, 30)).toBe(5)
  })

  it('escalates super-linearly through the pool-sized range', () => {
    expect(sharedIpScore(3, 30)).toBe(15)
    expect(sharedIpScore(4, 30)).toBe(30)
    expect(sharedIpScore(5, 30)).toBe(50)
    expect(sharedIpScore(6, 30)).toBe(70)
  })

  it('saturates at the cap for 7+ accounts', () => {
    expect(sharedIpScore(7, 30)).toBe(80)
    expect(sharedIpScore(50, 30)).toBe(80)
  })

  it('scales the whole curve when the configured score is tuned', () => {
    // Doubling the configured score doubles every band.
    expect(sharedIpScore(2, 60)).toBe(10)
    expect(sharedIpScore(5, 60)).toBe(100)
    expect(sharedIpScore(7, 60)).toBe(160)
  })
})

describe('scoreIpSignals — vendor attribution', () => {
  // Result shaped like an IPQS hit: proxy=true so a proxy reason fires, plus
  // a fraud_score high enough to trip the default band.
  const ipqsLikeResult: IpqsIpResult = {
    fraud_score: 95, proxy: true, vpn: false, tor: false,
    bot_status: true, recent_abuse: true, country_code: 'US',
  }
  // Result shaped like an AbuseIPDB hit: proxy/vpn/bot all false (vendor
  // doesn't supply them), fraud high, recent_abuse derived from totalReports.
  const abuseipdbLikeResult: IpqsIpResult = {
    fraud_score: 95, proxy: false, vpn: false, tor: false,
    bot_status: false, recent_abuse: true, country_code: 'US',
  }

  function run(ipqsIp: IpqsIpResult, ipVendor?: 'ipqs' | 'abuseipdb') {
    return scoreIpSignals({
      ip: '1.2.3.4', uniqueIps: ['1.2.3.4'], isTorExit: false,
      ipqsIp, seenIps: new Map(), opts: {}, ipSignalConfig: DEFAULT_IP_SIGNALS,
      ipVendor,
    })
  }

  it('attributes reasons to "AbuseIPDB" when vendor is abuseipdb', () => {
    const r = run(abuseipdbLikeResult, 'abuseipdb')
    expect(r.reasons.some(s => s.includes('per AbuseIPDB'))).toBe(true)
    expect(r.reasons.every(s => !s.includes('per IPQualityScore'))).toBe(true)
    expect(r.info[0]).toMatch(/^AbuseIPDB IP:/)
  })

  it('attributes reasons to "IPQualityScore" when vendor is ipqs', () => {
    const r = run(ipqsLikeResult, 'ipqs')
    expect(r.reasons.some(s => s.includes('per IPQualityScore'))).toBe(true)
    expect(r.reasons.every(s => !s.includes('per AbuseIPDB'))).toBe(true)
    expect(r.info[0]).toMatch(/^IPQualityScore IP:/)
  })

  it('defaults to IPQualityScore attribution when vendor is undefined', () => {
    const r = run(ipqsLikeResult, undefined)
    expect(r.info[0]).toMatch(/^IPQualityScore IP:/)
  })

  it('does not fire proxy/vpn/bot reasons for an AbuseIPDB-shaped result', () => {
    const r = run(abuseipdbLikeResult, 'abuseipdb')
    expect(r.reasons.every(s => !/proxy|VPN|bot activity/i.test(s))).toBe(true)
    // But the fraud band and recent-abuse reasons MUST still fire
    expect(r.reasons.some(s => /fraud score/i.test(s))).toBe(true)
    expect(r.reasons.some(s => /recent abuse/i.test(s))).toBe(true)
  })

  it('fires proxy/vpn/bot reasons for an IPQS-shaped result', () => {
    const r = run(ipqsLikeResult, 'ipqs')
    expect(r.reasons.some(s => s.includes('proxy'))).toBe(true)
    expect(r.reasons.some(s => s.includes('bot activity'))).toBe(true)
  })
})
