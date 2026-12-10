import { useEffect, useRef, useState } from 'react'
import { apiFetch } from './api.ts'

// Reports have no total in Mastodon's API, so fetch one past the cap and show "10+".
export const REPORTS_BADGE_CAP = 10
// Keeps a big count's badge narrow enough to fit beside the label.
export const COUNT_BADGE_CAP = 99

export function formatCountBadge(count: number, cap = COUNT_BADGE_CAP): string | undefined {
  if (count <= 0) return undefined
  return count > cap ? `${cap}+` : String(count)
}

async function fetchPendingReviewCount(): Promise<number | null> {
  const res = await apiFetch('/api/scanner/scan-results/pending-count', { silent: true })
  if (!res.ok) return null
  const { count } = await res.json() as { count?: number }
  return typeof count === 'number' ? count : null
}

async function fetchTimelineScanReviewCount(): Promise<number | null> {
  const res = await apiFetch('/api/timeline-scan/review-count', { silent: true })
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

const SET_COUNT_EVENT = 'tab-badges:set-count'

export type CountBadgeId = 'timeline_scan'

// While a page has sent a count this recently, the sidebar doesn't fetch its own.
const PAGE_COUNT_FRESH_MS = 30_000

// For a page that already has a badged count: updates that badge alone, without refetching.
export function setTabBadgeCount(id: CountBadgeId, count: number): void {
  window.dispatchEvent(new CustomEvent(SET_COUNT_EVENT, { detail: { id, count } }))
}

const REPORTS_CHANGED_EVENT = 'tab-badges:reports-changed'

// Fires when a recount finds a different set of open reports than the last one.
export function onOpenReportsChanged(listener: () => void): () => void {
  window.addEventListener(REPORTS_CHANGED_EVENT, listener)
  return () => window.removeEventListener(REPORTS_CHANGED_EVENT, listener)
}

// `pulse` counts how often the badge changed since its first count, so the sidebar can animate it.
export interface TabBadge { label: string; pulse: number }

// Sidebar counts for Review Log signups awaiting approval, open Reports and
// Timeline Scan posts awaiting review, keyed by tab id. Refreshed on
// refreshTabBadges(), when the page becomes visible, and every BADGE_POLL_MS,
// or set directly with setTabBadgeCount().
// A failed fetch keeps the last known count, but never across a switch to
// another instance.
export function useTabBadges({ enabled, reportsEnabled, timelineScanEnabled = false, instanceUrl = null }: {
  enabled: boolean
  reportsEnabled: boolean
  timelineScanEnabled?: boolean
  instanceUrl?: string | null
}): Record<string, TabBadge> {
  const [badges, setBadges] = useState<Record<string, TabBadge>>({})
  const [refresh, setRefresh] = useState({ n: 0, quiet: false })
  const countedFor = useRef(instanceUrl)
  // Last successful fetch result per tab, to tell real changes from first counts.
  const fingerprints = useRef<Record<string, string>>({})
  // When a page last sent the Timeline Scan count with setTabBadgeCount().
  const pageCountAt = useRef(0)

  useEffect(() => {
    if (!enabled) return
    const bump = (quiet = false) => setRefresh(r => ({ n: r.n + 1, quiet }))
    const onRefresh = (e: Event) => bump((e as CustomEvent<{ quiet?: boolean }>).detail?.quiet === true)
    const onVisible = () => { if (!document.hidden) bump() }
    const onSetCount = (e: Event) => {
      const { id, count } = (e as CustomEvent<{ id: CountBadgeId; count: number }>).detail
      if (!timelineScanEnabled) return
      pageCountAt.current = Date.now()
      const prevFingerprint = fingerprints.current[id]
      const changed = prevFingerprint !== undefined && prevFingerprint !== String(count)
      fingerprints.current[id] = String(count)
      setBadges((prev) => {
        const { [id]: old, ...next } = prev
        const label = formatCountBadge(count)
        return label ? { ...next, [id]: { label, pulse: (old?.pulse ?? 0) + (changed ? 1 : 0) } } : next
      })
    }
    const timer = setInterval(onVisible, BADGE_POLL_MS)
    window.addEventListener(REFRESH_EVENT, onRefresh)
    window.addEventListener(SET_COUNT_EVENT, onSetCount)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      window.removeEventListener(REFRESH_EVENT, onRefresh)
      window.removeEventListener(SET_COUNT_EVENT, onSetCount)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, timelineScanEnabled])

  useEffect(() => {
    if (!enabled) { fingerprints.current = {}; setBadges({}); return }
    if (countedFor.current !== instanceUrl) {
      countedFor.current = instanceUrl
      fingerprints.current = {}
      pageCountAt.current = 0
      setBadges({})
    }
    let cancelled = false
    const startedAt = Date.now()
    const fetchTimelineScan = timelineScanEnabled && startedAt - pageCountAt.current >= PAGE_COUNT_FRESH_MS
    const settle = <T,>(p: Promise<T | null>) => p.catch((err) => {
      console.warn('useTabBadges: count fetch failed', err)
      return null
    })
    void Promise.all([
      settle(fetchPendingReviewCount()),
      reportsEnabled ? settle(fetchOpenReportIds()) : Promise.resolve(null),
      fetchTimelineScan ? settle(fetchTimelineScanReviewCount()) : Promise.resolve(null),
    ]).then(([reviewLog, reportIds, fetchedTimelineScan]) => {
      if (cancelled) return
      // A page count sent while this fetch was in flight is newer, so keep it.
      const timelineScan = pageCountAt.current >= startedAt ? null : fetchedTimelineScan
      const changed = new Set<string>()
      const note = (id: string, fingerprint: string | null) => {
        if (fingerprint == null) return
        const prev = fingerprints.current[id]
        if (prev !== undefined && prev !== fingerprint) changed.add(id)
        fingerprints.current[id] = fingerprint
      }
      note('review_log', reviewLog == null ? null : String(reviewLog))
      note('reports', reportIds == null ? null : reportIds.join(','))
      note('timeline_scan', timelineScan == null ? null : String(timelineScan))
      if (changed.has('reports') && !refresh.quiet) window.dispatchEvent(new Event(REPORTS_CHANGED_EVENT))
      setBadges((prev) => {
        const next: Record<string, TabBadge> = {}
        const put = (id: string, label: string | undefined) => {
          if (label) next[id] = { label, pulse: (prev[id]?.pulse ?? 0) + (changed.has(id) ? 1 : 0) }
        }
        put('review_log', reviewLog == null ? prev.review_log?.label : formatCountBadge(reviewLog))
        put('reports', !reportsEnabled ? undefined : reportIds == null ? prev.reports?.label : formatCountBadge(reportIds.length, REPORTS_BADGE_CAP))
        put('timeline_scan', !timelineScanEnabled ? undefined : timelineScan == null ? prev.timeline_scan?.label : formatCountBadge(timelineScan))
        return next
      })
    })
    return () => { cancelled = true }
  }, [enabled, reportsEnabled, timelineScanEnabled, refresh, instanceUrl])

  return badges
}
