// Which accounts an all-accounts dry run scores; real runs always use 'recent'.
export const DRY_RUN_SCOPES = ['recent', 'pending', 'unconfirmed', 'flagged'] as const
export type DryRunScope = typeof DRY_RUN_SCOPES[number]

export const MAX_MATCH_LENGTH = 200

export type DryRunMatch = { kind: 'ip' | 'email' | 'username'; value: string }

// Address-shaped input, so a typo is reported rather than searched as a username.
const LOOKS_LIKE_IP = /^(\d+(\.\d+){1,3}|[0-9a-f]*:[0-9a-f:.]*)(\/\d*)?$/i

function isIpv4(s: string): boolean {
  const parts = s.split('.')
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

function isIpv6(s: string): boolean {
  const halves = s.split('::')
  if (halves.length > 2) return false
  const groups = halves.flatMap((h) => h === '' ? [] : h.split(':'))
  // An embedded IPv4 tail (::ffff:203.0.113.5) stands in for the last two groups.
  const tail = groups[groups.length - 1] as string | undefined
  const v4Tail = tail != null && tail.includes('.')
  if (v4Tail && !isIpv4(tail)) return false
  const hex = v4Tail ? groups.slice(0, -1) : groups
  if (!hex.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return false
  const width = hex.length + (v4Tail ? 2 : 0)
  return halves.length === 2 ? width < 8 : width === 8
}

// A single address or CIDR range, as Mastodon's admin `ip` filter accepts.
function isIpOrCidr(value: string): boolean {
  const [addr, prefix, ...rest] = value.split('/')
  if (rest.length) return false
  const v4 = isIpv4(addr)
  if (!v4 && !isIpv6(addr)) return false
  if (prefix === undefined) return true
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (v4 ? 32 : 128)
}

// Why `raw` can't be searched, else null. Handles on hosts other than `localHost` can't.
export function matchError(raw: string, localHost: string): string | null {
  const value = raw.trim()
  if (LOOKS_LIKE_IP.test(value) && !isIpOrCidr(value)) return 'Not a valid IP address or CIDR range'
  const domain = value.startsWith('@') ? value.split('@')[2] : undefined
  if (domain && domain.toLowerCase() !== localHost.toLowerCase()) {
    return `Only accounts on this instance can be searched. Drop the @${domain} part to search local usernames.`
  }
  return null
}

// IP or CIDR; else email if '@' follows a local part; else username ('@alice').
// Mastodon matches emails and usernames by prefix.
export function classifyMatch(raw: string, localHost: string): DryRunMatch | null {
  const value = raw.trim()
  if (!value || matchError(value, localHost)) return null
  if (isIpOrCidr(value)) return { kind: 'ip', value }
  if (value.indexOf('@') > 0) return { kind: 'email', value }
  // '@alice' or '@alice@this.instance' both mean the local user alice.
  const username = value.replace(/^@/, '').split('@')[0]
  return username ? { kind: 'username', value: username } : null
}

// Host of an instance URL, for matchError.
export function instanceHost(instanceUrl: string): string {
  try { return new URL(instanceUrl).host } catch { return '' }
}

// A real calendar day as YYYY-MM-DD.
export function isDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}

// How far `tz`'s wall clock is ahead of UTC at `utcMs`.
function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(utcMs)
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(utcMs / 1000) * 1000
}

// Midnight starting `day` (plus `offsetDays`) in time zone `tz`, as epoch ms.
export function zonedDayStartMs(day: string, tz: string, offsetDays = 0): number {
  const [y, m, d] = day.split('-').map(Number)
  const wall = Date.UTC(y, m - 1, d + offsetDays)
  // Second pass corrects for a DST change between the guess and the answer.
  return wall - tzOffsetMs(wall - tzOffsetMs(wall, tz), tz)
}
