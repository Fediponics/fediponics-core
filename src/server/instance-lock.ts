// Single-instance lock shared by the auth router, startup reconciliation,
// and the instance-creation guard. Core (OSS) locks to INSTANCE_DOMAIN;
// SaaS passes multiTenant=true to disable the lock entirely.

// Shared by normalizeDomain/normalizeDomainWithPort below. Tests for the
// scheme itself, not a bare "http" prefix, so a host like http2.example.com
// still gets https:// prepended.
function parseConfiguredHost(raw: string | null | undefined): URL | null {
  if (!raw) return null
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return null
  try {
    return new URL(/^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return null
  }
}

// Normalize a domain or URL to a bare lowercase hostname, or null if
// unparseable.
export function normalizeDomain(raw: string | null | undefined): string | null {
  return parseConfiguredHost(raw)?.hostname ?? null
}

// Lowercase, without the trailing dot DNS allows, so `Host.social.` and
// `host.social` can't become two instances.
export function canonicalHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, '')
}

// One spelling per instance: `scheme://host[:port]` with the default port
// dropped. Null for anything carrying credentials, a path, query or fragment.
export function canonicalInstanceUrl(raw: string): string | null {
  const trimmed = raw.trim()
  // The parser decodes `%2e` in a host, so `good.social%2eevil.com` is a subdomain of evil.com.
  if (trimmed.includes('%')) return null
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return null
  }
  if (url.username || url.password || url.search || url.hash) return null
  if (url.pathname !== '/') return null
  const host = canonicalHostname(url.hostname)
  if (!host || host.startsWith('.')) return null
  return `${url.protocol}//${host}${url.port ? `:${url.port}` : ''}`
}

// The bot-scanner's X-Mastodon-Instance header as the canonical `https://host`
// DB key. Null for http:// and malformed URLs; any path is dropped.
export function normalizeHttpsInstanceUrl(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (url.protocol !== 'https:') return null
  const host = canonicalHostname(url.hostname)
  if (!host) return null
  return `https://${host}${url.port ? `:${url.port}` : ''}`
}

// The configured single-instance host, or null when the lock is disabled —
// multi-tenant mode, or single-instance mode that hasn't been configured yet.
export function getLockedDomain(multiTenant: boolean): string | null {
  return multiTenant ? null : normalizeDomain(process.env.INSTANCE_DOMAIN)
}

// Same normalization as normalizeDomain, but keeps an explicit port
// (URL.host rather than .hostname) when INSTANCE_DOMAIN has one. Real
// deployments never set a port here, so this is identical to
// normalizeDomain/getLockedDomain in production — it only matters for
// pointing local tooling (e.g. an e2e mock Mastodon server) at a
// non-default port. Never use this for a security comparison: the
// single-instance lock and the ALLOW_TEST_INSTANCES exemption both compare
// hostnames only, via normalizeDomain/getLockedDomain above.
export function normalizeDomainWithPort(raw: string | null | undefined): string | null {
  return parseConfiguredHost(raw)?.host ?? null
}

// The value the client should submit to /auth/login for the configured
// instance — see normalizeDomainWithPort.
export function getLockedDomainWithPort(multiTenant: boolean): string | null {
  return multiTenant ? null : normalizeDomainWithPort(process.env.INSTANCE_DOMAIN)
}
