import { promises as dns } from 'dns'
import { createHash } from 'crypto'
import { isDisposableDomain, COMMON_TLDS } from './scanner-constants.js'
import { fetchPublicResource } from './ssrf.js'
import { getDomainRdapCacheEntry, setDomainRdapCacheEntry } from './db/domain-rdap-cache.js'
import type { DomainDnsResult, DomainRdapData } from './scanner-types.js'

// RDAP only has records for the registered domain, not subdomains. We
// approximate the public suffix using COMMON_TLDS (multi-label suffixes
// like co.uk). Not perfect — full PSL would be — but covers common cases.
export function registeredDomain(domain: string): string {
  const labels = domain.toLowerCase().replace(/^\.+|\.+$/g, '').split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const tld = labels[labels.length - 1] ?? ''
  const tld2 = `${labels[labels.length - 2]}.${tld}`
  const keep = COMMON_TLDS.has(tld2) ? 3 : 2
  return labels.slice(-keep).join('.')
}

export async function checkDomainMx(domain: string): Promise<DomainDnsResult> {
  const [mxResult, spfResult, dmarcResult, rdap] = await Promise.allSettled([
    dns.resolveMx(domain),
    dns.resolveTxt(domain),
    dns.resolveTxt(`_dmarc.${domain}`),
    checkDomainRdap(domain),
  ])

  const mxRecords = mxResult.status === 'fulfilled' ? mxResult.value : []
  const hasMx = mxRecords.length > 0
  const records = mxRecords
    .map((r) => ({ exchange: r.exchange, priority: r.priority, isDisposable: isDisposableDomain(r.exchange) }))
    .sort((a, b) => a.priority - b.priority)
  const delegatesToDisposable = records.some((r) => r.isDisposable)

  let spf: DomainDnsResult['spf'] = 'missing'
  if (spfResult.status === 'fulfilled') {
    const txtRecords = spfResult.value.map((r) => r.join('').toLowerCase())
    const spfRecord = txtRecords.find((r) => r.startsWith('v=spf1'))
    if (spfRecord) {
      spf = /[+?]all/.test(spfRecord) ? 'permissive' : 'strict'
    }
  }

  let dmarc: DomainDnsResult['dmarc'] = 'missing'
  if (dmarcResult.status === 'fulfilled') {
    const dmarcTxt = dmarcResult.value.map((r) => r.join('').toLowerCase()).find((r) => r.startsWith('v=dmarc1'))
    if (dmarcTxt) {
      const policyMatch = dmarcTxt.match(/p=(none|quarantine|reject)/)
      const policy = policyMatch?.[1]
      dmarc = policy === 'reject' || policy === 'quarantine' ? 'strict' : policy === 'none' ? 'none' : 'weak'
    }
  }
  return {
    domain: domain.toLowerCase(),
    hasMx, delegatesToDisposable, records, spf, dmarc,
    rdap: rdap.status === 'fulfilled' ? rdap.value : null,
  }
}

// RDAP (RFC 7483). rdap.org redirects to the authoritative registry, so
// we don't maintain the IANA bootstrap registry ourselves. Cached in
// domain_rdap_cache (30d hit / 1d miss); top email domains are skipped by
// the caller. In-flight requests are deduped and bounded so a scan of
// ~80 mixed domains can't fan out 80 simultaneous requests and trigger
// rate-limiting.
const RDAP_MAX_RESPONSE_BYTES = 1_000_000  // RDAP records max out at ~10 KB in practice
const RDAP_MAX_CONCURRENT = 5
const rdapInflight = new Map<string, Promise<DomainRdapData | null>>()
let rdapActive = 0
const rdapWaiters: Array<() => void> = []

async function acquireRdapSlot(): Promise<void> {
  if (rdapActive < RDAP_MAX_CONCURRENT) { rdapActive++; return }
  await new Promise<void>((resolve) => rdapWaiters.push(resolve))
  rdapActive++
}
function releaseRdapSlot(): void {
  rdapActive--
  const next = rdapWaiters.shift()
  if (next) next()
}

