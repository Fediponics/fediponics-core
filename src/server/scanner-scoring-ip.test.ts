import { describe, it, expect } from 'vitest'
import {
  ipBucket, ipSubnet, addToSubnetBatch, scoreIpSignals, sharedIpScore, recentAbuseWeight, countryLookupIps, type SubnetBatch,
} from './scanner-scoring-ip.js'
import { MAX_COUNTRY_LOOKUP_IPS } from '../shared/scanner-defaults.js'
import { DEFAULT_IP_SIGNALS } from '../shared/scanner-signal-configs.js'
import type { IpqsIpResult } from './scanner-dns.js'
import type { ScoringOptions } from './scanner-types.js'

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
    expect(sharedIpScore(2, 30)).toBe(12)
  })

  it('escalates super-linearly through the pool-sized range', () => {
    expect(sharedIpScore(3, 30)).toBe(22)
    expect(sharedIpScore(4, 30)).toBe(35)
    expect(sharedIpScore(5, 30)).toBe(48)
    expect(sharedIpScore(6, 30)).toBe(63)
    expect(sharedIpScore(7, 30)).toBe(80) // near the old table's saturation value, at the same count
    expect(sharedIpScore(8, 30)).toBe(98) // just below the cap
  })

  it('saturates at the cap once the curve would exceed it', () => {
    expect(sharedIpScore(9, 30)).toBe(100)
    expect(sharedIpScore(50, 30)).toBe(100)
  })

  it('scales the whole curve, and its cap, when the configured score is tuned', () => {
    // Doubling the configured score doubles every point on the curve, and the cap
    // scales in lockstep, so it still bites at the same account count (9), not sooner.
    expect(sharedIpScore(2, 60)).toBe(24)
    expect(sharedIpScore(5, 60)).toBe(97)
    expect(sharedIpScore(7, 60)).toBe(160)
    expect(sharedIpScore(9, 60)).toBe(200)
  })

  it('clamps a negative configured score to 0 instead of inverting the cap', () => {
    // A misconfigured negative score (reachable via the admin UI's unenforced min={1})
    // must disable the signal, not produce an unbounded negative contribution.
    expect(sharedIpScore(50, -30)).toBe(0)
    expect(sharedIpScore(2, -30)).toBe(0)
  })
})

