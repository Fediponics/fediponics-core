import { apiFetch } from '../../lib/api.ts'

export interface AccountIps {
  // Most-recent IP Mastodon reports for the account (its "current" IP).
  ip: string | null
  // Every IP in the account's history, most-recent first.
  ips: string[]
}

// Fetches an account's IP history for the persisted-log tabs, which store
// reputation scores but not raw IPs, so vendor lookup links can be built
// on demand. Returns empty on any failure.
export async function fetchAccountIps(accountId: string): Promise<AccountIps> {
  try {
    const res = await apiFetch(`/api/admin/accounts/${encodeURIComponent(accountId)}`)
    if (!res.ok) return { ip: null, ips: [] }
    const data = await res.json() as { ip?: string | null; ips?: { ip: string }[] }
    return { ip: data.ip ?? null, ips: (data.ips ?? []).map(e => e.ip) }
  } catch {
    return { ip: null, ips: [] }
  }
}
