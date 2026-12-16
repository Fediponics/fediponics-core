import { DEFAULT_IP_FRAUD_BANDS, MAX_COUNTRY_LOOKUP_IPS, formatSignedScore, formatWindowHours, type IpCountBand } from '../shared/scanner-defaults.js'
import { countryFlag } from '../shared/countryFlag.js'
import { matchKnownVpsHost, isHostingUsageType } from './scanner-constants.js'
import type { IpqsIpResult } from './scanner-dns.js'
import type { ScoringOptions } from './scanner-types.js'
import { effectiveMatchTiers, matchTierScore, type IpSignalsConfig } from '../shared/scanner-signal-configs.js'
import { createSignalTally, type SignalScore, type SignalTally } from './scanner-signal-tally.js'

// Group IPv6 addresses by /64 prefix (an ISP's per-customer allocation;
// the lower 64 bits rotate per session). IPv4 and malformed input fall
// back to exact match.
export function ipBucket(ip: string): string {
  const prefix = ipv6Prefix(ip, 4)
  return prefix ? `${prefix}::/64` : ip
}

// The first `count` groups of an IPv6 address in short hex, or null for IPv4,
// IPv4-mapped IPv6 and anything malformed.
function ipv6Prefix(ip: string, count: number): string | null {
  if (!ip.includes(':') || ip.includes('.')) return null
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
    return null
  }
  if (groups.length < count) return null
  const prefix: string[] = []
  for (const g of groups.slice(0, count)) {
    const n = parseInt(g, 16)
    if (Number.isNaN(n)) return null
    prefix.push(n.toString(16))
  }
  return prefix.join(':')
}

// The network around an address: IPv4 /24 or IPv6 /48. Null when it can't be parsed.
export function ipSubnet(ip: string): string | null {
  if (!ip.includes(':')) {
    const octets = ip.split('.')
    const valid = octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255)
    return valid ? `${octets.slice(0, 3).map(Number).join('.')}.0/24` : null
  }
  const prefix = ipv6Prefix(ip, 3)
  return prefix ? `${prefix}::/48` : null
}

// Per subnet: each account in the scan batch that used it, with the IP buckets it used there.
export type SubnetBatch = Map<string, Map<string, Set<string>>>

export function addToSubnetBatch(batch: SubnetBatch, accountId: string, ips: string[]): void {
  for (const ip of ips) {
    const subnet = ipSubnet(ip)
    if (!subnet) continue
    const accounts = batch.get(subnet) ?? new Map<string, Set<string>>()
    const buckets = accounts.get(accountId) ?? new Set<string>()
    accounts.set(accountId, buckets.add(ipBucket(ip)))
    batch.set(subnet, accounts)
  }
}

export function copySubnetBatch(batch: SubnetBatch): SubnetBatch {
  return new Map([...batch].map(([subnet, accounts]) => [subnet, new Map([...accounts].map(([id, b]) => [id, new Set(b)]))]))
}

// The subnet with the most other accounts on different IPs from this one's. An account
// that shares any exact IP with it is sharedIp's, so it isn't counted here at all.
function busiestSharedSubnet(batch: SubnetBatch, accountId: string, ips: string[]): { subnet: string; others: number } | null {
  const ownBuckets = new Set(ips.map(ipBucket))
  const subnets = new Set(ips.map(ipSubnet).filter((s): s is string => s !== null))
  // A shared IP lies in one of this account's own subnets, so these cover every account sharing one.
  const sameIp = new Set<string>()
  for (const subnet of subnets) {
    for (const [id, buckets] of batch.get(subnet) ?? []) {
      if ([...buckets].some((b) => ownBuckets.has(b))) sameIp.add(id)
    }
  }
  let best: { subnet: string; others: number } | null = null
  for (const subnet of subnets) {
    let others = 0
    for (const id of (batch.get(subnet) ?? new Map()).keys()) {
      if (id !== accountId && !sameIp.has(id)) others++
    }
    if (others > 0 && (!best || others > best.others)) best = { subnet, others }
  }
  return best
}