export async function checkDomainRdap(domain: string): Promise<DomainRdapData | null> {
  const queryDomain = registeredDomain(domain)
  if (!queryDomain) return null
  const cached = await getDomainRdapCacheEntry(queryDomain)
  if (cached) return cached.data

  const inflight = rdapInflight.get(queryDomain)
  if (inflight) return inflight

  const p = (async () => {
    await acquireRdapSlot()
    try {
      return await fetchAndParseRdap(queryDomain)
    } finally {
      releaseRdapSlot()
    }
  })()
  rdapInflight.set(queryDomain, p)
  try {
    return await p
  } finally {
    rdapInflight.delete(queryDomain)
  }
}

async function fetchAndParseRdap(queryDomain: string): Promise<DomainRdapData | null> {
  try {
    // fetchPublicResource so a malicious RDAP server can't redirect us into RFC1918.
    const res = await fetchPublicResource(`https://rdap.org/domain/${encodeURIComponent(queryDomain)}`, {
      headers: { Accept: 'application/rdap+json', 'User-Agent': 'fediponics/1.0 (RDAP lookup)' },
      redirect: 'follow',
      signal: AbortSignal.timeout(8_000),
    })
    if (res.status === 404) {
      await setDomainRdapCacheEntry(queryDomain, null)
      return null
    }
    if (!res.ok) {
      // Transient (5xx, 429, etc.) — don't cache so we retry on next scan.
      console.warn(`[scanner-dns] RDAP ${res.status} for ${queryDomain}`)
      return null
    }
    // Hard cap on response size — a compromised registry could stream
    // unbounded bytes; 1 MB is ~100x any real RDAP record.
    const contentLength = Number(res.headers.get('content-length') ?? 0)
    if (contentLength > RDAP_MAX_RESPONSE_BYTES) {
      console.warn(`[scanner-dns] RDAP response too large (${contentLength}b) for ${queryDomain}`)
      return null
    }
    const text = await readBodyWithLimit(res, RDAP_MAX_RESPONSE_BYTES)
    if (text === null) {
      console.warn(`[scanner-dns] RDAP response exceeded limit for ${queryDomain}`)
      return null
    }
    const json = JSON.parse(text) as Record<string, unknown>
    const parsed = parseRdapResponse(json)
    await setDomainRdapCacheEntry(queryDomain, parsed)
    return parsed
  } catch (err) {
    console.warn(`[scanner-dns] RDAP fetch failed for ${queryDomain}:`, (err as Error).message)
    return null
  }
}

async function readBodyWithLimit(res: { body: unknown; text: () => Promise<string> }, limit: number): Promise<string | null> {
  const body = res.body as { getReader?: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }>; cancel: () => Promise<void> } } | null
  const reader = body?.getReader?.()
  if (!reader) return await res.text()
  const chunks: Buffer[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > limit) { try { await reader.cancel() } catch { /* ignore */ } return null }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function parseRdapResponse(json: Record<string, unknown>): DomainRdapData {
  const events = Array.isArray(json.events) ? json.events as Array<{ eventAction?: string; eventDate?: string }> : []
  const findEvent = (action: string): string | null => {
    const e = events.find((ev) => ev.eventAction === action)
    return e?.eventDate ?? null
  }

  let registrar: string | null = null
  const entities = Array.isArray(json.entities) ? json.entities as Array<Record<string, unknown>> : []
  for (const entity of entities) {
    const roles = Array.isArray(entity.roles) ? entity.roles as string[] : []
    if (!roles.includes('registrar')) continue
    const vcard = Array.isArray(entity.vcardArray) ? entity.vcardArray as unknown[] : []
    // vCard structure: ['vcard', [['version',...], ['fn', {}, 'text', 'Registrar Name'], ...]]
    if (vcard.length >= 2 && Array.isArray(vcard[1])) {
      const fields = vcard[1] as unknown[][]
      const fn = fields.find((f) => Array.isArray(f) && f[0] === 'fn')
      if (fn && typeof fn[3] === 'string') {
        registrar = fn[3]
        break
      }
    }
  }

  const status = Array.isArray(json.status) ? (json.status as unknown[]).filter((s): s is string => typeof s === 'string') : []
  const secureDNS = (json.secureDNS as { delegationSigned?: boolean } | undefined)
  const dnssec = Boolean(secureDNS?.delegationSigned)

  return {
    registration_date: findEvent('registration'),
    expiration_date: findEvent('expiration'),
    last_changed_date: findEvent('last changed'),
    registrar,
    status,
    dnssec,
  }
}

