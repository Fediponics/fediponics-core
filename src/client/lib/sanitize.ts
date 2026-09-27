import DOMPurify from 'dompurify'
import { safeHref as safeHrefShared } from '../../shared/safe-href.ts'

// Tags/attributes Mastodon legitimately emits in bios, statuses, and
// profile fields. Omitting <form>, <table>, <svg>, etc. means hostile
// federated content can't inject markup beyond what Mastodon itself would.
const MASTODON_CONFIG = {
  ALLOWED_TAGS: ['p', 'br', 'a', 'span', 'strong', 'em', 's', 'pre', 'code', 'blockquote', 'ul', 'ol', 'li', 'del', 'img'],
  ALLOWED_ATTR: ['href', 'rel', 'target', 'class', 'src', 'alt'],
}

// Only the class names Mastodon itself emits. Arbitrary ones would reach our
// Tailwind styles, e.g. "fixed inset-0 z-50" to overlay the dashboard.
const ALLOWED_CLASSES = new Set(['h-card', 'u-url', 'mention', 'hashtag', 'invisible', 'ellipsis', 'quote-inline', 'emoji'])

DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
  if (data.attrName !== 'class') return
  const kept = data.attrValue.split(/\s+/).filter(c => ALLOWED_CLASSES.has(c))
  if (kept.length === 0) data.keepAttr = false
  else data.attrValue = kept.join(' ')
})

export function sanitizeHtml(html: string): string {
  if (!DOMPurify.isSupported) throw new Error('[sanitizeHtml] DOMPurify requires a DOM environment — do not call this outside a browser context')
  return DOMPurify.sanitize(html, MASTODON_CONFIG) as unknown as string
}

// Stripping all tags to check for "is there anything to show" also strips
// image-only content (e.g. a bio that's just a custom-emoji <img>), hiding it
// even though it renders fine. Treat any <img> as visible content too.
export function hasRenderableContent(html: string): boolean {
  return /<img\b/i.test(html) || html.replace(/<[^>]*>/g, '').trim() !== ''
}

// Mastodon-supplied url fields are rendered directly as href props. A
// data: URI bypasses React's javascript:-only sanitizeURL(), so raw
// hrefs need their own scheme check via the shared implementation.
// Returns undefined instead of null since React's href prop rejects null.
export function safeHref(url: string | null | undefined): string | undefined {
  return safeHrefShared(url) ?? undefined
}
