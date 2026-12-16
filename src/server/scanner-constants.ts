// Maps franc's ISO 639-3 codes to Mastodon's ISO 639-1 codes
export const ISO6393_TO_6391: Record<string, string> = {
  eng: 'en', deu: 'de', fra: 'fr', spa: 'es', ita: 'it',
  por: 'pt', rus: 'ru', jpn: 'ja', zho: 'zh', kor: 'ko',
  ara: 'ar', nld: 'nl', pol: 'pl', swe: 'sv', nor: 'no',
  fin: 'fi', dan: 'da', ces: 'cs', slk: 'sk', hun: 'hu',
  ron: 'ro', bul: 'bg', hrv: 'hr', srp: 'sr', ukr: 'uk',
  tur: 'tr', ell: 'el', heb: 'he', hin: 'hi', tha: 'th',
  ind: 'id', msa: 'ms', vie: 'vi', cat: 'ca', eus: 'eu',
  lit: 'lt', lav: 'lv', est: 'et', slv: 'sl', glg: 'gl',
}

// Scanner runs allow slower Mastodon replies than interactive calls (MASTODON_TIMEOUT_MS).
export const SCANNER_MASTODON_TIMEOUT_MS = 20_000

// Requests left in a token's rate-limit window for the interactive session.
export const INTERACTIVE_RESERVE = 100

// Max per-account scoring/action tasks in flight during a scan. Each task can
// make several requests (Mastodon statuses/following, IPQS, DNS), so this caps
// the burst a scan puts on the instance and external services.
export const SCAN_CONCURRENCY = 8

// A restart (or any downtime longer than the shortest configured interval)
// makes every enabled instance's next run "overdue" at once — computeInitialDelay
// returns 0 for all of them, so without jitter they'd all fire in the same tick.
// Spreading first runs across this window turns that into bounded, staggered
// load instead of a single all-core-saturating burst.
export const STARTUP_JITTER_WINDOW_MS = 5 * 60 * 1000

// Max interval-triggered scans running at once, process-wide. Independent of
// startup jitter: instances can still drift into a coincidental cluster over
// time (shared interval_minutes values, several admins enabling scanning
// around the same time), and this bounds the worst case to queueing instead
// of unbounded CPU contention. Deliberately not applied to manual/dry-run
// scans — those are interactive and an admin is waiting on the response.
export const MAX_CONCURRENT_INTERVAL_SCANS = 8

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

const _dir = dirname(fileURLToPath(import.meta.url))

// Mainstream providers and the MX hosts behind them. These lists are pulled
// from upstream at runtime, so an entry covering one of these (or a parent
// like "co.uk") would flag most real signups on every instance; drop it.
const PROTECTED_MAIL_DOMAINS = [
  ...DEFAULT_COMMON_PROVIDERS,
  'google.com', 'googlemail.com', 'outlook.com', 'yahoodns.net', 'icloud.com', 'protonmail.ch',
  'messagingengine.com', 'zohomail.com', 'yandex.net', 'mail.ru', 'gmx.net', 'web.de',
]
const PROTECTED_SUFFIXES = new Set(PROTECTED_MAIL_DOMAINS.flatMap((d) => {
  const labels = d.toLowerCase().split('.')
  return labels.map((_, i) => labels.slice(i).join('.'))
}))

function parseBlocklist(text: string): Set<string> {
  return new Set(text.split('\n')
    .map(l => l.trim().toLowerCase())
    .filter(l => l && !l.startsWith('#') && l.includes('.') && !PROTECTED_SUFFIXES.has(l)))
}

// A fetched list much smaller than the one in use is more likely truncated
// or vandalised than a real cleanup, so keep the current one.
function acceptRefreshedList(current: Set<string>, next: Set<string>, name: string): boolean {
  if (next.size >= current.size / 2) return true
  console.warn(`[${name}] fetched list has ${next.size} domains vs ${current.size} in use; keeping existing list`)
  return false
}

// Initialised synchronously from the bundled file so isDisposableDomain works
// immediately on startup. loadDisposableDomains() replaces this with a fresh
// fetch and schedules 24-hour refreshes thereafter.
let disposableDomains = parseBlocklist(
  readFileSync(join(_dir, 'blocklists/disposable_email_blocklist.conf'), 'utf8')
)

const BLOCKLIST_URL = 'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/refs/heads/main/disposable_email_blocklist.conf'
const ALT_BLOCKLIST_URL = 'https://disposable.github.io/disposable-email-domains/domains.txt'
const REFRESH_MS = 12 * 60 * 60 * 1000