// Stop Forum Spam: free API, no key required. Returns the listing frequency
// (0 = not listed), or null on a transient failure (so callers don't cache
// an error as a definitive "not listed" result).
//
// `region` picks which host resolves the query: 'global' uses api.stopforumspam.org
// (routed to the nearest server), 'eu' forces europe.stopforumspam.org so the
// registrant's email never leaves the EU — same API, same path, different host.
// Sent as a POST body: Stop Forum Spam logs a GET's parameters for 5 days but
// not a POST's contents. See https://www.stopforumspam.com/usage and /gdpr.
//
// `hashEmail` sends an MD5 of the address in place of the address. Stop Forum
// Spam then skips its blacklists and its own normalisation (Gmail dots and
// plus-tags), so some listed addresses are missed.
export async function checkStopForumSpam(
  email: string, region: 'global' | 'eu' = 'global', onError?: (msg: string) => void, hashEmail = false,
): Promise<number | null> {
  try {
    const host = region === 'eu' ? 'europe.stopforumspam.org' : 'api.stopforumspam.org'
    const res = await fetch(`https://${host}/api`, {
      method: 'POST',
      body: new URLSearchParams(hashEmail
        // Stop Forum Spam can't normalise a hash, so match its lowercase form here.
        ? { emailhash: createHash('md5').update(email.trim().toLowerCase()).digest('hex'), json: '' }
        : { email, json: '' }),
      signal: AbortSignal.timeout(5_000),
    })
    if (!res.ok) {
      onError?.(`Stop Forum Spam returned HTTP ${res.status}`)
      return null
    }
    type Listing = { appears?: number; frequency?: number }
    const json = await res.json() as { success?: number; email?: Listing; emailhash?: Listing }
    if (json.success !== 1) return null
    const listing = hashEmail ? json.emailhash : json.email
    if (listing?.appears !== 1) return 0
    return listing.frequency ?? 1
  } catch (err) {
    onError?.(`Stop Forum Spam unavailable: ${(err as Error).message}`)
    return null
  }
}

// Gravatar: if a real gravatar exists for this email, it's a real-person signal (reduce score).
export async function checkGravatar(email: string, onError?: (msg: string) => void): Promise<boolean> {
  try {
    const hash = createHash('md5').update(email.trim().toLowerCase()).digest('hex')  // nosemgrep: ajinabraham.njsscan.crypto.crypto_node.node_md5
    const res = await fetch(`https://www.gravatar.com/avatar/${hash}?d=404`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(5_000),
    })
    return res.status === 200
  } catch (err) {
    onError?.(`Gravatar unavailable: ${(err as Error).message}`)
    return false
  }
}

