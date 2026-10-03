import { useCallback, useEffect, useState } from 'react'
import { apiFetch, parseApiError, friendlyApiError } from '../lib/api.ts'
import { timeAgo as formatTimeAgo } from '../lib/timeAgo.ts'
import { tokenHasScope } from '../../shared/scope.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'
import { Toggle } from './scanner/ScoringPrimitives.tsx'
import { TokenPinSection, type TokenPinInfo } from './TokenPinSection.tsx'
import { useAuthState } from '../lib/useAuthState.ts'

interface IftasList {
  id: string
  name: string
  description: string
  docs_url: string
  enabled: boolean
  auto_apply: boolean
  entry_count: number
  last_fetched_at: number | null
  last_error: string | null
}

type ActionKind = 'new' | 'retraction'
type ActionStatus = 'pending' | 'applied' | 'dismissed'

interface IftasDomainAction {
  id: string
  list_ids: string[]
  domain: string
  kind: ActionKind
  status: ActionStatus
  suggested_severity: string | null
  suggested_public_comment: string | null
  applied_severity: string | null
  applied_public_comment: string | null
  adopted_existing: boolean
  conflict_note: string | null
  last_error: string | null
  created_at: number
  resolved_at: number | null
  resolved_by: string | null
}

const SEVERITY_LABELS: Record<string, { label: string; color: string }> = {
  suspend: { label: 'Suspend', color: 'bg-red-100 text-red-700' },
  silence: { label: 'Silence', color: 'bg-orange-100 text-orange-700' },
  noop: { label: 'No action', color: 'bg-gray-100 text-gray-600' },
}

function SeverityBadge({ severity }: { severity: string | null }) {
  if (!severity) return null
  const sev = SEVERITY_LABELS[severity] ?? { label: severity, color: 'bg-gray-100 text-gray-600' }
  return <span className={`text-xs px-2 py-0.5 rounded-full ${sev.color}`}>{sev.label}</span>
}

function timeAgo(unixSeconds: number | null): string {
  if (!unixSeconds) return 'Never'
  if (Math.floor(Date.now() / 1000) - unixSeconds < 60) return 'Just now'
  return formatTimeAgo(unixSeconds)
}