describe('scoreIpSignals — vendor attribution', () => {
  // Result shaped like an IPQS hit: proxy=true so a proxy reason fires, plus
  // a fraud_score high enough to trip the default band.
  const ipqsLikeResult: IpqsIpResult = {
    fraud_score: 95, proxy: true, vpn: false, tor: false,
    bot_status: true, recent_abuse: true, country_code: 'US',
    isp: null, domain: null, usage_type: null,
    total_reports: null, distinct_reporters: null, abuse_velocity: null,
    active_vpn: null, active_tor: null, is_whitelisted: null, asn: null,
    mobile: null, hostnames: null, is_crawler: null, last_reported_at: null,
  }
  // Result shaped like an AbuseIPDB hit: proxy/vpn/bot all false (vendor
  // doesn't supply them), fraud high, recent_abuse derived from totalReports.
  const abuseipdbLikeResult: IpqsIpResult = {
    fraud_score: 95, proxy: false, vpn: false, tor: false,
    bot_status: false, recent_abuse: true, country_code: 'US',
    isp: null, domain: null, usage_type: null,
    total_reports: null, distinct_reporters: null, abuse_velocity: null,
    active_vpn: null, active_tor: null, is_whitelisted: null, asn: null,
    mobile: null, hostnames: null, is_crawler: null, last_reported_at: null,
  }

  function run(ipqsIp: IpqsIpResult, ipVendor?: 'ipqs' | 'abuseipdb', ipSignalConfig = DEFAULT_IP_SIGNALS) {
    return scoreIpSignals({
      ip: '1.2.3.4', uniqueIps: ['1.2.3.4'], isTorExit: false,
      ipqsIp, seenIps: new Map(), opts: {}, ipSignalConfig,
      ipVendor,
    })
  }

  // knownVpsHost defaults to disabled — these tests exercise the check explicitly enabled.
  const VPS_ENABLED_CONFIG = { ...DEFAULT_IP_SIGNALS, knownVpsHost: { enabled: true, score: 25 } }

  it('attributes reasons to "AbuseIPDB" when vendor is abuseipdb', () => {
    const r = run(abuseipdbLikeResult, 'abuseipdb')
    expect(r.reasons.some(s => s.includes('per AbuseIPDB'))).toBe(true)
    expect(r.reasons.every(s => !s.includes('per IPQualityScore'))).toBe(true)
  })

  it('attributes reasons to "IPQualityScore" when vendor is ipqs', () => {
    const r = run(ipqsLikeResult, 'ipqs')
    expect(r.reasons.some(s => s.includes('per IPQualityScore'))).toBe(true)
    expect(r.reasons.every(s => !s.includes('per AbuseIPDB'))).toBe(true)
  })

  it('defaults to IPQualityScore attribution when vendor is undefined', () => {
    const r = run(ipqsLikeResult, undefined)
    expect(r.reasons.some(s => s.includes('per IPQualityScore'))).toBe(true)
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

  it('is disabled by default', () => {
    const r = run({ ...ipqsLikeResult, isp: 'DigitalOcean, LLC' }, 'ipqs')
    expect(r.reasons.some(s => s.includes('known VPS/hosting provider'))).toBe(false)
  })

  it('flags a known VPS/hosting ISP when enabled', () => {
    const r = run({ ...ipqsLikeResult, isp: 'DigitalOcean, LLC' }, 'ipqs', VPS_ENABLED_CONFIG)
    expect(r.reasons.some(s => s.includes('known VPS/hosting provider') && s.includes('DigitalOcean, LLC'))).toBe(true)
  })

  it('flags a known VPS/hosting reverse-DNS domain when ISP is unset', () => {
    const r = run({ ...ipqsLikeResult, isp: null, domain: 'server.hetzner.cloud' }, 'ipqs', VPS_ENABLED_CONFIG)
    expect(r.reasons.some(s => s.includes('known VPS/hosting provider'))).toBe(true)
  })

  it('does not flag an ordinary residential ISP', () => {
    const r = run({ ...ipqsLikeResult, isp: 'Comcast Cable Communications' }, 'ipqs', VPS_ENABLED_CONFIG)
    expect(r.reasons.some(s => s.includes('known VPS/hosting provider'))).toBe(false)
  })

  it('does not flag a known VPS host when the signal is explicitly disabled', () => {
    const r = scoreIpSignals({
      ip: '1.2.3.4', uniqueIps: ['1.2.3.4'], isTorExit: false,
      ipqsIp: { ...ipqsLikeResult, isp: 'DigitalOcean, LLC' }, seenIps: new Map(), opts: {},
      ipSignalConfig: { ...DEFAULT_IP_SIGNALS, knownVpsHost: { enabled: false, score: 25 } },
      ipVendor: 'ipqs',
    })
    expect(r.reasons.some(s => s.includes('known VPS/hosting provider'))).toBe(false)
  })

  it('matches a custom keyword list (opts.knownVpsHostKeywords) instead of the built-in default', () => {
    const r = scoreIpSignals({
      ip: '1.2.3.4', uniqueIps: ['1.2.3.4'], isTorExit: false,
      ipqsIp: { ...ipqsLikeResult, isp: 'Acme Private Cloud Ltd' },
      seenIps: new Map(), opts: { knownVpsHostKeywords: ['acme private cloud'] },
      ipSignalConfig: VPS_ENABLED_CONFIG, ipVendor: 'ipqs',
    })
    expect(r.reasons.some(s => s.includes('known VPS/hosting provider') && s.includes('Acme Private Cloud Ltd'))).toBe(true)
  })

  it('does not fall back to the built-in default when a custom keyword list is configured', () => {
    const r = scoreIpSignals({
      ip: '1.2.3.4', uniqueIps: ['1.2.3.4'], isTorExit: false,
      ipqsIp: { ...ipqsLikeResult, isp: 'DigitalOcean, LLC' },
      seenIps: new Map(), opts: { knownVpsHostKeywords: ['acme private cloud'] },
      ipSignalConfig: VPS_ENABLED_CONFIG, ipVendor: 'ipqs',
    })
    expect(r.reasons.some(s => s.includes('known VPS/hosting provider'))).toBe(false)
  })

  it('flags an AbuseIPDB datacenter usageType even when ISP/domain miss', () => {
    const r = run({ ...abuseipdbLikeResult, isp: 'Unknown Networks', usage_type: 'Data Center/Web Hosting/Transit' }, 'abuseipdb', VPS_ENABLED_CONFIG)
    expect(r.reasons.some(s => s.includes('datacenter/hosting address') && s.includes('Data Center/Web Hosting/Transit'))).toBe(true)
    expect(r.signals.some(s => s.key === 'knownVpsHost')).toBe(true)
  })

  it('does not flag a residential AbuseIPDB usageType', () => {
    const r = run({ ...abuseipdbLikeResult, isp: 'Comcast Cable Communications', usage_type: 'Fixed Line ISP' }, 'abuseipdb', VPS_ENABLED_CONFIG)
    expect(r.reasons.some(s => s.includes('datacenter/hosting address'))).toBe(false)
    expect(r.reasons.some(s => s.includes('known VPS/hosting provider'))).toBe(false)
  })

  it('does not double-count when both ISP keyword and datacenter usageType match', () => {
    const r = run({ ...abuseipdbLikeResult, isp: 'DigitalOcean, LLC', usage_type: 'Data Center/Web Hosting/Transit' }, 'abuseipdb', VPS_ENABLED_CONFIG)
    expect(r.signals.filter(s => s.key === 'knownVpsHost')).toHaveLength(1)
  })

  // Default recentAbuse score in run() is 15 (opts.ipqsIp undefined → score ?? 15).
  const abuseSig = (r: ReturnType<typeof run>) => r.signals.find(s => s.key === 'ipqsIpRecentAbuse')

  it('scales recentAbuse by IPQS abuse_velocity (high = full score)', () => {
    const r = run({ ...ipqsLikeResult, abuse_velocity: 'high' }, 'ipqs')
    expect(abuseSig(r)?.score).toBe(15)
    expect(r.reasons.some(s => s.includes('recent abuse history') && s.includes('high velocity'))).toBe(true)
  })

  it('scales recentAbuse down for a low IPQS abuse_velocity', () => {
    const r = run({ ...ipqsLikeResult, abuse_velocity: 'low' }, 'ipqs')
    expect(abuseSig(r)?.score).toBe(Math.round(15 * 0.35))
    expect(r.reasons.some(s => s.includes('low velocity'))).toBe(true)
  })

  it('scales recentAbuse by AbuseIPDB report volume (high volume + reporters = full)', () => {
    const r = run({ ...abuseipdbLikeResult, total_reports: 20, distinct_reporters: 5 }, 'abuseipdb')
    expect(abuseSig(r)?.score).toBe(15)
    expect(r.reasons.some(s => s.includes('20 reports from 5 users'))).toBe(true)
  })

  it('discounts a single report from a single reporter', () => {
    const r = run({ ...abuseipdbLikeResult, total_reports: 1, distinct_reporters: 1 }, 'abuseipdb')
    expect(abuseSig(r)?.score).toBe(Math.round(15 * 0.3 * 0.7))
    expect(r.reasons.some(s => s.includes('1 reports from 1 users'))).toBe(true)
  })

  it('falls back to the full recentAbuse score when no severity data is cached', () => {
    const r = run({ ...abuseipdbLikeResult }, 'abuseipdb')
    expect(abuseSig(r)?.score).toBe(15)
  })
})

describe('recentAbuseWeight', () => {
  const base = { abuse_velocity: null, total_reports: null, distinct_reporters: null }

  it('returns 1 (binary fallback) when no severity data is present', () => {
    expect(recentAbuseWeight(base)).toBe(1)
  })

  it('maps IPQS velocity buckets', () => {
    expect(recentAbuseWeight({ ...base, abuse_velocity: 'high' })).toBe(1)
    expect(recentAbuseWeight({ ...base, abuse_velocity: 'medium' })).toBeCloseTo(0.6)
    expect(recentAbuseWeight({ ...base, abuse_velocity: 'low' })).toBeCloseTo(0.35)
    expect(recentAbuseWeight({ ...base, abuse_velocity: 'none' })).toBeCloseTo(0.2)
  })

  it('treats an unrecognized velocity bucket as full weight rather than dropping the signal', () => {
    expect(recentAbuseWeight({ ...base, abuse_velocity: 'catastrophic' })).toBe(1)
  })

  it('prefers velocity over report volume when both are somehow present', () => {
    expect(recentAbuseWeight({ abuse_velocity: 'low', total_reports: 99, distinct_reporters: 99 })).toBeCloseTo(0.35)
  })

  it('scales AbuseIPDB report volume and caps at high counts', () => {
    expect(recentAbuseWeight({ ...base, total_reports: 1, distinct_reporters: 5 })).toBeCloseTo(0.3)
    expect(recentAbuseWeight({ ...base, total_reports: 20, distinct_reporters: 5 })).toBe(1)
  })

  it('discounts reports from few distinct reporters', () => {
    expect(recentAbuseWeight({ ...base, total_reports: 5, distinct_reporters: 1 })).toBeCloseTo(0.8 * 0.7)
    expect(recentAbuseWeight({ ...base, total_reports: 5, distinct_reporters: 2 })).toBeCloseTo(0.8 * 0.85)
    expect(recentAbuseWeight({ ...base, total_reports: 5, distinct_reporters: 3 })).toBeCloseTo(0.8)
  })

  it('treats null distinct_reporters as full credibility', () => {
    expect(recentAbuseWeight({ ...base, total_reports: 5, distinct_reporters: null })).toBeCloseTo(0.8)
  })
})

describe('scoreIpSignals: Tier 2/3 signals', () => {
  const baseResult: IpqsIpResult = {
    fraud_score: 0, proxy: false, vpn: false, tor: false, bot_status: false,
    recent_abuse: false, country_code: null, isp: null, domain: null, usage_type: null,
    total_reports: null, distinct_reporters: null, abuse_velocity: null,
    active_vpn: null, active_tor: null, is_whitelisted: null, asn: null,
    mobile: null, hostnames: null, is_crawler: null, last_reported_at: null,
  }
  const VPS_CFG = { ...DEFAULT_IP_SIGNALS, knownVpsHost: { enabled: true, score: 25 } }
  const SHARED_CFG = { ...DEFAULT_IP_SIGNALS, sharedIp: { enabled: true, score: 30 } }

  function score(ipqsIp: IpqsIpResult, opts = {}, ipSignalConfig = DEFAULT_IP_SIGNALS, seenIps = new Map<string, number>()) {
    return scoreIpSignals({
      ip: '1.2.3.4', uniqueIps: ['1.2.3.4'], isTorExit: false,
      ipqsIp, seenIps, opts, ipSignalConfig, ipVendor: 'abuseipdb',
    })
  }

  it('suppresses reputation penalties (fraud/abuse) for an AbuseIPDB-whitelisted IP', () => {
    const r = score({ ...baseResult, is_whitelisted: true, fraud_score: 99, recent_abuse: true }, {}, VPS_CFG)
    expect(r.signals.some(s => s.key === 'ipqsIpFraudScore' || s.key === 'ipqsIpRecentAbuse')).toBe(false)
    expect(r.reasons.some(s => s.includes('whitelisted'))).toBe(true)
  })

  it('still classifies hosting (knownVpsHost) for a whitelisted IP: hosting is an objective fact, not a reputation verdict', () => {
    const r = score({ ...baseResult, is_whitelisted: true, usage_type: 'Data Center/Web Hosting/Transit' }, {}, VPS_CFG)
    expect(r.signals.some(s => s.key === 'knownVpsHost')).toBe(true)
  })

  it('still applies shared-IP scoring for a whitelisted IP (independent signal)', () => {
    const r = score({ ...baseResult, is_whitelisted: true }, {}, SHARED_CFG, new Map([['1.2.3.4', 3]]))
    expect(r.signals.some(s => s.key === 'sharedIp')).toBe(true)
  })

  it('still applies the country geo-signal for a whitelisted IP (geo is not a reputation verdict)', () => {
    const opts = { ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: true, entries: [{ code: 'RU', score: 30 }], defaultScore: null } } }
    const r = score({ ...baseResult, is_whitelisted: true, country_code: 'RU' }, opts)
    expect(r.signals.find(s => s.key === 'ipqsCountry')?.score).toBe(30)
  })

  it('falls back to the default score for a country with no specific entry', () => {
    const opts = { ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: true, entries: [{ code: 'RU', score: 30 }], defaultScore: 5 } } }
    const r = score({ ...baseResult, country_code: 'DE' }, opts)
    expect(r.signals.find(s => s.key === 'ipqsCountry')?.score).toBe(5)
  })

  it('does not score a country when disabled and no default score is set', () => {
    const opts = { ipqsIp: {
      bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 },
      vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 },
      country: { enabled: true, entries: [], defaultScore: null },
    } }
    const r = score({ ...baseResult, country_code: 'DE' }, opts)
    expect(r.signals.find(s => s.key === 'ipqsCountry')).toBeUndefined()
  })

  it('applies a negative country score as a real-person discount, formatted with a minus sign', () => {
    const opts = { ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: true, entries: [{ code: 'IS', score: -15 }], defaultScore: null } } }
    const r = score({ ...baseResult, country_code: 'IS' }, opts)
    expect(r.signals.find(s => s.key === 'ipqsCountry')?.score).toBe(-15)
    expect(r.score).toBe(-15)
    expect(r.reasons.some(s => s.includes('(-15)'))).toBe(true)
    expect(r.reasons.some(s => s.includes('(+-15)'))).toBe(false)
  })

  it('applies a negative default score to a country with no specific entry', () => {
    const opts = { ipqsIp: {
      bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 },
      vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 },
      country: { enabled: true, entries: [], defaultScore: -10 },
    } }
    const r = score({ ...baseResult, country_code: 'DE' }, opts)
    expect(r.signals.find(s => s.key === 'ipqsCountry')?.score).toBe(-10)
    expect(r.reasons.some(s => s.includes('(-10)'))).toBe(true)
  })

  it('still records a zero country score as a fired signal (not silently dropped)', () => {
    const opts = { ipqsIp: { bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 }, vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: true, entries: [{ code: 'FR', score: 0 }], defaultScore: null } } }
    const r = score({ ...baseResult, country_code: 'FR' }, opts)
    const sig = r.signals.find(s => s.key === 'ipqsCountry')
    expect(sig).toBeDefined()
    expect(sig?.score).toBe(0)
    expect(r.reasons.some(s => s.includes('(+0)'))).toBe(true)
  })

  it('discounts a VPN that IPQS reports as currently inactive', () => {
    const opts = {
      ipqsIp: {
        bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 },
        vpn: { enabled: true, score: 10 }, recentAbuse: { enabled: false, score: 0 }, country: { enabled: false, entries: [] },
      },
    }
    expect(score({ ...baseResult, vpn: true, active_vpn: true }, opts).signals.find(s => s.key === 'ipqsVpn')?.score).toBe(10)
    expect(score({ ...baseResult, vpn: true, active_vpn: false }, opts).signals.find(s => s.key === 'ipqsVpn')?.score).toBe(6)
    expect(score({ ...baseResult, vpn: true, active_vpn: null }, opts).signals.find(s => s.key === 'ipqsVpn')?.score).toBe(10)
  })

  it('still emits the recentAbuse chip and reason when a low score rounds to 0', () => {
    // score 1 x low-velocity weight 0.35 = Math.round(0.35) = 0, but the flag must not vanish.
    const opts = {
      ipqsIp: {
        bot: { enabled: false, score: 0 }, fraudScore: { enabled: false, bands: [] }, proxy: { enabled: false, score: 0 },
        vpn: { enabled: false, score: 0 }, recentAbuse: { enabled: true, score: 1 }, country: { enabled: false, entries: [] },
      },
    }
    const r = score({ ...baseResult, recent_abuse: true, abuse_velocity: 'low' }, opts)
    const sig = r.signals.find(s => s.key === 'ipqsIpRecentAbuse')
    expect(sig).toBeDefined()
    expect(sig?.score).toBe(0)
    expect(r.reasons.some(s => s.includes('recent abuse history'))).toBe(true)
  })

  it('does not discount a shared-IP hit on a mobile network: sharedIp is a pure reuse-count signal', () => {
    const seen = new Map([['1.2.3.4', 4]])
    const nonMobile = score({ ...baseResult }, {}, SHARED_CFG, seen).signals.find(s => s.key === 'sharedIp')!.score
    const mobile = score({ ...baseResult, mobile: true }, {}, SHARED_CFG, seen).signals.find(s => s.key === 'sharedIp')!.score
    expect(nonMobile).toBe(35)
    expect(mobile).toBe(35)
  })

  it('is disabled by default and does not fire even on a mobile IP', () => {
    const r = score({ ...baseResult, mobile: true })
    expect(r.signals.some(s => s.key === 'mobileNetwork')).toBe(false)
  })

  it('subtracts its configured score from the total when enabled and the IP is mobile', () => {
    const MOBILE_CFG = { ...DEFAULT_IP_SIGNALS, mobileNetwork: { enabled: true, score: 15 } }
    const r = score({ ...baseResult, mobile: true }, {}, MOBILE_CFG)
    const sig = r.signals.find(s => s.key === 'mobileNetwork')
    expect(sig?.score).toBe(-15)
    expect(r.score).toBe(-15)
    expect(r.reasons.some(s => s.includes('mobile network') && s.includes('(-15)'))).toBe(true)
  })

  it('does not fire when enabled but the IP is not flagged mobile', () => {
    const MOBILE_CFG = { ...DEFAULT_IP_SIGNALS, mobileNetwork: { enabled: true, score: 15 } }
    const r = score({ ...baseResult, mobile: false }, {}, MOBILE_CFG)
    expect(r.signals.some(s => s.key === 'mobileNetwork')).toBe(false)
  })

  it('is an independent adjustment alongside a shared-IP hit on the same mobile account, not a discount on it', () => {
    const COMBINED_CFG = { ...DEFAULT_IP_SIGNALS, sharedIp: { enabled: true, score: 30 }, mobileNetwork: { enabled: true, score: 15 } }
    const seen = new Map([['1.2.3.4', 4]])
    const r = score({ ...baseResult, mobile: true }, {}, COMBINED_CFG, seen)
    expect(r.signals.find(s => s.key === 'sharedIp')?.score).toBe(35)
    expect(r.signals.find(s => s.key === 'mobileNetwork')?.score).toBe(-15)
    expect(r.score).toBe(35 - 15)
  })

  it('fires knownVpsHost when the IP ASN is on the blocklist', () => {
    const r = score({ ...baseResult, asn: 14061 }, { asnBlocklist: [14061] }, VPS_CFG)
    expect(r.reasons.some(s => s.includes('blocklisted network') && s.includes('AS14061'))).toBe(true)
    expect(r.signals.some(s => s.key === 'knownVpsHost')).toBe(true)
  })

  it('does not fire knownVpsHost for an ASN not on the blocklist', () => {
    const r = score({ ...baseResult, asn: 99999 }, { asnBlocklist: [14061] }, VPS_CFG)
    expect(r.signals.some(s => s.key === 'knownVpsHost')).toBe(false)
  })

  it('matches a VPS host via AbuseIPDB hostnames when isp/domain miss', () => {
    const r = score({ ...baseResult, isp: 'Unknown Networks', domain: null, hostnames: ['box.hetzner.cloud'] }, {}, VPS_CFG)
    expect(r.signals.some(s => s.key === 'knownVpsHost')).toBe(true)
  })
})