export async function checkDomainHttps(domain: string): Promise<boolean> {
  try {
    // fetchPublicResource so an email domain like `attacker@10.0.0.1`
    // can't probe a private host.
    const res = await fetchPublicResource(`https://${domain}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(5_000),
      redirect: 'follow',
    })
    return res.status === 200
  } catch {
    return false
  }
}

// Tor Project's DNS exit-node list. Returns true if the IP is a known Tor exit node.
// Query: <reversed-ip>.dnsel.torproject.org → resolves to 127.0.0.2 if it's a Tor exit.
export async function checkTorExitNode(ip: string, onError?: (msg: string) => void): Promise<boolean> {
  try {
    const reversed = ip.split('.').reverse().join('.')
    await dns.resolve4(`${reversed}.dnsel.torproject.org`)
    return true
  } catch (err) {
    // ENOTFOUND = NXDOMAIN = IP is not a Tor exit, which is the normal/expected result
    if ((err as NodeJS.ErrnoException).code !== 'ENOTFOUND') {
      onError?.(`Tor exit check failed: ${(err as Error).message}`)
    }
    return false
  }
}

export interface IpqsEmailResult {
  fraud_score: number
  disposable: boolean
  honeypot: boolean
  spam_trap_score: number
  recent_abuse: boolean
  leaked: boolean
  valid: boolean
}

export async function checkIpqsEmail(apiKey: string, email: string, onError?: (msg: string) => void): Promise<IpqsEmailResult | null> {
  try {
    const url = `https://www.ipqualityscore.com/api/json/email/${encodeURIComponent(apiKey)}/${encodeURIComponent(email)}?timeout=7`
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) })
    if (!res.ok) return null
    const json = await res.json() as Record<string, unknown>
    if (!json.success) {
      onError?.(`IPQualityScore email: ${String(json.message ?? 'request failed')}`)
      return null
    }
    return {
      fraud_score: Number(json.fraud_score ?? 0),
      disposable: Boolean(json.disposable),
      honeypot: Boolean(json.honeypot),
      spam_trap_score: Number(json.spam_trap_score ?? 0),
      recent_abuse: Boolean(json.recent_abuse),
      leaked: Boolean(json.leaked),
      valid: Boolean(json.valid),
    }
  } catch {
    return null
  }
}

export interface IpqsIpResult {
  fraud_score: number
  proxy: boolean
  vpn: boolean
  tor: boolean
  bot_status: boolean
  recent_abuse: boolean
  country_code: string | null
  isp: string | null
  domain: string | null
  // Usage classification: AbuseIPDB's usageType or IPQS's connection_type,
  // normalized into one field. null when the vendor omits it.
  usage_type: string | null
  // AbuseIPDB report volume in the lookback window, so recentAbuse scales
  // by credibility instead of a flat score on first report. null for IPQS.
  total_reports: number | null
  distinct_reporters: number | null
  // IPQS abuse frequency bucket; lets recentAbuse scale by activity. null for AbuseIPDB.
  abuse_velocity: string | null
  // IPQS "currently active" anonymization flags — stronger than the
  // passive proxy/vpn/tor booleans. null falls back to full weight.
  active_vpn: boolean | null
  active_tor: boolean | null
  // AbuseIPDB whitelist membership (major vetted providers). Used as a
  // false-positive guard to suppress reputation penalties. null for IPQS.
  is_whitelisted: boolean | null
  // Autonomous System Number of the network the IP belongs to; matched against
  // the optional ASN blocklist. null when the vendor omits it.
  asn: number | null
  // IPQS mobile-carrier flag. Mobile networks CGNAT many users behind few IPs,
  // so a shared-IP hit is weaker evidence; used to discount sharedIp. null for AbuseIPDB.
  mobile: boolean | null
  // AbuseIPDB reverse-DNS hostnames; extra haystacks for VPS/hosting matching. null for IPQS.
  hostnames: string[] | null
  // IPQS search-engine-crawler flag; captured for display/context. null for AbuseIPDB.
  is_crawler: boolean | null
  // AbuseIPDB ISO-8601 timestamp of the most recent abuse report; display/context. null for IPQS.
  last_reported_at: string | null
}

export interface IpqsIpOptions {
  username?: string
  email?: string
  userLanguage?: string
}

