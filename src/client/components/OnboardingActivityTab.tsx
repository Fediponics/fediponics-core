import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api.ts'
import { useDebounce } from '../lib/useDebounce.ts'
import { DelayBadge, ConditionsBadge, LanguageBadge, QueueProgressBadge, type QueueEntryStatus } from '../lib/onboardingBadges.tsx'
import type { ConditionMatch, OnboardingCondition } from '../../shared/onboarding-conditions.ts'
import { formatDateTime } from '../lib/formatDate.ts'

interface QueueEntry {
  id: number
  account_id: string
  account_username: string
  account_created_at: number
  discovered_via: 'webhook' | 'reconciliation'
  // Send progress — computed server-side from enabled posts + claimed sends,
  // not stored on the row itself (see computeQueueProgress in onboarding-routes.ts).
  total_posts: number
  sent_count: number
  status: QueueEntryStatus
  next_due_at: number | null
  // Why the last tick held off on this account (unmet condition, unconfirmed
  // email, quiet hours, …). Null when nothing was withheld / not yet evaluated.
  last_skip_reason: string | null
}

interface SendEntry {
  id: number
  account_id: string
  account_username: string | null
  status_id: string
  posted_at: number
  status_url: string | null
  // A snapshot of the post's config as it was at send time (see
  // claimOnboardingSend server-side) — not the post's current config, which
  // may have changed (or the post may have been deleted) since.
  delay_minutes: number | null
  condition_match: ConditionMatch | null
  conditions: OnboardingCondition[]
  target_locale: string | null
  excluded_locales: string[]
}

// Separate page sizes/state per section (not shared) — Pending's contents
// are far more volatile (completion sweep, manual removal, GC all remove
// rows independently of user activity) than Recently Sent's, which is
// effectively append-only until its own slower 6-month GC.
const PENDING_PAGE_SIZE = 50
const SENT_PAGE_SIZE = 50

function formatWhen(unixSeconds: number): string {
  return formatDateTime(new Date(unixSeconds * 1000))
}

function DiscoveredViaBadge({ via }: { via: QueueEntry['discovered_via'] }) {
  return via === 'webhook' ? (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700">webhook</span>
  ) : (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-600">reconciliation</span>
  )
}