function SubscriptionsSection() {
  const [lists, setLists] = useState<IftasList[] | null>(null)
  const [rateLimitedAt, setRateLimitedAt] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState<string | null>(null)

  // IFTAS's own pinned token, independent of the bot scanner's. Determines
  // which Mastodon account the automatic sync (and the rate-limit budget it
  // shares) uses; see getIftasEffectiveToken on the server.
  const [tokenInfo, setTokenInfo] = useState<TokenPinInfo | null>(null)
  const [tokenSaving, setTokenSaving] = useState(false)
  const [tokenSectionOpen, setTokenSectionOpen] = useState(false)

  const fetchTokenInfo = useCallback(async () => {
    const res = await apiFetch('/api/iftas/token')
    if (res.ok) setTokenInfo(await res.json())
  }, [])

  const setPreferredToken = async (tokenId: string | null) => {
    setTokenSaving(true)
    try {
      const res = await apiFetch('/api/iftas/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token_id: tokenId }),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
      setTokenInfo(await res.json())
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to update the pinned token'))
    } finally {
      setTokenSaving(false)
    }
  }

  const load = async () => {
    try {
      const res = await apiFetch('/api/iftas/subscriptions')
      if (!res.ok) throw new Error(await parseApiError(res))
      const { lists: data, rate_limited_at } = await res.json()
      setLists(data)
      setRateLimitedAt(rate_limited_at)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load IFTAS lists')
    }
  }

  useEffect(() => { load(); fetchTokenInfo() }, [fetchTokenInfo])

  const currentToken = tokenInfo?.current_token_id != null
    ? tokenInfo.available.find((t) => t.id === tokenInfo.current_token_id) ?? null
    : null
  const currentHasAdminWrite = currentToken ? tokenHasScope(currentToken.scope, 'admin:write') : null

  const updateSubscription = async (listId: string, patch: { enabled?: boolean; auto_apply?: boolean }) => {
    const current = lists?.find((l) => l.id === listId)
    if (!current) return
    const enabled = patch.enabled ?? current.enabled
    const autoApply = (patch.auto_apply ?? current.auto_apply) && enabled
    setLists((prev) => prev?.map((l) => (l.id === listId ? { ...l, enabled, auto_apply: autoApply } : l)) ?? null)
    try {
      const res = await apiFetch(`/api/iftas/subscriptions/${listId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, auto_apply: autoApply }),
      })
      if (!res.ok) throw new Error(await parseApiError(res))
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to update subscription'))
      await load()
    }
  }

  const checkNow = async (listId: string) => {
    setRefreshing(listId)
    try {
      const res = await apiFetch(`/api/iftas/refresh/${listId}`, { method: 'POST' })
      if (!res.ok) throw new Error(await parseApiError(res))
      await load()
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to refresh list'))
    } finally {
      setRefreshing(null)
    }
  }

  if (error) return <ApiErrorMessage error={error} />
  if (!lists) return <div className="text-center py-12 text-gray-400">Loading IFTAS lists...</div>

  return (
    <div className="space-y-2">
      <div className="bg-indigo-50 border border-indigo-100 rounded-xl px-4 py-3 mb-3">
        <p className="text-xs text-gray-700 leading-relaxed">
          <span className="font-semibold text-gray-900">IFTAS</span> is an independent trust &amp; safety
          organization for the fediverse. It maintains denylists of domains known for spam, harassment, or
          bad-faith federation, reviewed and vetted by IFTAS so you don't have to independently discover and
          research every bad actor yourself. Subscribing pulls in that shared, continuously updated feed:
          new domains land in the Review Queue below for your approval unless you turn on auto-apply, and
          anything you've already blocked or allowed manually here always wins over an IFTAS suggestion.
        </p>
        <a
          href="https://about.iftas.org/library/denylist-resources/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-indigo-600 hover:underline mt-1.5 inline-block"
        >
          Learn more about IFTAS →
        </a>
      </div>

      {tokenInfo && (
        <div className="mb-3">
          <TokenPinSection
            label="Applies as"
            tokenInfo={tokenInfo}
            tokenSaving={tokenSaving}
            onSetPreferred={setPreferredToken}
            open={tokenSectionOpen}
            onOpenChange={setTokenSectionOpen}
            readOnlyNote="Read-only tokens can't apply or remove blocks and aren't selectable here."
            helpContent={
              <p>
                Automatic syncing (backfills, auto-apply, retractions) uses this account's Mastodon
                API rate limit. Pin a dedicated admin account to keep that budget separate from your
                own interactive session or the bot scanner's.
              </p>
            }
          />
          {currentHasAdminWrite === false && (
            <p className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-md px-2 py-1.5 mt-1.5">
              @{currentToken?.username ?? 'This token'} doesn't have the <span className="font-mono">admin:write</span> scope,
              so auto-apply and manual approvals will fail until you pin a different account.
            </p>
          )}
        </div>
      )}

      {rateLimitedAt && (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-md px-2 py-1.5 mb-2">
          Paused {timeAgo(rateLimitedAt)}: hit Mastodon's API rate limit while syncing. Resuming
          automatically within the next 30 minutes, no action needed.
        </p>
      )}

      {lists.map((list) => (
        <div key={list.id} className="bg-white border border-gray-200 rounded-xl px-4 py-3 flex items-start gap-4">
          <Toggle
            on={list.enabled}
            onToggle={() => updateSubscription(list.id, { enabled: !list.enabled })}
            disabled={currentHasAdminWrite === false}
            title={currentHasAdminWrite === false ? "Unavailable: the pinned token above doesn't have the admin:write scope." : undefined}
            aria-label={`${list.name} subscription`}
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold text-sm text-gray-900">{list.name}</span>
              <span className="text-xs text-gray-400">{list.entry_count} domains</span>
              <span className="text-xs text-gray-400">· refreshed {timeAgo(list.last_fetched_at)}</span>
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              {list.description}{' '}
              <a
                href={list.docs_url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-indigo-600 hover:underline whitespace-nowrap"
              >
                What's on this list? ↗
              </a>
            </p>
            {list.last_error && <p className="text-xs text-red-600 mt-0.5">Last refresh failed: {list.last_error}</p>}
            <label
              className={`flex items-center gap-2 text-xs mt-2 ${list.enabled && currentHasAdminWrite !== false ? 'text-gray-600 cursor-pointer' : 'text-gray-300 cursor-not-allowed'}`}
              title={currentHasAdminWrite === false ? "Auto-apply is unavailable: the pinned token above doesn't have the admin:write scope." : undefined}
            >
              <input
                type="checkbox"
                checked={list.auto_apply}
                disabled={!list.enabled || currentHasAdminWrite === false}
                onChange={(e) => updateSubscription(list.id, { auto_apply: e.target.checked })}
              />
              Auto-apply new entries (skip the review queue)
            </label>
          </div>
          <button
            onClick={() => checkNow(list.id)}
            disabled={refreshing === list.id}
            className="px-2.5 py-1 bg-gray-50 text-gray-600 text-xs rounded-lg hover:bg-gray-100 disabled:opacity-50 shrink-0"
          >
            {refreshing === list.id ? 'Checking...' : 'Check now'}
          </button>
        </div>
      ))}
    </div>
  )
}

type QueueView = 'pending' | 'dismissed'

function ReviewQueueSection({ onTotalChange, onPendingCountDelta }: { onTotalChange: (total: number) => void; onPendingCountDelta: (delta: number) => void }) {
  const [view, setView] = useState<QueueView>('pending')
  const [actions, setActions] = useState<IftasDomainAction[] | null>(null)
  const [total, setTotal] = useState(0)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  // Approve/remove-block make the Mastodon write with *this* session's own
  // token (not the pinned "Applies as" one from SubscriptionsSection — see
  // requireWriteScope on the server), so they need their own read of the
  // session's scope rather than reusing currentHasAdminWrite from there.
  const { auth } = useAuthState()
  const sessionHasAdminWrite = auth ? tokenHasScope(auth.scope, 'admin:write') : null

  const load = useCallback(async (forView: QueueView) => {
    setActions(null)
    setError('')
    try {
      const res = await apiFetch(`/api/iftas/queue?status=${forView}`)
      if (!res.ok) throw new Error(await parseApiError(res))
      const { actions: data, total: totalCount } = await res.json()
      setActions(data)
      setTotal(totalCount)
      if (forView === 'pending') onTotalChange(totalCount)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load review queue')
    }
  }, [onTotalChange])

  useEffect(() => { load(view) }, [view, load])

  const resolve = async (action: IftasDomainAction, endpoint: 'approve' | 'dismiss' | 'remove-block' | 'reopen') => {
    setBusyId(action.id)
    try {
      const res = await apiFetch(`/api/iftas/queue/${action.id}/${endpoint}`, { method: 'POST' })
      if (!res.ok) throw new Error(await parseApiError(res))
      setActions((prev) => prev?.filter((a) => a.id !== action.id) ?? null)
      setTotal((prev) => prev - 1)
      // Reopening (only reachable from the Dismissed view) creates a new
      // pending item, so the pending count needs a delta, not the mirror
      // of this view's own (dismissed) total — the badge fed by absolute
      // onTotalChange calls only ever happens from the pending view's own load.
      if (endpoint === 'reopen') onPendingCountDelta(1)
      else if (view === 'pending') onPendingCountDelta(-1)
    } catch (err) {
      alert(friendlyApiError(err instanceof Error ? err.message : 'Failed to update this item'))
    } finally {
      setBusyId(null)
    }
  }

  const intro = view === 'pending' ? (
    <p className="text-xs text-gray-500 mb-3 leading-relaxed">
      Domains your subscribed IFTAS lists suggest acting on land here for your review, unless you've
      turned on auto-apply for that list. A <span className="font-medium text-gray-600">New</span> entry
      is a domain IFTAS recommends blocking: approve it to apply the block immediately, or dismiss it
      to ignore the suggestion. A <span className="font-medium text-gray-600">No longer listed</span> entry
      means IFTAS dropped a domain you're currently blocking because of it: remove the block if you
      agree, or keep it if you'd rather stay cautious. Either way, a block or allow you've already set
      here always wins over an IFTAS suggestion.
    </p>
  ) : (
    <p className="text-xs text-gray-500 mb-3 leading-relaxed">
      Domains you've dismissed here. Dismissing is otherwise permanent: IFTAS won't re-suggest a domain
      you've already dismissed, even if it stays on the list or its severity changes later. Re-open one
      if you've changed your mind.
    </p>
  )

  const emptyMessage = view === 'pending' ? 'Nothing to review right now.' : 'No dismissed domains.'

  return (
    <div className="space-y-2">
      <div className="flex gap-1 mb-1 bg-gray-100 rounded-lg p-0.5 w-fit">
        {(['pending', 'dismissed'] as QueueView[]).map((v) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={`px-3 py-1 text-xs rounded-md font-medium transition-colors ${view === v ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-700'}`}
          >
            {v === 'pending' ? 'Pending' : 'Dismissed'}
          </button>
        ))}
      </div>

      {intro}

      {view === 'pending' && sessionHasAdminWrite === false && (
        <p className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-md px-2 py-1.5 mb-3">
          Your Mastodon token doesn't have the <span className="font-mono">admin:write</span> scope, so
          Approve &amp; Block and Remove Block are unavailable until you re-authenticate with write access.
        </p>
      )}

      {error && <ApiErrorMessage error={error} />}
      {!error && !actions && <div className="text-center py-12 text-gray-400">Loading{view === 'dismissed' ? ' dismissed domains' : ' review queue'}...</div>}
      {!error && actions && actions.length === 0 && (
        <div className="text-center py-12 text-gray-400">{emptyMessage}</div>
      )}

      {!error && actions && actions.length > 0 && (
        <>
          {total > actions.length && (
            <p className="text-xs text-gray-400 mb-2">
              Showing the first {actions.length} of {total}, resolve some to see more.
            </p>
          )}
          {actions.map((action) => (
            <div key={action.id} className="bg-white border border-gray-200 rounded-xl px-4 py-3 flex items-center gap-4">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-semibold text-sm text-gray-900">{action.domain}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${action.kind === 'retraction' ? 'bg-blue-100 text-blue-700' : 'bg-indigo-100 text-indigo-700'}`}>
                    {action.kind === 'retraction' ? 'No longer listed' : 'New'}
                  </span>
                  <SeverityBadge severity={action.suggested_severity} />
                  <span className="text-xs text-gray-400">from {action.list_ids.join(', ')}</span>
                </div>
                {action.suggested_public_comment && <p className="text-xs text-gray-400 mt-0.5">{action.suggested_public_comment}</p>}
                {action.conflict_note && <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-md px-2 py-1 mt-1 inline-block">{action.conflict_note}</p>}
                {action.last_error && <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-md px-2 py-1 mt-1 inline-block">Auto-apply failed: {action.last_error}</p>}
              </div>
              <div className="flex gap-2 shrink-0">
                {view === 'dismissed' ? (
                  <button onClick={() => resolve(action, 'reopen')} disabled={busyId === action.id} className="px-2.5 py-1 bg-indigo-50 text-indigo-700 text-xs rounded-lg hover:bg-indigo-100 disabled:opacity-50">
                    Re-open
                  </button>
                ) : action.kind === 'new' ? (
                  <>
                    <button
                      onClick={() => resolve(action, 'approve')}
                      disabled={busyId === action.id || sessionHasAdminWrite === false}
                      title={sessionHasAdminWrite === false ? "Your Mastodon token doesn't have the admin:write scope, so applying a block would fail." : undefined}
                      className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100 disabled:opacity-50"
                    >
                      Approve & Block
                    </button>
                    <button onClick={() => resolve(action, 'dismiss')} disabled={busyId === action.id} className="px-2.5 py-1 bg-gray-50 text-gray-600 text-xs rounded-lg hover:bg-gray-100 disabled:opacity-50">
                      Dismiss
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      onClick={() => resolve(action, 'remove-block')}
                      disabled={busyId === action.id || sessionHasAdminWrite === false}
                      title={sessionHasAdminWrite === false ? "Your Mastodon token doesn't have the admin:write scope, so removing a block would fail." : undefined}
                      className="px-2.5 py-1 bg-green-50 text-green-700 text-xs rounded-lg hover:bg-green-100 disabled:opacity-50"
                    >
                      Remove Block
                    </button>
                    <button onClick={() => resolve(action, 'dismiss')} disabled={busyId === action.id} className="px-2.5 py-1 bg-gray-50 text-gray-600 text-xs rounded-lg hover:bg-gray-100 disabled:opacity-50">
                      Keep
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  )
}

function activityLabel(action: IftasDomainAction): { label: string; color: string } {
  if (action.status === 'applied') {
    if (action.kind === 'retraction') return { label: 'Block removed', color: 'bg-green-100 text-green-700' }
    return action.adopted_existing
      ? { label: 'Already blocked', color: 'bg-gray-100 text-gray-600' }
      : { label: 'Blocked', color: 'bg-red-100 text-red-700' }
  }
  return { label: action.kind === 'retraction' ? 'Block kept' : 'Dismissed', color: 'bg-gray-100 text-gray-600' }
}

function ActivitySection() {
  const [actions, setActions] = useState<IftasDomainAction[] | null>(null)
  const [total, setTotal] = useState(0)
  const [windowDays, setWindowDays] = useState(90)
  const [error, setError] = useState('')

  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch('/api/iftas/activity')
        if (!res.ok) throw new Error(await parseApiError(res))
        const { actions: data, total: totalCount, window_days } = await res.json()
        setActions(data)
        setTotal(totalCount)
        setWindowDays(window_days)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load activity')
      }
    })()
  }, [])

  if (error) return <ApiErrorMessage error={error} />
  if (!actions) return <div className="text-center py-12 text-gray-400">Loading activity...</div>

  return (
    <div className="space-y-2">
      <p className="text-xs text-gray-500 mb-3 leading-relaxed">
        Everything your IFTAS subscriptions have changed on this server in the last {windowDays} days:
        blocks applied (automatically or from the review queue), blocks removed after IFTAS dropped a
        domain, and suggestions you dismissed. A domain you'd blocked yourself before IFTAS suggested it
        doesn't show up here; one that got blocked some other way while it was waiting in the queue
        shows as <span className="font-medium text-gray-600">Already blocked</span>.
      </p>

      {actions.length === 0 && (
        <div className="text-center py-12 text-gray-400">No activity in the last {windowDays} days.</div>
      )}

      {total > actions.length && (
        <p className="text-xs text-gray-400 mb-2">Showing the most recent {actions.length} of {total}.</p>
      )}

      {actions.map((action) => {
        const { label, color } = activityLabel(action)
        // What actually landed on the server, which can differ from the suggestion.
        const blocked = action.status === 'applied' && action.kind === 'new' && action.applied_severity != null
        const comment = blocked ? action.applied_public_comment : action.suggested_public_comment
        return (
          <div key={action.id} className="bg-white border border-gray-200 rounded-xl px-4 py-3 flex items-center gap-4">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-mono font-semibold text-sm text-gray-900">{action.domain}</span>
                <span className={`text-xs px-2 py-0.5 rounded-full ${color}`}>{label}</span>
                {action.status === 'applied' && action.kind === 'new' && <SeverityBadge severity={action.applied_severity ?? action.suggested_severity} />}
                <span className="text-xs text-gray-400">from {action.list_ids.join(', ')}</span>
              </div>
              {comment && <p className="text-xs text-gray-400 mt-0.5">{comment}</p>}
            </div>
            <div className="text-xs text-gray-400 text-right shrink-0">
              <div title={action.resolved_at ? new Date(action.resolved_at * 1000).toLocaleString() : undefined}>{timeAgo(action.resolved_at)}</div>
              <div>{action.resolved_by ? `by @${action.resolved_by}` : 'automatic'}</div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

// Shared with FederationTab's collapsed summary so "how many need your
// attention" reads the same way everywhere it shows up.
export function PendingCountBadge({ count }: { count: number }) {
  if (count <= 0) return null
  return (
    <span className="inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1 rounded-full bg-red-500 text-white text-[10px] font-semibold">
      {count}
    </span>
  )
}

type SubTab = 'subscriptions' | 'queue' | 'activity'

export default function IftasDenylistsTab({ livePendingCount }: { livePendingCount?: number } = {}) {
  const [subTab, setSubTab] = useState<SubTab>('subscriptions')
  const [pendingCount, setPendingCount] = useState(0)

  // Fetched here too (ReviewQueueSection reports its own updates via
  // onTotalChange once mounted) so the badge is accurate on the Review
  // Queue tab button even while the Subscriptions tab is the one showing.
  useEffect(() => {
    (async () => {
      const res = await apiFetch('/api/iftas/queue?status=pending')
      if (res.ok) setPendingCount((await res.json()).total)
    })()
  }, [])

  // Live updates for anything that changes the count from outside this exact
  // tab instance (a background tick, another admin, another browser tab) —
  // layered on top of ReviewQueueSection's own onTotalChange/onPendingCountDelta,
  // which already handle this tab's own resolves optimistically. Both set the
  // authoritative total rather than a delta, so there's no double-counting
  // when they land close together.
  //
  // Sourced from the parent's connection (FederationTab's IftasSummaryModule
  // already keeps one open to badge the collapsed summary) rather than
  // opening a third EventSource('/api/scanner/stream') of our own — the
  // component works standalone too (livePendingCount just stays undefined)
  // for callers/tests that render it outside FederationTab.
  useEffect(() => {
    if (livePendingCount !== undefined) setPendingCount(livePendingCount)
  }, [livePendingCount])

  return (
    <div>
      <div className="flex gap-1 mb-6 bg-gray-100 rounded-xl p-1 w-fit">
        {(['subscriptions', 'queue', 'activity'] as SubTab[]).map((t) => (
          <button
            key={t}
            onClick={() => setSubTab(t)}
            className={`flex items-center gap-1.5 px-4 py-1.5 text-sm rounded-lg font-medium transition-colors ${subTab === t ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-700'}`}
          >
            {t === 'subscriptions' ? 'Subscriptions' : t === 'queue' ? 'Review Queue' : 'Activity'}
            {t === 'queue' && <PendingCountBadge count={pendingCount} />}
          </button>
        ))}
      </div>
      {subTab === 'subscriptions' && <SubscriptionsSection />}
      {subTab === 'queue' && (
        <ReviewQueueSection
          onTotalChange={setPendingCount}
          onPendingCountDelta={(delta) => setPendingCount((prev) => Math.max(0, prev + delta))}
        />
      )}
      {subTab === 'activity' && <ActivitySection />}
    </div>
  )
}
