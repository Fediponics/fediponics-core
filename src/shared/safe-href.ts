// Guards a Mastodon-API-supplied url before use as a navigation target —
// a hostile federated instance controls these fields, so this blocks
// javascript:/data: URI smuggling by requiring an http(s) scheme.
export function safeHref(url: string | null | undefined): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null
}
