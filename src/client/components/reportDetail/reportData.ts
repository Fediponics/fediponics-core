import { apiFetch } from '../../lib/api.ts'
import type { AccountDetail, AdminReport } from './types.ts'

// Both loaders return null instead of throwing: the page renders without them.
export async function fetchTargetAccount(report: AdminReport): Promise<AccountDetail | null> {
  try {
    const res = await apiFetch(`/api/admin/accounts/${report.target_account.id}`)
    return res.ok ? await res.json() as AccountDetail : null
  } catch {
    return null
  }
}

// Remote reporters can arrive without an id, so fall back to a username search.
// Mastodon matches `username` as a prefix, so keep only the exact account.
export async function fetchReporterAccount(report: AdminReport): Promise<AccountDetail | null> {
  try {
    if (report.account.id) {
      const res = await apiFetch(`/api/admin/accounts/${report.account.id}`)
      return res.ok ? await res.json() as AccountDetail : null
    }
    const { username, domain } = report.account
    const searchParams = new URLSearchParams({ limit: '40', username })
    if (domain) searchParams.set('by_domain', domain)
    else searchParams.set('local', 'true')
    const res = await apiFetch(`/api/admin/accounts?${searchParams}`)
    if (!res.ok) return null
    const searchData = await res.json() as { data?: AccountDetail[] }
    const wanted = username.toLowerCase()
    return searchData.data?.find((a) => a.username.toLowerCase() === wanted && (a.domain ?? null) === (domain ?? null)) ?? null
  } catch {
    return null
  }
}

export function reportHasPosts(report: AdminReport): boolean {
  return Boolean((report.statuses && report.statuses.length > 0) || (report.status_ids && report.status_ids.length > 0))
}