describe('scoreIpSignals — multipleIps', () => {
  const BANDS = [{ count: 6, score: 20 }, { count: 3, score: 10 }]
  function score(uniqueIps: string[], opts: ScoringOptions = { multipleIps: { enabled: true, bands: BANDS } }) {
    return scoreIpSignals({
      ip: uniqueIps[0] ?? null, uniqueIps, isTorExit: false, ipqsIp: null,
      seenIps: new Map(), opts, ipSignalConfig: DEFAULT_IP_SIGNALS,
    })
  }
  const ips = (n: number) => Array.from({ length: n }, (_, i) => `10.0.0.${i + 1}`)

  it('does not fire below the lowest tier', () => {
    expect(score(ips(2)).signals.some(s => s.key === 'multipleIps')).toBe(false)
  })

  it('awards the highest tier reached as the IP count goes up, without stacking', () => {
    expect(score(ips(3)).signals.find(s => s.key === 'multipleIps')?.score).toBe(10)
    expect(score(ips(5)).score).toBe(10)
    const r = score(ips(7))
    expect(r.score).toBe(20)
    expect(r.signals.find(s => s.key === 'multipleIps')?.detail).toBe('7')
    expect(r.reasons.some(s => s.includes('7 different IPs') && s.includes('(+20)'))).toBe(true)
  })

  it('counts IPv6 addresses on the same /64 once', () => {
    const r = score(['2001:db8:1:1::1', '2001:db8:1:1::2', '2001:db8:1:1::3', '1.2.3.4'])
    expect(r.signals.some(s => s.key === 'multipleIps')).toBe(false)
  })

  it('does not fire when disabled or unconfigured', () => {
    expect(score(ips(9), { multipleIps: { enabled: false, bands: BANDS } }).score).toBe(0)
    expect(score(ips(9), {}).score).toBe(0)
  })
})

