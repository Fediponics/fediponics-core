import { cleanHtml, hasProfileImage } from '../scanner-scoring-account.js'
import { normalizeForMatching } from '../../shared/scanner-text-normalize.js'
import type { PostFacts } from '../../shared/timeline-scan-rules.js'

// The parts of a Mastodon Status entity rules read. Everything is optional:
// payloads come from other servers' software via the stream.
export interface StreamStatus {
  id: string
  uri?: string
  url?: string | null
  created_at?: string
  visibility?: string
  content?: string
  spoiler_text?: string
  language?: string | null
  mentions?: unknown[]
  tags?: unknown[]
  media_attachments?: unknown[]
  poll?: { options?: { title?: string }[] } | null
  card?: { url?: string } | null
  account?: {
    id?: string
    acct?: string
    url?: string
    created_at?: string
    followers_count?: number
    following_count?: number
    statuses_count?: number
    bot?: boolean
    avatar?: string
    note?: string
  }
}

const ANCHOR_RE = /<a\s[^>]*>(?:([\s\S]*?)<\/a>)?/gi
const HREF_RE = /\bhref\s*=\s*"([^"]*)"/i
const CLASS_RE = /\bclass\s*=\s*"([^"]*)"/i

// A URL compared the way Mastodon's compareUrls does: origin, path and query.
function urlKey(url: string): string | null {
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}${u.search}`
  } catch {
    return null
  }
}

// Mentioned accounts' profile URLs, from the status's mentions list.
function mentionUrls(mentions: unknown): string[] {
  if (!Array.isArray(mentions)) return []
  return mentions.flatMap((m) => {
    const url = (m as { url?: unknown } | null)?.url
    return typeof url === 'string' ? [url] : []
  })
}

// The instance's API gives its own accounts a bare acct ("alice", not "alice@host").
function mentionsLocalAccount(mentions: unknown): boolean {
  if (!Array.isArray(mentions)) return false
  return mentions.some((m) => {
    const acct = (m as { acct?: unknown } | null)?.acct
    return typeof acct === 'string' && acct.length > 0 && !acct.includes('@')
  })
}

// Hrefs of real links in the post body. Mention and hashtag links are skipped
// by class, or (Lemmy sends mentions as plain links) by reading "@…" and
// pointing at a mentioned account. The text check stops a remote actor URL
// from hiding an ordinary link.
export function linkHrefs(html: string, mentioned: string[] = []): string[] {
  const mentionKeys = new Set(mentioned.map(urlKey).filter((k): k is string => k !== null))
  const hrefs = new Set<string>()
  for (const [anchor, inner] of html.matchAll(ANCHOR_RE)) {
    const tag = anchor.slice(0, anchor.indexOf('>') + 1)
    const cls = CLASS_RE.exec(tag)?.[1] ?? ''
    if (/\b(mention|hashtag)\b/.test(cls)) continue
    const href = HREF_RE.exec(tag)?.[1]?.replace(/&amp;/g, '&')
    if (!href) continue
    const key = urlKey(href)
    if (key !== null && mentionKeys.has(key) && (inner ?? '').replace(/<[^>]+>/g, '').trim().startsWith('@')) continue
    hrefs.add(href)
  }
  return [...hrefs]
}

function hostOf(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname.toLowerCase() : null
  } catch {
    return null
  }
}

const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0)
// Null when missing or not a count, rather than 0, which would look like a new, unfollowed account.
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null)

export function extractPostFacts(status: StreamStatus, now = Date.now()): PostFacts {
  const content = status.content ?? ''
  const hrefs = linkHrefs(content, mentionUrls(status.mentions))
  const domains = new Set(hrefs.map(hostOf).filter((h): h is string => h !== null))
  const cardHost = status.card?.url ? hostOf(status.card.url) : null
  if (cardHost) domains.add(cardHost)

  const pollText = (status.poll?.options ?? []).map((o) => o.title ?? '').join(' ')
  const originalText = [status.spoiler_text ?? '', cleanHtml(content), pollText].join(' ')
  const text = normalizeForMatching(originalText).replace(/\s+/g, ' ').trim()

  const account = status.account ?? {}
  const acct = account.acct ?? ''
  const at = acct.indexOf('@')
  const created = account.created_at ? Date.parse(account.created_at) : NaN

  return {
    text,
    original_text: originalText.replace(/\s+/g, ' ').trim(),
    link_domains: [...domains],
    language: status.language ? status.language.toLowerCase() : null,
    account_domain: at === -1 ? null : acct.slice(at + 1).toLowerCase(),
    links_count: hrefs.length,
    mentions_count: count(status.mentions),
    hashtags_count: count(status.tags),
    media_count: count(status.media_attachments),
    account_age_days: Number.isNaN(created) ? null : Math.max(0, Math.floor((now - created) / 86_400_000)),
    followers_count: num(account.followers_count),
    following_count: num(account.following_count),
    statuses_count: num(account.statuses_count),
    mentions_local_account: mentionsLocalAccount(status.mentions) ? 1 : 0,
    has_content_warning: status.spoiler_text ? 1 : 0,
    has_poll: status.poll ? 1 : 0,
    is_bot: account.bot ? 1 : 0,
    has_avatar: hasProfileImage(account.avatar) ? 1 : 0,
    has_bio: cleanHtml(account.note) ? 1 : 0,
  }
}