export async function checkIpqsIp(apiKey: string, ip: string, opts?: IpqsIpOptions, onError?: (msg: string) => void): Promise<IpqsIpResult | null> {
  try {
    const params = new URLSearchParams({
      strictness: '1',
      allow_public_access_points: 'true',
      lighter_penalties: 'true',
      fast: 'false',
    })
    if (opts?.username) params.set('username', opts.username)
    if (opts?.email) params.set('email', opts.email)
    if (opts?.userLanguage) params.set('user_language', opts.userLanguage)
    const url = `https://www.ipqualityscore.com/api/json/ip/${encodeURIComponent(apiKey)}/${encodeURIComponent(ip)}?${params}`
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return null
    const json = await res.json() as Record<string, unknown>
    if (!json.success) {
      onError?.(`IPQualityScore IP: ${String(json.message ?? 'request failed')}`)
      return null
    }
    return {
      fraud_score: Number(json.fraud_score ?? 0),
      proxy: Boolean(json.proxy),
      vpn: Boolean(json.vpn),
      tor: Boolean(json.tor),
      bot_status: Boolean(json.bot_status),
      recent_abuse: Boolean(json.recent_abuse),
      country_code: typeof json.country_code === 'string' && /^[A-Z]{2}$/.test(json.country_code) ? json.country_code : null,
      isp: typeof json.ISP === 'string' && json.ISP ? json.ISP : (typeof json.isp === 'string' && json.isp ? json.isp : null),
      domain: typeof json.host === 'string' && json.host ? json.host : null,
      // IPQS connection_type ("Data Center", "Residential", "Mobile", ...) is the
      // usageType analogue; store it so the datacenter/hosting path fires for IPQS too.
      usage_type: typeof json.connection_type === 'string' && json.connection_type ? json.connection_type : null,
      total_reports: null,
      distinct_reporters: null,
      abuse_velocity: typeof json.abuse_velocity === 'string' && json.abuse_velocity ? json.abuse_velocity : null,
      active_vpn: typeof json.active_vpn === 'boolean' ? json.active_vpn : null,
      active_tor: typeof json.active_tor === 'boolean' ? json.active_tor : null,
      is_whitelisted: null,
      asn: Number.isFinite(Number(json.ASN)) && Number(json.ASN) > 0 ? Number(json.ASN) : null,
      mobile: typeof json.mobile === 'boolean' ? json.mobile : null,
      hostnames: null,
      is_crawler: typeof json.is_crawler === 'boolean' ? json.is_crawler : null,
      last_reported_at: null,
    }
  } catch {
    return null
  }
}

export async function checkAbuseIpdbIp(apiKey: string, ip: string, onError?: (msg: string) => void): Promise<IpqsIpResult | null> {
  try {
    const params = new URLSearchParams({ ipAddress: ip, maxAgeInDays: '90' })
    const url = `https://api.abuseipdb.com/api/v2/check?${params}`
    const res = await fetch(url, {
      signal: AbortSignal.timeout(10_000),
      headers: { Key: apiKey, Accept: 'application/json' },
    })
    if (!res.ok) {
      onError?.(`AbuseIPDB: HTTP ${res.status}`)
      return null
    }
    const json = await res.json() as { data?: Record<string, unknown> }
    const d = json.data
    if (!d) {
      onError?.('AbuseIPDB: unexpected response shape')
      return null
    }
    return {
      fraud_score: Number(d.abuseConfidenceScore ?? 0),
      proxy: false,
      vpn: false,
      tor: Boolean(d.isTor),
      bot_status: false,
      recent_abuse: Number(d.totalReports ?? 0) > 0,
      country_code: typeof d.countryCode === 'string' && /^[A-Z]{2}$/.test(d.countryCode) ? d.countryCode : null,
      isp: typeof d.isp === 'string' && d.isp ? d.isp : null,
      domain: typeof d.domain === 'string' && d.domain ? d.domain : null,
      usage_type: typeof d.usageType === 'string' && d.usageType ? d.usageType : null,
      total_reports: Number.isFinite(Number(d.totalReports)) ? Number(d.totalReports) : null,
      distinct_reporters: Number.isFinite(Number(d.numDistinctUsers)) ? Number(d.numDistinctUsers) : null,
      abuse_velocity: null,
      active_vpn: null,
      active_tor: null,
      is_whitelisted: typeof d.isWhitelisted === 'boolean' ? d.isWhitelisted : null,
      asn: Number.isFinite(Number(d.asn)) && Number(d.asn) > 0 ? Number(d.asn) : null,
      mobile: null,
      hostnames: Array.isArray(d.hostnames) ? d.hostnames.filter((h): h is string => typeof h === 'string' && h.length > 0) : null,
      is_crawler: null,
      last_reported_at: typeof d.lastReportedAt === 'string' && d.lastReportedAt ? d.lastReportedAt : null,
    }
  } catch (err) {
    onError?.(`AbuseIPDB: request failed: ${(err as Error).message}`)
    return null
  }
}