describe('scoreIpSignals — multipleIps time windows', () => {
  const NOW = Date.parse('2026-10-16T12:00:00Z')
  const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString()
  const BANDS = [
    { count: 4, withinHours: 1, score: 25 },
    { count: 6, withinHours: 24, score: 20 },
    { count: 10, score: 10 },
  ]
  function score(history: { ip: string; used_at: string }[]) {
    return scoreIpSignals({
      ip: history[0]?.ip ?? null, uniqueIps: history.map((h) => h.ip), ipHistory: history, isTorExit: false, ipqsIp: null,
      seenIps: new Map(), opts: { multipleIps: { enabled: true, bands: BANDS } }, ipSignalConfig: DEFAULT_IP_SIGNALS,
    })
  }
  const spread = (n: number, everyMins: number) =>
    Array.from({ length: n }, (_, i) => ({ ip: `10.0.0.${i + 1}`, used_at: minsAgo(i * everyMins) }))

  it('scores four IPs in 30 minutes but not four spread over a day', () => {
    const fast = score(spread(4, 10))
    expect(fast.score).toBe(25)
    expect(fast.signals.find(s => s.key === 'multipleIps')?.detail).toBe('4 within 1h')
    expect(fast.reasons.some(r => r.includes('4 different IPs within 1h'))).toBe(true)
    expect(score(spread(4, 6 * 60)).score).toBe(0)
  })

  it('scores a past burst, not just IPs used right before the scan', () => {
    const burst = Array.from({ length: 5 }, (_, i) => ({ ip: `10.1.0.${i + 1}`, used_at: minsAgo(3 * 24 * 60 + i * 10) }))
    expect(score([{ ip: '10.9.9.9', used_at: minsAgo(1) }, ...burst]).score).toBe(25)
  })

  it('awards the highest-scoring tier reached, not the highest count', () => {
    // 10 IPs, one every 15 minutes: the 1h tier (+25) beats any-time (+10)
    expect(score(spread(10, 15)).score).toBe(25)
    // 10 IPs over 10 days: only the any-time tier
    expect(score(spread(10, 24 * 60)).score).toBe(10)
  })

  it('uses the latest use of each /64 and ignores unparseable times for windows', () => {
    const history = [
      { ip: '2001:db8:1:1::1', used_at: minsAgo(3000) }, { ip: '2001:db8:1:1::2', used_at: minsAgo(5) },
      { ip: '1.1.1.1', used_at: minsAgo(10) }, { ip: '2.2.2.2', used_at: minsAgo(20) },
      { ip: '3.3.3.3', used_at: 'not a date' },
    ]
    expect(score(history).score).toBe(0)
    expect(score([...history, { ip: '4.4.4.4', used_at: minsAgo(1) }]).score).toBe(25)
  })
})