// IPs besides the primary to geolocate: most recently used first, one per
// bucket, capped to bound vendor API calls.
export function countryLookupIps(primaryIp: string | null, ips: { ip: string; used_at: string }[] | undefined): string[] {
  const seen = new Set(primaryIp ? [ipBucket(primaryIp)] : [])
  const out: string[] = []
  const byRecency = [...(ips ?? [])].sort((a, b) => (Date.parse(b.used_at) || 0) - (Date.parse(a.used_at) || 0))
  for (const { ip } of byRecency) {
    const bucket = ipBucket(ip)
    if (seen.has(bucket)) continue
    seen.add(bucket)
    out.push(ip)
    if (out.length >= MAX_COUNTRY_LOOKUP_IPS) break
  }
  return out
}

// usedAt is the IP's last-used time in ms; null when unknown.
export interface IpCountry { country: string; usedAt: number | null }

// The highest-scoring tier reached (bands arrive sorted by score, see
// buildScoringOptions). A windowed tier counts the most keys used within any
// withinHours span, so a past burst still scores; unknown times never count.
function matchCountBand(
  bands: IpCountBand[],
  entries: { key: string; usedAt: number | null }[],
): { band: IpCountBand; keys: string[] } | null {
  const timed = entries.filter((e): e is { key: string; usedAt: number } => e.usedAt !== null)
  for (const band of bands) {
    const keys = band.withinHours ? densestWindowKeys(timed, band.withinHours * 3_600_000) : [...new Set(entries.map((e) => e.key))]
    if (keys.length >= band.count) return { band, keys }
  }
  return null
}

function densestWindowKeys(entries: { key: string; usedAt: number }[], spanMs: number): string[] {
  let best: string[] = []
  for (const end of entries) {
    const keys = [...new Set(entries.filter((e) => e.usedAt <= end.usedAt && e.usedAt >= end.usedAt - spanMs).map((e) => e.key))]
    if (keys.length > best.length) best = keys
  }
  return best
}

function windowSuffix(band: IpCountBand): string {
  return band.withinHours ? ` within ${formatWindowHours(band.withinHours)}` : ''
}

// What each group of IP checks reads, and the tally they score into.
interface IpCheckContext {
  opts: ScoringOptions
  ipSignalConfig: IpSignalsConfig
  vendorName: string
  add: SignalTally['add']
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
  // the account's IPs with last-used times, for windowed multipleIps tiers
  ipHistory?: { ip: string; used_at: string }[]
  // country of each of the account's geolocated IPs
  ipCountries?: IpCountry[]
  // the scan batch's subnets and this account's id in it; absent for a single-account check
  seenSubnets?: SubnetBatch
  accountId?: string
}): SignalScore {
  const {
    ip, uniqueIps, isTorExit, ipqsIp, seenIps, opts, ipSignalConfig, ipVendor, ipHistory = [], ipCountries = [], seenSubnets, accountId,
  } = params
  const vendorName = ipVendor === 'abuseipdb' ? 'AbuseIPDB' : 'IPQualityScore'
  const { result, add, note } = createSignalTally()
  const ctx: IpCheckContext = { opts, ipSignalConfig, vendorName, add }

  if (isTorExit && ipSignalConfig.torExit.enabled) {
    const pts = ipSignalConfig.torExit.score
    add('torExit', pts, `Signup IP is a known Tor exit node (+${pts})`)
  }

  // AbuseIPDB whitelists major vetted providers. Suppress the
  // reputation-derived sub-signals below for a whitelisted IP; objective
  // facts (hosting, geo, Tor-exit, shared-IP) still score.
  const whitelisted = ipqsIp?.is_whitelisted === true
  if (whitelisted) {
    note(`Signup IP is ${vendorName}-whitelisted; reputation penalties suppressed`)
  }

  // Reasons list in the order these run.
  if (ip && ipqsIp && !whitelisted) scoreIpReputationSignals(ctx, ipqsIp, isTorExit)
  if (ip && ipqsIp) scoreIpNetworkSignals(ctx, ipqsIp)

  // Look across the account's full IP history, not just the latest — bots
  // rotate IPs but reuse the same pool, so the worst-shared bucket is the
  // strongest signal.
  const accountIps = uniqueIps.length > 0 ? uniqueIps : (ip ? [ip] : [])
  const candidateBuckets = Array.from(new Set(accountIps.map(ipBucket)))
  scoreSharedIpSignals(ctx, { candidateBuckets, accountIps, seenIps, seenSubnets, accountId })
  scoreIpSpreadSignals(ctx, { candidateBuckets, ipHistory, ipCountries })

  return result
}

