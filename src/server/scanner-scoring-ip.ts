import { DEFAULT_IP_FRAUD_BANDS } from '../shared/scanner-defaults.js'
import { countryFlag } from '../shared/countryFlag.js'
import type { IpqsIpResult } from './scanner-dns.js'
import type { ScoringOptions } from './scanner-types.js'
import type { IpSignalsConfig } from '../shared/scanner-signal-configs.js'

// Group IPv6 addresses by /64 prefix (the first 4 hextets, which an ISP
// assigns to one customer/network — the lower 64 bits rotate per session).
// IPv4 falls through unchanged. Malformed input falls back to exact match.
export function ipBucket(ip: string): string {
  if (!ip.includes(':')) return ip
  if (ip.includes('.')) return ip // IPv4-mapped IPv6, leave exact

  const halves = ip.split('::')
  let groups: string[]
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(':') : []
    const right = halves[1] ? halves[1].split(':') : []
    const fill = Math.max(0, 8 - left.length - right.length)
    groups = [...left, ...Array(fill).fill('0'), ...right]
  } else if (halves.length === 1) {
    groups = ip.split(':')
  } else {
    return ip
  }

  if (groups.length < 4) return ip
  const prefix: string[] = []
  for (const g of groups.slice(0, 4)) {
    const n = parseInt(g, 16)
    if (Number.isNaN(n)) return ip
    prefix.push(n.toString(16))
  }
  return `${prefix.join(':')}::/64`
}

export function scoreIpSignals(params: {
  ip: string | null
  uniqueIps: string[]
  isTorExit: boolean
  ipqsIp: IpqsIpResult | null
  seenIps: Map<string, number>
  opts: ScoringOptions
  ipSignalConfig: IpSignalsConfig
  ipVendor?: 'ipqs' | 'abuseipdb'
}): { score: number; reasons: string[]; info: string[] } {
  const { ip, uniqueIps, isTorExit, ipqsIp, seenIps, opts, ipSignalConfig, ipVendor } = params
  const vendorName = ipVendor === 'abuseipdb' ? 'AbuseIPDB' : 'IPQualityScore'
  let score = 0
  const reasons: string[] = []
  const info: string[] = []

  if (isTorExit && ipSignalConfig.torExit.enabled) {
    const pts = ipSignalConfig.torExit.score; score += pts
    reasons.push(`Signup IP is a known Tor exit node (+${pts})`)
  }

  if (ip && ipqsIp) {
    const country = ipqsIp.country_code
      ? `${countryFlag(ipqsIp.country_code)} ${ipqsIp.country_code}`
      : 'unknown'
    info.push(
      `${vendorName} IP: fraud=${ipqsIp.fraud_score}, ` +
      `bot=${ipqsIp.bot_status}, proxy=${ipqsIp.proxy}, vpn=${ipqsIp.vpn}, ` +
      `tor=${ipqsIp.tor}, recent_abuse=${ipqsIp.recent_abuse}, ` +
      `country=${country}`
    )
    const iOpts = opts.ipqsIp
    if (iOpts?.bot.enabled !== false && ipqsIp.bot_status) {
      const pts = iOpts?.bot.score ?? 35; score += pts
      reasons.push(`IP is associated with bot activity per ${vendorName} (+${pts})`)
    }
    if (iOpts?.fraudScore.enabled !== false) {
      const hit = (iOpts?.fraudScore.bands ?? DEFAULT_IP_FRAUD_BANDS).find((b) => ipqsIp.fraud_score >= b.threshold)
      if (hit) {
        score += hit.score
        reasons.push(`IP fraud score ≥${hit.threshold} per ${vendorName} (${ipqsIp.fraud_score}/100) (+${hit.score})`)
      }
    }
    if (iOpts?.proxy.enabled !== false && ipqsIp.proxy && !isTorExit) {
      const pts = iOpts?.proxy.score ?? 15; score += pts
      reasons.push(`IP is a known proxy per ${vendorName} (+${pts})`)
    }
    if (iOpts?.vpn.enabled !== false && ipqsIp.vpn && !isTorExit) {
      const pts = iOpts?.vpn.score ?? 10; score += pts
      reasons.push(`IP is a known VPN per ${vendorName} (+${pts})`)
    }
    if (iOpts?.recentAbuse.enabled !== false && ipqsIp.recent_abuse) {
      const pts = iOpts?.recentAbuse.score ?? 15; score += pts
      reasons.push(`IP has recent abuse history per ${vendorName} (+${pts})`)
    }
    if (iOpts?.country.enabled && ipqsIp.country_code) {
      const entry = iOpts.country.entries.find((e) => e.code === ipqsIp.country_code)
      if (entry) {
        score += entry.score
        reasons.push(`Signup IP country ${countryFlag(ipqsIp.country_code)} ${ipqsIp.country_code} per ${vendorName} (+${entry.score})`)
      }
    }
  }

  // Look across the account's full IP history, not just the most recent IP — bots often
  // rotate IPs but reuse the same pool, so the worst-shared bucket is the strongest signal.
  // IPv6 buckets group by /64 prefix so two accounts on the same ISP allocation match
  // even when their lower 64 bits differ.
  const candidateBuckets = Array.from(new Set(
    (uniqueIps.length > 0 ? uniqueIps : (ip ? [ip] : [])).map(ipBucket)
  ))
  if (ipSignalConfig.sharedIp.enabled && candidateBuckets.length > 0) {
    let maxCount = 0
    let maxBucket: string | null = null
    for (const bucket of candidateBuckets) {
      const c = seenIps.get(bucket) ?? 0
      if (c > maxCount) { maxCount = c; maxBucket = bucket }
    }
    const pts = sharedIpScore(maxCount, ipSignalConfig.sharedIp.score)
    if (pts > 0) {
      score += pts
      if (maxCount === 2) {
        reasons.push(`IP shared with another account in this scan batch (${maxBucket}) (+${pts})`)
      } else {
        reasons.push(`IP shared with ${maxCount - 1} other accounts in this scan batch (${maxBucket}) (+${pts})`)
      }
    }
  }

  return { score, reasons, info }
}

// Score lookup by account count sharing a single IP bucket. Tuned so a
// household pair barely registers but a pool of 7+ saturates near a hard
// "this is a botnet" level — outweighing any single per-account signal.
// Calibrated against sharedIp.score=30 (the default); the configured score
// scales the whole curve proportionally.
const SHARED_IP_TABLE = [0, 0, 5, 15, 30, 50, 70]
const SHARED_IP_CAP = 80
const SHARED_IP_REFERENCE = 30

export function sharedIpScore(count: number, configuredScore: number): number {
  if (count < 2) return 0
  const base = count < SHARED_IP_TABLE.length ? SHARED_IP_TABLE[count] : SHARED_IP_CAP
  return Math.round(base * configuredScore / SHARED_IP_REFERENCE)
}