function PendingSection() {
  const [entries, setEntries] = useState<QueueEntry[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  // Captured alongside entries at fetch time, not read live during render
  // (Date.now() is impure and React flags calling it directly in the render
  // body) — the progress badges are a snapshot of "as of this fetch" anyway,
  // same as the entries themselves.
  const [now, setNow] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [removingId, setRemovingId] = useState<number | null>(null)
  const [onboardingId, setOnboardingId] = useState<number | null>(null)
  const [dismissingPage, setDismissingPage] = useState(false)
  // Bumped on every fetchQueue call so a response can tell whether a newer
  // request has since been kicked off (e.g. two rapid pagination clicks) and,
  // if so, discard itself instead of overwriting the UI with stale data.
  const requestIdRef = useRef(0)

  const fetchQueue = useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await apiFetch(`/api/onboarding/queue?limit=${PENDING_PAGE_SIZE}&offset=${offset}`)
      if (!res.ok) throw res.statusText
      const d = await res.json() as { entries: QueueEntry[]; total: number }
      if (requestId !== requestIdRef.current) return
      setEntries(d.entries)
      setTotal(d.total)
      setNow(Math.floor(Date.now() / 1000))
    } catch (e) {
      if (requestId !== requestIdRef.current) return
      setError(String(e))
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [offset])

  useEffect(() => { fetchQueue() }, [fetchQueue])

  const remove = async (entry: QueueEntry) => {
    if (!confirm(`Remove @${entry.account_username || entry.account_id} from the pending list? This won't undo anything already sent.`)) return
    setRemovingId(entry.id)
    const res = await apiFetch(`/api/onboarding/queue/${entry.id}`, { method: 'DELETE' })
    if (res.ok) {
      // Removing the only entry on a page beyond the first would otherwise
      // fetch an out-of-range offset and show a false "no signups" empty
      // state with no control left to get back to page 1 — step back a page
      // instead. Changing offset re-triggers fetchQueue via the effect above.
      if (entries.length === 1 && offset > 0) {
        setOffset(o => Math.max(0, o - PENDING_PAGE_SIZE))
      } else {
        await fetchQueue()
      }
    } else {
      setError(`Failed to remove @${entry.account_username || entry.account_id}: ${res.statusText}`)
    }
    setRemovingId(null)
  }

  const onboardNow = async (entry: QueueEntry) => {
    setError(null)
    setOnboardingId(entry.id)
    const res = await apiFetch(`/api/onboarding/queue/${entry.id}/onboard-now`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    })
    const body = await res.json().catch(() => ({})) as { sent?: number; skip_reason?: string | null; error?: string }
    if (res.ok) {
      // A 200 with sent:0 means the account was held (conditions/language/quiet hours),
      // not that the click failed. Surface the reason so the button never looks broken.
      if ((body.sent ?? 0) === 0) {
        setError(`Nothing sent for @${entry.account_username || entry.account_id}: ${body.skip_reason ?? 'no posts were due'}`)
      }
      await fetchQueue()
    } else {
      setError(`Couldn't onboard @${entry.account_username || entry.account_id}: ${body.error ?? res.statusText}`)
    }
    setOnboardingId(null)
  }

  const dismissPage = async () => {
    if (entries.length === 0) return
    if (!confirm(`Dismiss all ${entries.length} signups on this page from the pending list? This won't undo anything already sent.`)) return
    setDismissingPage(true)
    setError(null)
    const res = await apiFetch('/api/onboarding/queue/bulk-delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: entries.map(e => e.id) }),
    })
    if (res.ok) {
      setOffset(0)
      await fetchQueue()
    } else {
      setError(`Failed to dismiss signups: ${res.statusText}`)
    }
    setDismissingPage(false)
  }

  const totalPages = Math.ceil(total / PENDING_PAGE_SIZE)
  const currentPage = Math.floor(offset / PENDING_PAGE_SIZE) + 1

  return (
    <div>
      <div className="flex items-baseline gap-2 mb-1">
        <h2 className="text-lg font-bold text-gray-900">Pending</h2>
        {total > 0 && <span className="text-xs text-gray-400">{total.toLocaleString()} signups</span>}
        {entries.length > 0 && (
          <button
            onClick={dismissPage}
            disabled={dismissingPage}
            className="ml-auto px-2 py-0.5 text-xs text-red-600 hover:bg-red-50 rounded disabled:opacity-50"
          >
            {dismissingPage ? 'Dismissing…' : 'Dismiss all on page'}
          </button>
        )}
      </div>
      <p className="text-sm text-gray-500 mb-4">New accounts discovered so far, each re-checked against your onboarding posts' delays and conditions on every tick.</p>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700 mb-4">{error}</div>
      )}

      {loading ? (
        <div className="text-center py-10 text-gray-400 text-sm">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-6 text-center text-sm text-gray-500">
          No signups discovered yet.
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50 text-xs text-gray-500 font-medium">
                  <th className="px-4 py-2.5 text-left">Username</th>
                  <th className="px-4 py-2.5 text-left">Signed up</th>
                  <th className="px-4 py-2.5 text-left">Progress</th>
                  <th className="px-4 py-2.5 text-left hidden sm:table-cell">Discovered via</th>
                  <th className="px-4 py-2.5 text-right"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {entries.map(entry => (
                  <tr key={entry.id}>
                    <td className="px-4 py-2.5">
                      <span className="text-gray-700 font-mono text-xs">@{entry.account_username || entry.account_id}</span>
                    </td>
                    <td className="px-4 py-2.5 text-gray-500 whitespace-nowrap text-xs">{formatWhen(entry.account_created_at)}</td>
                    <td className="px-4 py-2.5">
                      <QueueProgressBadge
                        totalPosts={entry.total_posts} sentCount={entry.sent_count}
                        status={entry.status} nextDueAt={entry.next_due_at} now={now}
                      />
                      {entry.last_skip_reason && (
                        <p className="mt-1 text-xs text-amber-700">{entry.last_skip_reason}</p>
                      )}
                    </td>
                    <td className="px-4 py-2.5 hidden sm:table-cell">
                      <DiscoveredViaBadge via={entry.discovered_via} />
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <button
                        onClick={() => onboardNow(entry)}
                        disabled={onboardingId === entry.id}
                        className="px-2 py-0.5 text-xs text-blue-600 hover:bg-blue-50 rounded disabled:opacity-50"
                        title="Send this account's eligible posts now, ignoring the delay schedule"
                      >
                        {onboardingId === entry.id ? 'Sending…' : 'Onboard now'}
                      </button>
                      <button
                        onClick={() => remove(entry)}
                        disabled={removingId === entry.id}
                        className="px-2 py-0.5 text-xs text-red-600 hover:bg-red-50 rounded disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="border-t border-gray-100 px-4 py-3 flex items-center justify-between">
              <span className="text-xs text-gray-400">Page {currentPage} of {totalPages}</span>
              <div className="flex gap-2">
                {offset > 0 && (
                  <button onClick={() => setOffset(0)} className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50">« First</button>
                )}
                <button
                  onClick={() => setOffset(o => Math.max(0, o - PENDING_PAGE_SIZE))}
                  disabled={offset === 0}
                  className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Previous
                </button>
                <button
                  onClick={() => setOffset(o => o + PENDING_PAGE_SIZE)}
                  disabled={offset + PENDING_PAGE_SIZE >= total}
                  className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function SentSection() {
  const [entries, setEntries] = useState<SendEntry[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [usernameSearch, setUsernameSearch] = useState('')
  const debouncedUsernameSearch = useDebounce(usernameSearch, 300)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Same stale-response guard as PendingSection's fetchQueue — rapid
  // pagination clicks can otherwise let an out-of-order response overwrite
  // newer state with an older page's data.
  const requestIdRef = useRef(0)
  // A new search term invalidates whatever page we were on. Tracked here
  // (rather than in a separate effect that just calls setOffset) so a
  // search change and a page change can be told apart within the same
  // effect run — otherwise resetting offset from a second effect fires a
  // fetch at the stale offset before firing again at 0.
  const prevSearchRef = useRef(debouncedUsernameSearch)

  useEffect(() => {
    const searchChanged = prevSearchRef.current !== debouncedUsernameSearch
    prevSearchRef.current = debouncedUsernameSearch
    if (searchChanged && offset !== 0) { setOffset(0); return }

    const requestId = ++requestIdRef.current
    setLoading(true)
    setError(null)
    const params = new URLSearchParams({ limit: String(SENT_PAGE_SIZE), offset: String(offset) })
    if (debouncedUsernameSearch) params.set('username', debouncedUsernameSearch)
    apiFetch(`/api/onboarding/sends?${params}`)
      .then(r => r.ok ? r.json() : Promise.reject(r.statusText))
      .then(d => {
        if (requestId !== requestIdRef.current) return
        setEntries(d.entries); setTotal(d.total)
      })
      .catch(e => { if (requestId === requestIdRef.current) setError(String(e)) })
      .finally(() => { if (requestId === requestIdRef.current) setLoading(false) })
  }, [offset, debouncedUsernameSearch])

  const totalPages = Math.ceil(total / SENT_PAGE_SIZE)
  const currentPage = Math.floor(offset / SENT_PAGE_SIZE) + 1

  return (
    <div>
      <div className="flex items-baseline gap-2 mb-1">
        <h2 className="text-lg font-bold text-gray-900">Recently sent</h2>
        {total > 0 && <span className="text-xs text-gray-400">{total.toLocaleString()} sent</span>}
      </div>
      <p className="text-sm text-gray-500 mb-4">
        Onboarding posts that have actually gone out, most recent first. Entries older than 6 months are automatically removed.
      </p>

      <input
        type="search"
        value={usernameSearch}
        onChange={e => setUsernameSearch(e.target.value)}
        placeholder="Filter by username…"
        aria-label="Filter recently sent by username"
        className="w-full mb-4 px-2.5 py-1.5 border border-gray-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-indigo-400"
      />

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700 mb-4">{error}</div>
      )}

      {loading ? (
        <div className="text-center py-10 text-gray-400 text-sm">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-6 text-center text-sm text-gray-500">
          {debouncedUsernameSearch ? `No sends match "${debouncedUsernameSearch}".` : 'No onboarding posts have been sent yet.'}
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50 text-xs text-gray-500 font-medium">
                  <th className="px-4 py-2.5 text-left">When</th>
                  <th className="px-4 py-2.5 text-left">Username</th>
                  <th className="px-4 py-2.5 text-left">Post</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {entries.map(entry => (
                  <tr key={entry.id}>
                    <td className="px-4 py-2.5 text-gray-500 whitespace-nowrap text-xs">{formatWhen(entry.posted_at)}</td>
                    <td className="px-4 py-2.5">
                      <span className="text-gray-700 font-mono text-xs">@{entry.account_username || entry.account_id}</span>
                    </td>
                    <td className="px-4 py-2.5 text-xs">
                      {entry.status_url ? (
                        <a href={entry.status_url} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">
                          View post ↗
                        </a>
                      ) : (
                        <span className="text-gray-400">no link available</span>
                      )}
                      {entry.delay_minutes != null && (
                        <div className="flex items-center gap-1.5 flex-wrap mt-1">
                          <DelayBadge minutes={entry.delay_minutes} />
                          <LanguageBadge targetLocale={entry.target_locale} excludedLocales={entry.excluded_locales} />
                          <ConditionsBadge conditions={entry.conditions} match={entry.condition_match ?? 'all'} />
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="border-t border-gray-100 px-4 py-3 flex items-center justify-between">
              <span className="text-xs text-gray-400">Page {currentPage} of {totalPages}</span>
              <div className="flex gap-2">
                {offset > 0 && (
                  <button onClick={() => setOffset(0)} className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50">« First</button>
                )}
                <button
                  onClick={() => setOffset(o => Math.max(0, o - SENT_PAGE_SIZE))}
                  disabled={offset === 0}
                  className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Previous
                </button>
                <button
                  onClick={() => setOffset(o => o + SENT_PAGE_SIZE)}
                  disabled={offset + SENT_PAGE_SIZE >= total}
                  className="px-3 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function OnboardingActivityTab() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-bold text-gray-900 mb-1">Onboarding Activity</h1>
        <p className="text-sm text-gray-500">Read-only view of signup discovery and send history; configure posts under the Onboarding tab.</p>
      </div>
      <PendingSection />
      <SentSection />
    </div>
  )
}
