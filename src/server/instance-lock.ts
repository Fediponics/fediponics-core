// Single-instance lock shared by the auth router, startup reconciliation,
// and the instance-creation guard. Core (OSS) locks to INSTANCE_DOMAIN;
// SaaS passes multiTenant=true to disable the lock entirely.

// Normalize a domain or URL to a bare lowercase hostname, or null if
// unparseable. Tests for the scheme itself, not a bare "http" prefix, so
// a host like http2.example.com still gets https:// prepended.
export function normalizeDomain(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return null
  try {
    return new URL(/^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`).hostname
  } catch {
    return null
  }
}

// The configured single-instance host, or null when the lock is disabled —
// multi-tenant mode, or single-instance mode that hasn't been configured yet.
export function getLockedDomain(multiTenant: boolean): string | null {
  return multiTenant ? null : normalizeDomain(process.env.INSTANCE_DOMAIN)
}
