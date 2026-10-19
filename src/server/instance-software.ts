// Identifies a server's software from nodeinfo, so a failed sign-in against a
// non-Mastodon server (Misskey, etc.) can say so instead of a generic error.
import { instanceFetch } from './ssrf.js'

const TIMEOUT_MS = 5_000
const MAX_NAME_LENGTH = 64

// Servers with a Mastodon-compatible client API that aren't Mastodon forks.
// Some (GoToSocial) return a role like Mastodon does, so the role alone
// can't tell them apart.
export const NON_MASTODON_SOFTWARE: ReadonlySet<string> = new Set([
  'misskey', 'sharkey', 'cherrypick', 'iceshrimp', 'firefish', 'pleroma', 'akkoma',
  'gotosocial', 'pixelfed', 'peertube', 'lemmy', 'friendica',
])

// Lowercased nodeinfo software.name (e.g. "misskey"), or null when the server
// doesn't publish nodeinfo or anything about it looks off.
export async function detectInstanceSoftware(instanceUrl: string): Promise<string | null> {
  try {
    const wellKnown = await fetchJson(`${instanceUrl}/.well-known/nodeinfo`) as { links?: unknown } | null
    const links = Array.isArray(wellKnown?.links) ? wellKnown.links as Array<{ rel?: unknown; href?: unknown }> : []
    const href = links.find(l => typeof l.rel === 'string' && l.rel.startsWith('http://nodeinfo.diaspora.software/ns/schema/2.'))?.href
    if (typeof href !== 'string') return null
    // Same origin only: the document is the instance's own claim about itself.
    const docUrl = new URL(href, instanceUrl)
    if (docUrl.origin !== new URL(instanceUrl).origin) return null

    const doc = await fetchJson(docUrl.toString()) as { software?: { name?: unknown } } | null
    const name = doc?.software?.name
    if (typeof name !== 'string') return null
    const normalized = name.trim().toLowerCase()
    return /^[a-z0-9._-]+$/.test(normalized) && normalized.length <= MAX_NAME_LENGTH ? normalized : null
  } catch {
    return null
  }
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await instanceFetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) return null
  return res.json()
}