// The vendor's reputation verdicts; skipped for an IP the vendor whitelists.
function scoreIpReputationSignals({ opts, vendorName, add }: IpCheckContext, ipqsIp: IpqsIpResult, isTorExit: boolean): void {
  const iOpts = opts.ipqsIp
  if (iOpts?.bot.enabled !== false && ipqsIp.bot_status) {
    const pts = iOpts?.bot.score ?? 35
    add('ipqsBot', pts, `IP is associated with bot activity per ${vendorName} (+${pts})`)
  }
  if (iOpts?.fraudScore.enabled !== false) {
    const hit = (iOpts?.fraudScore.bands ?? DEFAULT_IP_FRAUD_BANDS).find((b) => ipqsIp.fraud_score >= b.threshold)
    if (hit) {
      add('ipqsIpFraudScore', hit.score, `IP fraud score ≥${hit.threshold} per ${vendorName} (${ipqsIp.fraud_score}/100) (+${hit.score})`, String(ipqsIp.fraud_score))
    }
  }
  if (iOpts?.proxy.enabled !== false && ipqsIp.proxy && !isTorExit) {
    const pts = iOpts?.proxy.score ?? 15
    add('ipqsProxy', pts, `IP is a known proxy per ${vendorName} (+${pts})`)
  }
  if (iOpts?.vpn.enabled !== false && ipqsIp.vpn && !isTorExit) {
    // A known-passive VPN is weaker evidence than an active one, so
    // discount it; active_vpn null (AbuseIPDB/old cache) keeps full score.
    const full = iOpts?.vpn.score ?? 10
    // Emit even at 0 pts, so an enabled "show but don't count" signal
    // still records its chip and reason.
    const pts = Math.round(full * (ipqsIp.active_vpn === false ? PASSIVE_ANON_DISCOUNT : 1))
    add('ipqsVpn', pts,
      `IP is a known VPN per ${vendorName}${ipqsIp.active_vpn === true ? ' (active)' : ipqsIp.active_vpn === false ? ' (inactive)' : ''} (+${pts})`,
      ipqsIp.active_vpn === true ? 'active' : ipqsIp.active_vpn === false ? 'passive' : undefined)
  }
  if (iOpts?.recentAbuse.enabled !== false && ipqsIp.recent_abuse) {
    // Scale by severity: IPQS reports an abuse_velocity bucket,
    // AbuseIPDB a report volume. Rows cached before these fields
    // existed fall back to full score (weight 1).
    const full = iOpts?.recentAbuse.score ?? 15
    const weight = recentAbuseWeight(ipqsIp)
    // Emit even at 0 pts, so the abuse flag is never silently dropped.
    const pts = Math.round(full * weight)
    const detail = ipqsIp.abuse_velocity
      ?? (ipqsIp.total_reports != null ? `${ipqsIp.total_reports} reports` : undefined)
    const qualifier = ipqsIp.abuse_velocity
      ? ` (${ipqsIp.abuse_velocity} velocity)`
      : (ipqsIp.total_reports != null ? ` (${ipqsIp.total_reports} reports from ${ipqsIp.distinct_reporters ?? '?'} users)` : '')
    add('ipqsIpRecentAbuse', pts, `IP has recent abuse history per ${vendorName}${qualifier} (+${pts})`, detail)
  }
}