describe('countryLookupIps', () => {
  const at = (day: number) => `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`

  it('skips the primary IP and orders the rest most recently used first', () => {
    const ips = [{ ip: '1.1.1.1', used_at: at(1) }, { ip: '2.2.2.2', used_at: at(3) }, { ip: '3.3.3.3', used_at: at(2) }]
    expect(countryLookupIps('1.1.1.1', ips)).toEqual(['2.2.2.2', '3.3.3.3'])
  })

  it('looks up one IP per /64 and none sharing the primary bucket', () => {
    const ips = [
      { ip: '2001:db8:1:1::1', used_at: at(4) }, { ip: '2001:db8:1:1::2', used_at: at(3) },
      { ip: '2001:db8:2:2::1', used_at: at(2) }, { ip: '2001:db8:2:2::2', used_at: at(1) },
    ]
    expect(countryLookupIps('2001:db8:1:1::9', ips)).toEqual(['2001:db8:2:2::1'])
  })

  it('caps the number of lookups', () => {
    const ips = Array.from({ length: 20 }, (_, i) => ({ ip: `10.0.0.${i + 1}`, used_at: at(i + 1) }))
    expect(countryLookupIps(null, ips)).toHaveLength(MAX_COUNTRY_LOOKUP_IPS)
    expect(countryLookupIps(null, undefined)).toEqual([])
  })
})