export async function loadDisposableDomains(): Promise<void> {
  try {
    const res = await fetch(BLOCKLIST_URL, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const next = parseBlocklist(await res.text())
    if (acceptRefreshedList(disposableDomains, next, 'blocklist')) {
      disposableDomains = next
      console.log(`[blocklist] loaded ${disposableDomains.size} disposable domains`)
    }
  } catch (err) {
    console.warn('[blocklist] fetch failed, keeping existing list:', err)
  }
  setTimeout(() => { loadDisposableDomains().catch(() => {}) }, REFRESH_MS).unref()
}

let disposableAltDomains = parseBlocklist(
  readFileSync(join(_dir, 'blocklists/disposable_domains_txt.txt'), 'utf8')
)

import { ALIAS_PROVIDER_DOMAINS } from '../shared/alias-providers.js'

const aliasProviderDomains = new Set(ALIAS_PROVIDER_DOMAINS)

export function isAliasProviderDomain(domain: string): boolean {
  return isDomainInSet(domain, aliasProviderDomains)
}

export async function loadDisposableAltDomains(): Promise<void> {
  try {
    const res = await fetch(ALT_BLOCKLIST_URL, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const next = parseBlocklist(await res.text())
    if (acceptRefreshedList(disposableAltDomains, next, 'blocklist-alt')) {
      disposableAltDomains = next
      console.log(`[blocklist-alt] loaded ${disposableAltDomains.size} disposable domains`)
    }
  } catch (err) {
    console.warn('[blocklist-alt] fetch failed, keeping existing list:', err)
  }
  setTimeout(() => { loadDisposableAltDomains().catch(() => {}) }, REFRESH_MS).unref()
}

export function isAltDisposableDomain(domain: string): boolean {
  return isDomainInSet(domain, disposableAltDomains)
}

// Matches a domain or any of its parents against a set, so that e.g.
// `foo.mailinator.com` is flagged when `mailinator.com` is in the set.
export function isDomainInSet(domain: string, set: Set<string>): boolean {
  const lower = domain.toLowerCase()
  const labels = lower.split('.')
  for (let i = 0; i < labels.length - 1; i++) {
    if (set.has(labels.slice(i).join('.'))) return true
  }
  return false
}

export function isDisposableDomain(domain: string): boolean {
  return isDomainInSet(domain, disposableDomains)
}

// Matches an MX exchange hostname against an admin-defined list of
// {host, score} entries (host or any of its parents, same suffix rule as
// isDomainInSet) and returns the highest-scoring entry that matched, or null.
export function matchMxProviderEntry(exchange: string, entries: MxProviderEntry[]): MxProviderEntry | null {
  const lower = exchange.toLowerCase()
  const labels = lower.split('.')
  const suffixes = new Set<string>()
  for (let i = 0; i < labels.length - 1; i++) suffixes.add(labels.slice(i).join('.'))
  let best: MxProviderEntry | null = null
  for (const entry of entries) {
    if (!suffixes.has(entry.host.toLowerCase().trim())) continue
    if (!best || entry.score > best.score) best = entry
  }
  return best
}

// Returns the matched keyword, or null if neither string looks like a known VPS/hosting
// provider. `keywords` defaults to DEFAULT_VPS_HOST_KEYWORDS but callers pass the admin's
// custom list (scanner-scoring-options.ts) when one is configured.
export function matchKnownVpsHost(
  isp: string | null, domain: string | null, hostnames: string[] | null, keywords: string[] = DEFAULT_VPS_HOST_KEYWORDS,
): string | null {
  const haystacks = [isp, domain, ...(hostnames ?? [])].filter((v): v is string => !!v).map(v => v.toLowerCase())
  for (const kw of keywords) {
    const lowerKw = kw.toLowerCase()
    if (haystacks.some(h => h.includes(lowerKw))) return kw
  }
  return null
}

// AbuseIPDB usageType strings that mean the IP lives in a datacenter / hosting
// network rather than a residential/mobile ISP: a strong VPS-signup signal.
// AbuseIPDB reports these as e.g. "Data Center/Web Hosting/Transit" or
// "Content Delivery Network".
export function isHostingUsageType(usageType: string | null): boolean {
  if (!usageType) return false
  const lower = usageType.toLowerCase()
  return lower.includes('data center')
    || lower.includes('web hosting')
    || lower.includes('content delivery network')
}

import { DEFAULT_COMMON_TLDS, DEFAULT_SUSPICIOUS_TLDS, DEFAULT_COMMON_PROVIDERS, DEFAULT_VPS_HOST_KEYWORDS } from '../shared/scanner-defaults.js'
import type { MxProviderEntry } from '../shared/scanner-defaults.js'

export const COMMON_TLDS = new Set(DEFAULT_COMMON_TLDS)
export const SUSPICIOUS_TLDS = new Set(DEFAULT_SUSPICIOUS_TLDS)
export const TOP_EMAIL_DOMAINS = new Set(DEFAULT_COMMON_PROVIDERS)