// Hosting classification and geo are objective facts, not reputation
// verdicts, so they run even for whitelisted IPs — only the
// reputation-derived sub-signals are suppressed.
function scoreIpNetworkSignals({ opts, ipSignalConfig, vendorName, add }: IpCheckContext, ipqsIp: IpqsIpResult): void {
  const iOpts = opts.ipqsIp
  if (ipSignalConfig.knownVpsHost.enabled) {
    const pts = ipSignalConfig.knownVpsHost.score
    // Fires on the first of three hosting tells: keyword match,
    // usageType/connection_type, or ASN blocklist. Scored once.
    const kwMatch = matchKnownVpsHost(ipqsIp.isp, ipqsIp.domain, ipqsIp.hostnames, opts.knownVpsHostKeywords)
    const asnBlocked = ipqsIp.asn != null && (opts.asnBlocklist?.includes(ipqsIp.asn) ?? false)
    if (kwMatch) {
      const host = ipqsIp.isp ?? ipqsIp.domain ?? kwMatch
      add('knownVpsHost', pts, `Signup IP belongs to a known VPS/hosting provider (${host}) per ${vendorName} (+${pts})`, host)
    } else if (isHostingUsageType(ipqsIp.usage_type)) {
      add('knownVpsHost', pts, `Signup IP is a datacenter/hosting address (${ipqsIp.usage_type}) per ${vendorName} (+${pts})`, ipqsIp.usage_type ?? undefined)
    } else if (asnBlocked) {
      add('knownVpsHost', pts, `Signup IP is on a blocklisted network (AS${ipqsIp.asn}) per ${vendorName} (+${pts})`, `AS${ipqsIp.asn}`)
    }
  }
  if (iOpts?.country.enabled && ipqsIp.country_code) {
    const entry = iOpts.country.entries.find((e) => e.code === ipqsIp.country_code)
    const countryScore = entry ? entry.score : iOpts.country.defaultScore
    if (countryScore != null) {
      add('ipqsCountry', countryScore,
        `Signup IP country ${countryFlag(ipqsIp.country_code)} ${ipqsIp.country_code} per ${vendorName} (${formatSignedScore(countryScore)})`,
        ipqsIp.country_code)
    }
  }
  // Mobile carrier connections are expensive to automate, so they're
  // weak evidence of a real person — a separate subtractive signal
  // rather than folding into sharedIp, which would dilute that
  // unrelated reuse-count signal.
  if (ipSignalConfig.mobileNetwork.enabled && ipqsIp.mobile === true) {
    const pts = ipSignalConfig.mobileNetwork.score
    add('mobileNetwork', -pts, `Signup IP is on a mobile network (real-person signal) (-${pts})`)
  }
}

// Other accounts in the scan batch on the same IP, or elsewhere in the same subnet.
function scoreSharedIpSignals({ ipSignalConfig, add }: IpCheckContext, { candidateBuckets, accountIps, seenIps, seenSubnets, accountId }: {
  candidateBuckets: string[]
  accountIps: string[]
  seenIps: Map<string, number>
  seenSubnets: SubnetBatch | undefined
  accountId: string | undefined
}): void {
  if (ipSignalConfig.sharedIp.enabled && candidateBuckets.length > 0) {
    let maxCount = 0
    let maxBucket: string | null = null
    for (const bucket of candidateBuckets) {
      const c = seenIps.get(bucket) ?? 0
      if (c > maxCount) { maxCount = c; maxBucket = bucket }
    }
    const pts = sharedIpScore(maxCount, ipSignalConfig.sharedIp.score)
    if (pts > 0) {
      const who = maxCount === 2 ? 'another account' : `${maxCount - 1} other accounts`
      add('sharedIp', pts, `IP shared with ${who} in this scan batch (${maxBucket}) (+${pts})`, maxBucket ?? undefined)
    }
  }

  const subnetHit = seenSubnets && accountId && ipSignalConfig.sharedSubnet?.enabled
    ? busiestSharedSubnet(seenSubnets, accountId, accountIps) : null
  if (subnetHit) {
    const pts = matchTierScore(effectiveMatchTiers(ipSignalConfig.sharedSubnet, 'sharedSubnet'), subnetHit.others)
    if (pts > 0) {
      const who = subnetHit.others === 1 ? 'another account' : `${subnetHit.others} other accounts`
      add('sharedSubnet', pts, `IP subnet ${subnetHit.subnet} used by ${who} on a different IP in this scan batch (+${pts})`, subnetHit.subnet)
    }
  }
}