describe('scoreIpSignals — multipleCountries', () => {
  const BANDS = [{ count: 3, score: 25 }, { count: 2, score: 10 }]
  function score(countries: string[] | undefined, opts: ScoringOptions = { multipleCountries: { enabled: true, bands: BANDS } }) {
    return scoreIpSignals({
      ip: '1.2.3.4', uniqueIps: ['1.2.3.4'], isTorExit: false, ipqsIp: null,
      seenIps: new Map(), opts, ipSignalConfig: DEFAULT_IP_SIGNALS,
      ipCountries: countries?.map((country) => ({ country, usedAt: null })),
    })
  }

  it('only counts countries of IPs used close together for a windowed tier', () => {
    const NOW = Date.parse('2026-10-16T12:00:00Z')
    const hoursAgo = (h: number) => NOW - h * 3_600_000
    const run = (ipCountries: { country: string; usedAt: number | null }[]) => scoreIpSignals({
      ip: '1.2.3.4', uniqueIps: ['1.2.3.4'], isTorExit: false, ipqsIp: null, seenIps: new Map(),
      opts: { multipleCountries: { enabled: true, bands: [{ count: 2, withinHours: 6, score: 20 }] } },
      ipSignalConfig: DEFAULT_IP_SIGNALS, ipCountries,
    })
    const hop = run([{ country: 'US', usedAt: hoursAgo(1) }, { country: 'NL', usedAt: hoursAgo(2) }])
    expect(hop.score).toBe(20)
    expect(hop.signals.find(s => s.key === 'multipleCountries')?.detail).toBe('US, NL within 6h')
    expect(run([{ country: 'US', usedAt: hoursAgo(1) }, { country: 'NL', usedAt: hoursAgo(200) }]).score).toBe(0)
    expect(run([{ country: 'US', usedAt: hoursAgo(1) }, { country: 'NL', usedAt: null }]).score).toBe(0)
    expect(run([{ country: 'US', usedAt: hoursAgo(1) }, { country: 'US', usedAt: hoursAgo(2) }]).score).toBe(0)
    // a hop days ago still counts
    expect(run([{ country: 'US', usedAt: hoursAgo(100) }, { country: 'NL', usedAt: hoursAgo(102) }]).score).toBe(20)
  })

  it('does not fire for a single or unknown country', () => {
    expect(score(['US']).score).toBe(0)
    expect(score([]).score).toBe(0)
    expect(score(undefined).score).toBe(0)
  })

  it('awards the highest tier reached as the country count goes up', () => {
    expect(score(['US', 'DE']).score).toBe(10)
    const r = score(['US', 'DE', 'RU', 'BR'])
    expect(r.score).toBe(25)
    expect(r.signals.find(s => s.key === 'multipleCountries')?.detail).toBe('US, DE, RU, BR')
    expect(r.reasons.some(s => s.includes('span 4 countries') && s.includes('🇩🇪 DE') && s.includes('(+25)'))).toBe(true)
  })

  it('does not fire when disabled or unconfigured', () => {
    expect(score(['US', 'DE', 'RU'], { multipleCountries: { enabled: false, bands: BANDS } }).score).toBe(0)
    expect(score(['US', 'DE', 'RU'], {}).score).toBe(0)
  })
})

