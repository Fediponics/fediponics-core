import { useEffect, useRef, useState } from 'react'
import { apiFetch } from './api.ts'

// Reports have no total in Mastodon's API, so fetch one past the cap and show "10+".
export const REPORTS_BADGE_CAP = 10

export function formatReportsBadge(count: number): string | undefined {
  if (count <= 0) return undefined
  return count > REPORTS_BADGE_CAP ? `${REPORTS_BADGE_CAP}+` : String(count)
}

async function fetchPendingReviewCount(): Promise<number | null> {
  const res = await apiFetch('/api/scanner/scan-results/pending-count', { silent: true })
  if (!res.ok) return null
  const { count } = await res.json() as { count?: number }
  return typeof count === 'number' ? count : null
}

// Ids of the newest open reports (up to the cap), so changes past the cap still show up.
async function fetchOpenReportIds(): Promise<string[] | null> {
  const res = await apiFetch(`/api/admin/reports?limit=${REPORTS_BADGE_CAP + 1}`, { silent: true })
  if (!res.ok) return null
  const { data } = await res.json() as { data?: { id: string }[] }
  return Array.isArray(data) ? data.map(r => String(r.id)) : null
}

// New reports aren't pushed to us, so poll while the page is visible.
export const BADGE_POLL_MS = 3 * 60_000

const REFRESH_EVENT = 'tab-badges:refresh'

// Call after anything that changes a badged list (scan finished, review log row removed, report resolved).
// `quiet` skips the onOpenReportsChanged signal, for callers that already reloaded their list.
export function refreshTabBadges({ quiet = false }: { quiet?: boolean } = {}): void {
  window.dispatchEvent(new CustomEvent(REFRESH_EVENT, { detail: { quiet } }))
}

const REPORTS_CHANGED_EVENT = 'tab-badges:reports-changed'

// Fires when a recount finds a different set of open reports than the last one.
export function onOpenReportsChanged(listener: () => void): () => void {
  window.addEventListener(REPORTS_CHANGED_EVENT, listener)
  return () => window.removeEventListener(REPORTS_CHANGED_EVENT, listener)
}

// `pulse` counts how often the badge changed since its first count, so the sidebar can animate it.
export interface TabBadge { label: string; pulse: number }

// Sidebar counts for Review Log signups awaiting approval and open Reports,
// keyed by tab id. Refreshed on refreshTabBadges(), when the page becomes
// visible, and every BADGE_POLL_MS. A failed fetch keeps the last known count,
// but never across a switch to another instance.
export function useTabBadges({ enabled, reportsEnabled, instanceUrl = null }: {
  enabled: boolean
  reportsEnabled: boolean
  instanceUrl?: string | null
}): Record<string, TabBadge> {
  const [badges, setBadges] = useState<Record<string, TabBadge>>({})
  const [refresh, setRefresh] = useState({ n: 0, quiet: false })
  const countedFor = useRef(instanceUrl)
  // Last successful fetch result per tab, to tell real changes from first counts.
  const fingerprints = useRef<Record<string, string>>({})

  useEffect(() => {
    if (!enabled) return
    const bump = (quiet = false) => setRefresh(r => ({ n: r.n + 1, quiet }))
    const onRefresh = (e: Event) => bump((e as CustomEvent<{ quiet?: boolean }>).detail?.quiet === true)
    const onVisible = () => { if (!document.hidden) bump() }
    const timer = setInterval(onVisible, BADGE_POLL_MS)
    window.addEventListener(REFRESH_EVENT, onRefresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      window.removeEventListener(REFRESH_EVENT, onRefresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) { fingerprints.current = {}; setBadges({}); return }
    if (countedFor.current !== instanceUrl) {
      countedFor.current = instanceUrl
      fingerprints.current = {}
      setBadges({})
    }
    let cancelled = false
    const settle = <T,>(p: Promise<T | null>) => p.catch((err) => {
      console.warn('useTabBadges: count fetch failed', err)
      return null
    })
    void Promise.all([
      settle(fetchPendingReviewCount()),
      reportsEnabled ? settle(fetchOpenReportIds()) : Promise.resolve(null),
    ]).then(([reviewLog, reportIds]) => {
      if (cancelled) return
      const changed = new Set<string>()
      const note = (id: string, fingerprint: string | null) => {
        if (fingerprint == null) return
        const prev = fingerprints.current[id]
        if (prev !== undefined && prev !== fingerprint) changed.add(id)
        fingerprints.current[id] = fingerprint
      }
      note('review_log', reviewLog == null ? null : String(reviewLog))
      note('reports', reportIds == null ? null : reportIds.join(','))
      if (changed.has('reports') && !refresh.quiet) window.dispatchEvent(new Event(REPORTS_CHANGED_EVENT))
      setBadges((prev) => {
        const next: Record<string, TabBadge> = {}
        const put = (id: string, label: string | undefined) => {
          if (label) next[id] = { label, pulse: (prev[id]?.pulse ?? 0) + (changed.has(id) ? 1 : 0) }
        }
        put('review_log', reviewLog == null ? prev.review_log?.label : reviewLog > 0 ? String(reviewLog) : undefined)
        put('reports', !reportsEnabled ? undefined : reportIds == null ? prev.reports?.label : formatReportsBadge(reportIds.length))
        return next
      })
    })
    return () => { cancelled = true }
  }, [enabled, reportsEnabled, refresh, instanceUrl])

  return badges
}