// How many IPs, and how many countries, the account has signed in from.
function scoreIpSpreadSignals({ opts, vendorName, add }: IpCheckContext, { candidateBuckets, ipHistory, ipCountries }: {
  candidateBuckets: string[]
  ipHistory: { ip: string; used_at: string }[]
  ipCountries: IpCountry[]
}): void {
  // Counted per bucket, so IPv6 privacy addresses rotating within one /64
  // don't read as many IPs.
  const multipleIps = opts.multipleIps
  if (multipleIps?.enabled) {
    const lastUsed = new Map<string, number>()
    for (const { ip: histIp, used_at } of ipHistory) {
      const t = Date.parse(used_at)
      const bucket = ipBucket(histIp)
      if (!Number.isNaN(t) && t > (lastUsed.get(bucket) ?? -Infinity)) lastUsed.set(bucket, t)
    }
    const hit = matchCountBand(multipleIps.bands, candidateBuckets.map((b) => ({ key: b, usedAt: lastUsed.get(b) ?? null })))
    if (hit) {
      add('multipleIps', hit.band.score,
        `Account has used ${hit.keys.length} different IPs${windowSuffix(hit.band)} (≥${hit.band.count}) (+${hit.band.score})`,
        `${hit.keys.length}${windowSuffix(hit.band)}`)
    }
  }

  const multipleCountries = opts.multipleCountries
  if (multipleCountries?.enabled) {
    const hit = matchCountBand(multipleCountries.bands, ipCountries.map((c) => ({ key: c.country, usedAt: c.usedAt })))
    if (hit) {
      const list = hit.keys.map((c) => `${countryFlag(c)} ${c}`).join(', ')
      add('multipleCountries', hit.band.score,
        `Account IPs span ${hit.keys.length} countries${windowSuffix(hit.band)} (${list}) per ${vendorName} (+${hit.band.score})`,
        hit.keys.join(', ') + windowSuffix(hit.band))
    }
  }
}

// Continuous power law over accounts sharing an IP bucket: a household
// pair barely registers, climbing steadily instead of jumping between
// hand-tuned tiers. Calibrated at sharedIp.score=30: +12 at 2 accounts,
// +35 at 4, +80 at 7, capping at 9+.
const SHARED_IP_BASE_A = 4.32
const SHARED_IP_EXPONENT = 1.5
const SHARED_IP_BASE_CAP = 100
const SHARED_IP_REFERENCE = 30

// Multiplier for a VPN hit IPQS reports as not currently active —
// weaker evidence than a live tunnel.
const PASSIVE_ANON_DISCOUNT = 0.6

// A negative configuredScore (reachable via a raw edit past the UI's
// min={1}) must not flip the cap into a floor: clamp scale to 0 so it
// disables the signal instead of subtracting unboundedly.
export function sharedIpScore(count: number, configuredScore: number): number {
  if (count < 2) return 0
  const scale = Math.max(0, configuredScore) / SHARED_IP_REFERENCE
  const raw = SHARED_IP_BASE_A * scale * count ** SHARED_IP_EXPONENT
  return Math.round(Math.min(SHARED_IP_BASE_CAP * scale, raw))
}

// Multiplier applied to the configured recentAbuse score, based on the richer
// severity data now cached. Returns 1 (full score) when neither vendor's severity
// field is present, so pre-upgrade cache rows and any future vendor keep the old
// binary behaviour.
export function recentAbuseWeight(ipqsIp: Pick<IpqsIpResult, 'abuse_velocity' | 'total_reports' | 'distinct_reporters'>): number {
  if (ipqsIp.abuse_velocity != null) return abuseVelocityWeight(ipqsIp.abuse_velocity)
  if (ipqsIp.total_reports != null) return abuseReportWeight(ipqsIp.total_reports, ipqsIp.distinct_reporters)
  return 1
}

// IPQS abuse_velocity bucket → weight. A "none" bucket alongside recent_abuse=true
// is contradictory but possible, so it still registers a small amount rather than 0.
function abuseVelocityWeight(velocity: string): number {
  switch (velocity.toLowerCase()) {
    case 'high': return 1
    case 'medium': return 0.6
    case 'low': return 0.35
    case 'none': return 0.2
    default: return 1 // unrecognized bucket: don't silently drop the signal
  }
}

// AbuseIPDB report volume → weight, gated by reporter credibility. A pile of
// reports from a single user is weaker evidence than the same count spread across
// many distinct reporters, so a low distinct count caps the multiplier.
const ABUSE_REPORT_TABLE = [0, 0.3, 0.45, 0.6, 0.6, 0.8, 0.8, 0.8, 0.8, 0.8]
function abuseReportWeight(totalReports: number, distinctReporters: number | null): number {
  if (totalReports < 1) return 0
  const base = totalReports < ABUSE_REPORT_TABLE.length ? ABUSE_REPORT_TABLE[totalReports] : 1
  const credibility = distinctReporters == null ? 1 : distinctReporters >= 3 ? 1 : distinctReporters === 2 ? 0.85 : 0.7
  return base * credibility
}
