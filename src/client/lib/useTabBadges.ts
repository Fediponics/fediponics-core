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

async function fetchOpenReportsCount(): Promise<number | null> {
  const res = await apiFetch(`/api/admin/reports?limit=${REPORTS_BADGE_CAP + 1}`, { silent: true })
  if (!res.ok) return null
  const { data } = await res.json() as { data?: unknown[] }
  return Array.isArray(data) ? data.length : null
}

// New reports aren't pushed to us, so poll while the page is visible.
export const BADGE_POLL_MS = 3 * 60_000

const REFRESH_EVENT = 'tab-badges:refresh'

// Call after anything that changes a badged list (scan finished, review log row removed, report resolved).
export function refreshTabBadges(): void {
  window.dispatchEvent(new Event(REFRESH_EVENT))
}

// Sidebar counts for Review Log signups awaiting approval and open Reports,
// keyed by tab id. Refreshed on refreshTabBadges(), when the page becomes
// visible, and every BADGE_POLL_MS. A failed fetch keeps the last known count,
// but never across a switch to another instance.
export function useTabBadges({ enabled, reportsEnabled, instanceUrl = null }: {
  enabled: boolean
  reportsEnabled: boolean
  instanceUrl?: string | null
}): Record<string, string> {
  const [badges, setBadges] = useState<Record<string, string>>({})
  const [nonce, setNonce] = useState(0)
  const countedFor = useRef(instanceUrl)

  useEffect(() => {
    if (!enabled) return
    const bump = () => setNonce(n => n + 1)
    const onVisible = () => { if (!document.hidden) bump() }
    const timer = setInterval(onVisible, BADGE_POLL_MS)
    window.addEventListener(REFRESH_EVENT, bump)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      window.removeEventListener(REFRESH_EVENT, bump)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) { setBadges({}); return }
    if (countedFor.current !== instanceUrl) {
      countedFor.current = instanceUrl
      setBadges({})
    }
    let cancelled = false
    const settle = (p: Promise<number | null>) => p.catch((err) => {
      console.warn('useTabBadges: count fetch failed', err)
      return null
    })
    void Promise.all([
      settle(fetchPendingReviewCount()),
      reportsEnabled ? settle(fetchOpenReportsCount()) : Promise.resolve(null),
    ]).then(([reviewLog, reports]) => {
      if (cancelled) return
      setBadges((prev) => {
        const next: Record<string, string> = {}
        const reviewLogBadge = reviewLog == null ? prev.review_log : reviewLog > 0 ? String(reviewLog) : undefined
        if (reviewLogBadge) next.review_log = reviewLogBadge
        const reportsBadge = !reportsEnabled ? undefined : reports == null ? prev.reports : formatReportsBadge(reports)
        if (reportsBadge) next.reports = reportsBadge
        return next
      })
    })
    return () => { cancelled = true }
  }, [enabled, reportsEnabled, nonce, instanceUrl])

  return badges
}