describe('ipSubnet', () => {
  it('groups IPv4 by /24 and IPv6 by /48', () => {
    expect(ipSubnet('203.0.113.77')).toBe('203.0.113.0/24')
    expect(ipSubnet('2405:201:5c03:16e:31ab:c65f:ad25:e484')).toBe('2405:201:5c03::/48')
    expect(ipSubnet('2405:201:5c03::1')).toBe('2405:201:5c03::/48')
  })

  it('returns null for anything it cannot parse, including IPv4-mapped IPv6', () => {
    expect(ipSubnet('300.1.2.3')).toBeNull()
    expect(ipSubnet('1.2.3')).toBeNull()
    expect(ipSubnet('::ffff:1.2.3.4')).toBeNull()
    expect(ipSubnet('not-an-ip')).toBeNull()
  })
})

describe('scoreIpSignals — sharedSubnet', () => {
  const config = {
    ...Object.fromEntries(Object.entries(DEFAULT_IP_SIGNALS).map(([k, v]) => [k, { ...v, enabled: false }])),
    sharedSubnet: { enabled: true, score: 20 },
  } as typeof DEFAULT_IP_SIGNALS

  function batchOf(accounts: Record<string, string[]>): SubnetBatch {
    const batch: SubnetBatch = new Map()
    for (const [id, ips] of Object.entries(accounts)) addToSubnetBatch(batch, id, ips)
    return batch
  }
  function run(accountId: string, ips: string[], seenSubnets: SubnetBatch | undefined, ipSignalConfig = config) {
    return scoreIpSignals({
      ip: ips[0], uniqueIps: ips, isTorExit: false, ipqsIp: null, seenIps: new Map(), opts: {}, ipSignalConfig,
      seenSubnets, accountId,
    })
  }
  const pts = (r: ReturnType<typeof run>) => r.signals.find((s) => s.key === 'sharedSubnet')?.score ?? 0

  it('scores half from 3 other accounts on different IPs in the /24, full from 5', () => {
    const accounts = (n: number) => Object.fromEntries(Array.from({ length: n + 1 }, (_, i) => [`a${i}`, [`203.0.113.${i + 1}`]]))
    expect(pts(run('a0', ['203.0.113.1'], batchOf(accounts(2))))).toBe(0)
    const r = run('a0', ['203.0.113.1'], batchOf(accounts(3)))
    expect(pts(r)).toBe(10)
    expect(r.reasons).toEqual(['IP subnet 203.0.113.0/24 used by 3 other accounts on a different IP in this scan batch (+10)'])
    expect(pts(run('a0', ['203.0.113.1'], batchOf(accounts(5))))).toBe(20)
  })

  it('leaves accounts on the very same IP to sharedIp', () => {
    const batch = batchOf({ a0: ['203.0.113.1'], a1: ['203.0.113.1'], a2: ['203.0.113.1'], a3: ['203.0.113.1'] })
    expect(pts(run('a0', ['203.0.113.1'], batch))).toBe(0)
  })

  it('leaves an account that shares any exact IP to sharedIp, even if it also used other addresses here', () => {
    const batch = batchOf({
      a0: ['203.0.113.11'], b: ['203.0.113.11', '203.0.113.12'], c: ['203.0.113.13'], d: ['203.0.113.14'],
    })
    // b shares .11 with a0, so only c and d count: below the first tier.
    expect(pts(run('a0', ['203.0.113.11'], batch))).toBe(0)
    // The same IP shared in another subnet still keeps b out.
    const elsewhere = batchOf({
      a0: ['198.51.100.1', '203.0.113.11'], b: ['198.51.100.1', '203.0.113.12'], c: ['203.0.113.13'], d: ['203.0.113.14'],
    })
    expect(pts(run('a0', ['198.51.100.1', '203.0.113.11'], elsewhere))).toBe(0)
  })

  it('counts an account once however many addresses it used in the subnet', () => {
    const batch = batchOf({ a0: ['203.0.113.1'], a1: ['203.0.113.2', '203.0.113.3', '203.0.113.4', '203.0.113.5'] })
    expect(pts(run('a0', ['203.0.113.1'], batch))).toBe(0)
  })

  it('groups IPv6 by /48 across different /64s', () => {
    const batch = batchOf({
      a0: ['2001:db8:1:1::1'], a1: ['2001:db8:1:2::1'], a2: ['2001:db8:1:3::1'], a3: ['2001:db8:1:4::1'],
    })
    expect(pts(run('a0', ['2001:db8:1:1::1'], batch))).toBe(10)
  })

  it('does nothing when disabled or without a batch', () => {
    const batch = batchOf({ a0: ['203.0.113.1'], a1: ['203.0.113.2'], a2: ['203.0.113.3'], a3: ['203.0.113.4'] })
    expect(pts(run('a0', ['203.0.113.1'], batch, { ...config, sharedSubnet: { enabled: false, score: 20 } }))).toBe(0)
    expect(pts(run('a0', ['203.0.113.1'], undefined))).toBe(0)
  })
})
