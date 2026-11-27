import { instanceFetch } from './ssrf.js'

// Timeout for interactive Mastodon calls. Scanner runs allow longer; see scanner-constants.
export const MASTODON_TIMEOUT_MS = 10_000

// The rel="next" URL from a Mastodon Link header, or null.
export function parseLinkNext(link: string | null): string | null {
  if (!link) return null
  for (const part of link.split(',')) {
    const url = part.match(/<([^>]+)>/)
    if (url && /;\s*rel="next"/.test(part)) return url[1]
  }
  return null
}

// Whether a URL (such as a Link-header "next" value) belongs to this instance.
export function isOnInstance(url: string, instanceUrl: string): boolean {
  return url.startsWith(`${instanceUrl}/`)
}

type InstanceFetch = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

// Monthly active users from an instance's /api/v2/instance. Throws when the
// instance can't be reached or doesn't report the figure.
export async function fetchActiveMonth(
  instanceUrl: string,
  { fetch = instanceFetch, timeoutMs = MASTODON_TIMEOUT_MS }: { fetch?: InstanceFetch; timeoutMs?: number } = {},
): Promise<number> {
  const r = await fetch(`${instanceUrl}/api/v2/instance`, { signal: AbortSignal.timeout(timeoutMs) })
  if (!r.ok) throw new Error(`Instance returned ${r.status}`)
  const data = await r.json() as { usage?: { users?: { active_month?: number } } } | null
  const count = data?.usage?.users?.active_month
  if (typeof count !== 'number') throw new Error('Instance did not return active_month')
  return count
}
