import { apiFetch } from '../../lib/api.ts'
import type { AccountScanResult } from './types.ts'

// Subset of the Mastodon AdminAccount payload that we use to overlay current
// state onto stored scan results. `approved`/`confirmed` are optional in the
// response for remote accounts, so callers must default them sensibly.
export interface LiveAdminAccount {
  id: string
  suspended?: boolean
  silenced?: boolean
  disabled?: boolean
  approved?: boolean
  confirmed?: boolean
}

const LIVE_FETCH_TIMEOUT_MS = 8000

// Best-effort fetch of the 80 newest local accounts' current status. The
// `/admin/accounts` proxy returns `{ data, nextMaxId }`; we unwrap and index
// by id. Any failure (network, 4xx/5xx, timeout, bad shape) returns an empty
// map so the caller can fall back to stored account_status without breaking
// the panel. Failures are surfaced via console.warn so an outage doesn't go
// silent in production debugging.
export async function fetchLiveAccountStatuses(): Promise<Map<string, LiveAdminAccount>> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), LIVE_FETCH_TIMEOUT_MS)
  try {
    const res = await apiFetch(
      '/api/admin/accounts?local=true&order=new&limit=80',
      { signal: ctrl.signal },
    )
    if (!res.ok) {
      console.warn(`[ReviewLogTab] live accounts fetch returned ${res.status}`)
      return new Map()
    }
    const body = await res.json() as { data?: LiveAdminAccount[] } | LiveAdminAccount[]
    const list = Array.isArray(body) ? body : (body.data ?? [])
    return new Map(list.map((a) => [a.id, a]))
  } catch (err) {
    console.warn('[ReviewLogTab] live accounts fetch failed:', err)
    return new Map()
  } finally {
    clearTimeout(timer)
  }
}

// Overlay the live admin status onto each stored scan result. Rows with no
// matching live entry pass through unchanged so the user still sees them at
// their last known status. Pure so it can be unit-tested without React.
export function mergeLiveStatus(
  scanResults: AccountScanResult[],
  liveById: Map<string, LiveAdminAccount>,
): AccountScanResult[] {
  if (liveById.size === 0) return scanResults
  return scanResults.map((r) => {
    const live = liveById.get(r.account_id)
    if (!live) return r
    return {
      ...r,
      account_status: {
        suspended: Boolean(live.suspended),
        silenced: Boolean(live.silenced),
        disabled: Boolean(live.disabled),
        approved: Boolean(live.approved ?? true),
        confirmed: Boolean(live.confirmed ?? true),
      },
    }
  })
}
