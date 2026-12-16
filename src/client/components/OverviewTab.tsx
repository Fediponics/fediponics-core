import { useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { apiFetch } from '../lib/api.ts'
import { timeAgo } from '../lib/timeAgo.ts'
import { ActionBadge, ScoreBadge } from './scanner/Badges.tsx'
import {
  byUrgency, type AttentionItem, type OverviewOnboarding, type OverviewReports, type OverviewReportsResponse, type OverviewScanner,
  type OverviewSummary, type OverviewTimelineScan,
} from '../../shared/overview.ts'

// Accepts unix seconds or an ISO string.
function agoOrNever(value: string | number | null | undefined): string {
  if (value == null) return 'Never'
  const seconds = typeof value === 'number' ? value : Date.parse(value) / 1000
  return isNaN(seconds) ? 'Never' : timeAgo(seconds)
}

function nextRunIn(lastRunAt: string | null, intervalMinutes: number): string {
  if (!lastRunAt) return 'soon'
  const nextMs = new Date(lastRunAt).getTime() + intervalMinutes * 60_000
  const diffMs = nextMs - Date.now()
  if (diffMs <= 0) return 'soon'
  const diffMin = Math.ceil(diffMs / 60_000)
  if (diffMin < 60) return `in ${diffMin}m`
  return `in ${Math.floor(diffMin / 60)}h ${diffMin % 60}m`
}

const count = (n: number) => n.toLocaleString()

// The last summary and reports per instance, shown at once on a return visit while they refresh.
const lastSummary = new Map<string, OverviewSummary>()
const lastReports = new Map<string, OverviewReports>()

// Reports come from Mastodon, so they load separately. 'unavailable': the plan
// or the viewer's Mastodon role doesn't cover them, so the card is left out.
type ReportsState = OverviewReports | 'loading' | 'unavailable' | 'error'

// A number and what it counts, inline: "1,234 checked". `minor` for a breakdown of the stat before it.
function Stat({ value, label, minor }: { value: number; label: string; minor?: boolean }) {
  const number = value === 0 ? 'text-gray-300' : minor ? 'text-gray-600' : 'text-gray-900'
  return (
    <span className="whitespace-nowrap">
      <span className={`tabular-nums font-semibold ${minor ? 'text-xs' : 'text-sm'} ${number}`}>{count(value)}</span>{' '}
      <span className={`text-xs ${minor ? 'text-gray-400' : 'text-gray-500'}`}>{label}</span>
    </span>
  )
}

// One feature's line in "This week": its name, its numbers, and a link.
function WeekRow({ title, to, children }: { title: string; to: string; children: ReactNode }) {
  return (
    <li className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-x-4 gap-y-1">
      <p className="text-xs font-medium text-gray-500 sm:w-28 shrink-0">{title}</p>
      <div className="flex-1 min-w-0 flex flex-wrap items-baseline gap-x-4 gap-y-1">{children}</div>
      <Link to={to} className="text-xs text-indigo-600 hover:underline shrink-0 hidden sm:inline">Open →</Link>
    </li>
  )
}

function WelcomeBadge({ welcome, note }: { welcome: 'welcomed' | 'waiting' | null; note: string | null }) {
  if (welcome === 'welcomed') return <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-green-50 text-green-700">Welcomed</span>
  if (welcome === 'waiting') {
    return (
      <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-gray-100 text-gray-500" title={note ? `Held back: ${note}` : undefined}>
        Welcome queued
      </span>
    )
  }
  return null
}

type Tone = 'green' | 'blue' | 'amber' | 'red' | 'gray'
const DOT: Record<Tone, string> = {
  green: 'bg-green-500', blue: 'bg-blue-500', amber: 'bg-amber-500', red: 'bg-red-500', gray: 'bg-gray-300',
}
const LABEL: Record<Tone, string> = {
  green: 'text-green-600', blue: 'text-blue-600', amber: 'text-amber-700', red: 'text-red-600', gray: 'text-gray-400',
}

function StatusCard({ title, tone, status, to, children }: {
  title: string; tone: Tone; status: string; to: string; children: ReactNode
}) {
  return (
    <Link to={to} className="block bg-white border border-gray-200 rounded-xl p-4 hover:border-indigo-200 transition-colors">
      <p className="text-sm font-semibold text-gray-800">{title}</p>
      <p className={`flex items-center gap-1.5 text-xs font-medium mt-1 ${LABEL[tone]}`}>
        <span className="relative flex h-2 w-2">
          {tone === 'blue' && <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />}
          <span className={`relative inline-flex rounded-full h-2 w-2 ${DOT[tone]}`} />
        </span>
        {status}
      </p>
      <p className="text-xs text-gray-500 mt-2">{children}</p>
    </Link>
  )
}

// A feature the instance's plan doesn't include: its tab explains the upgrade.
function NotOnPlan({ title, to }: { title: string; to: string }) {
  return (
    <Link to={to} className="block rounded-xl border border-dashed border-gray-200 p-4 hover:border-indigo-200 transition-colors">
      <p className="text-sm font-semibold text-gray-400">{title}</p>
      <p className="text-xs text-gray-400 mt-1">Not included in your plan. See what it does →</p>
    </Link>
  )
}

function ScannerCard({ scanner, to }: { scanner: OverviewScanner; to: string }) {
  const [tone, status]: [Tone, string] = scanner.is_scanning ? ['blue', 'Scanning now']
    : scanner.enabled ? ['green', 'Active'] : ['gray', 'Off']
  return (
    <StatusCard title="Bot Scanner" tone={tone} status={status} to={to}>
      Last run {agoOrNever(scanner.last_run_at).toLowerCase()}
      {scanner.enabled && !scanner.is_scanning && scanner.last_run_at && <> · next {nextRunIn(scanner.last_run_at, scanner.interval_minutes)}</>}
      {scanner.monitored > 0 && <> · watching {count(scanner.monitored)} new accounts</>}
    </StatusCard>
  )
}

function TimelineScanCard({ timeline, needsAttention, to }: { timeline: OverviewTimelineScan; needsAttention: boolean; to: string }) {
  const [tone, status]: [Tone, string] = !timeline.enabled ? ['gray', 'Off']
    : timeline.blocker ? ['red', 'Not running']
      : timeline.health === 'connected' ? (needsAttention ? ['amber', 'Running, needs attention'] : ['green', 'Running'])
        : timeline.health === 'starting' || timeline.health === 'reconnecting' ? ['blue', 'Connecting']
          : ['amber', 'Not connected']
  const { week } = timeline
  return (
    <StatusCard title="Timeline Scan" tone={tone} status={status} to={to}>
      {timeline.enabled || week.posts_seen > 0
        ? <>{count(week.posts_seen)} posts checked this week · {count(week.reported)} reported</>
        : 'Checks public posts against your rules and reports matches'}
      {timeline.review_count > 0 && <> · {count(timeline.review_count)} to review</>}
    </StatusCard>
  )
}

function OnboardingCard({ onboarding, needsAttention, to }: { onboarding: OverviewOnboarding; needsAttention: boolean; to: string }) {
  const [tone, status]: [Tone, string] = !onboarding.enabled ? ['gray', 'Off']
    : needsAttention ? ['red', 'Needs attention']
      : onboarding.quiet_now ? ['amber', 'Paused for quiet hours'] : ['green', 'Active']
  return (
    <StatusCard title="Onboarding" tone={tone} status={status} to={to}>
      {onboarding.enabled || onboarding.sent_week > 0
        ? <>{count(onboarding.sent_week)} welcome posts sent this week · {count(onboarding.waiting)} waiting</>
        : 'Sends welcome posts to new members'}
    </StatusCard>
  )
}

const CATEGORY_LABEL: Record<string, string> = { spam: 'spam', violation: 'rule violation', legal: 'legal', other: 'other' }

function ReportsCard({ reports, to }: { reports: ReportsState; to: string }) {
  if (reports === 'loading') return <Placeholder className="h-24" />
  if (reports === 'error') {
    return (
      <StatusCard title="Reports" tone="gray" status="Couldn't load" to={to}>
        Your Mastodon server didn't answer. Open Reports to try again.
      </StatusCard>
    )
  }
  if (reports === 'unavailable') return null
  if (reports.open === 0) {
    return <StatusCard title="Reports" tone="green" status="No open reports" to={to}>Nothing waiting for a moderator</StatusCard>
  }
  const stale = reports.attention.some((a) => a.id === 'reports-open' && a.severity === 'warning')
  const categories = Object.entries(reports.by_category)
    .sort((a, b) => b[1] - a[1])
    .map(([c, n]) => `${count(n)} ${CATEGORY_LABEL[c] ?? c}`)
    .join(', ')
  return (
    <StatusCard title="Reports" tone={stale ? 'amber' : 'blue'} status={`${count(reports.open)}${reports.more ? '+' : ''} open`} to={to}>
      Oldest from {agoOrNever(reports.oldest_open_at).toLowerCase()}
      {categories && <> · {categories}</>}
      {reports.remote > 0 && <> · {count(reports.remote)} from other servers</>}
      {reports.by_timeline_scan > 0 && <> · {count(reports.by_timeline_scan)} filed by Timeline Scan</>}
    </StatusCard>
  )
}

const SEVERITY_STYLE: Record<AttentionItem['severity'], { row: string; icon: string; label: string }> = {
  error: { row: 'border-red-200 bg-red-50 text-red-800', icon: '⛔', label: 'Problem' },
  warning: { row: 'border-amber-200 bg-amber-50 text-amber-900', icon: '⚠️', label: 'Warning' },
  info: { row: 'border-indigo-100 bg-indigo-50/60 text-indigo-900', icon: '👀', label: 'To do' },
}

// `pending`: reports are still loading, so an empty list can't say "All quiet" yet.
function AttentionList({ items, hostname, pending }: { items: AttentionItem[]; hostname: string; pending: boolean }) {
  if (items.length === 0 && pending) return <Placeholder className="h-12" />
  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-green-100 bg-green-50/60 px-4 py-3 flex items-center gap-2.5">
        <span aria-hidden>🌿</span>
        <p className="text-sm text-green-800"><span className="font-semibold">All quiet.</span> Nothing needs your attention right now.</p>
      </div>
    )
  }
  return (
    <ul className="space-y-2" aria-label="Needs attention">
      {items.map((item) => {
        const style = SEVERITY_STYLE[item.severity]
        return (
          <li key={item.id}>
            <Link
              to={`/${hostname}/${item.tab}`}
              className={`flex items-start gap-2.5 rounded-xl border px-4 py-2.5 text-sm hover:brightness-[0.98] transition ${style.row}`}
            >
              <span aria-hidden className="shrink-0">{style.icon}</span>
              <span className="sr-only">{style.label}: </span>
              <span className="min-w-0 break-words">{item.message}</span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

function Placeholder({ className }: { className: string }) {
  return <div className={`rounded-xl border border-gray-100 bg-gray-50 animate-pulse ${className}`} />
}

// `viewer`: who is signed in. What a moderator may see depends on their Mastodon role,
// so the remembered copies are per viewer, never shown to someone who signs in after them.
export default function OverviewTab({ instanceUrl, viewer = '', reportsLocked = false }: {
  instanceUrl: string; viewer?: string; reportsLocked?: boolean
}) {
  const hostname = new URL(instanceUrl).hostname
  const cacheKey = `${instanceUrl} ${viewer}`
  // `pnpm dev` only: ?preview=busy|quiet|new|basic shows example data instead (see overview-preview.ts).
  const { search } = useLocation()
  const preview = import.meta.env.DEV ? new URLSearchParams(search).get('preview') : null
  const [summary, setSummary] = useState<OverviewSummary | null>(() => preview ? null : lastSummary.get(cacheKey) ?? null)
  const [failed, setFailed] = useState(false)
  const [reports, setReports] = useState<ReportsState>(() => reportsLocked ? 'unavailable' : preview ? 'loading' : lastReports.get(cacheKey) ?? 'loading')
  const [previewLocked, setPreviewLocked] = useState(false)
  const locked = reportsLocked || previewLocked

  useEffect(() => {
    if (!preview) return
    let cancelled = false
    import('./overview-preview.ts').then(({ OVERVIEW_PREVIEWS }) => {
      if (cancelled) return
      const example = OVERVIEW_PREVIEWS[preview] ?? OVERVIEW_PREVIEWS.busy
      setSummary(example.summary)
      setPreviewLocked(example.reports === 'locked')
      setReports(example.reports === 'locked' || 'unavailable' in example.reports ? 'unavailable' : example.reports)
    })
    return () => { cancelled = true }
  }, [preview])

  useEffect(() => {
    if (preview) return
    let cancelled = false
    setSummary(lastSummary.get(cacheKey) ?? null)
    setFailed(false)
    apiFetch('/api/overview')
      .then((r) => (r.ok ? r.json() as Promise<OverviewSummary> : null))
      .then((data) => {
        if (cancelled) return
        if (!data) { setFailed(true); return }
        lastSummary.set(cacheKey, data)
        setSummary(data)
      })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [cacheKey, preview])

  useEffect(() => {
    if (preview) return
    if (reportsLocked) { setReports('unavailable'); return }
    let cancelled = false
    setReports(lastReports.get(cacheKey) ?? 'loading')
    // A failed refresh says so rather than keep showing an older copy.
    const fail = () => { lastReports.delete(cacheKey); setReports('error') }
    apiFetch('/api/overview/reports', { silent: true })
      .then(async (r) => {
        if (cancelled) return
        if (!r.ok) { fail(); return }
        const data = await r.json() as OverviewReportsResponse
        if (cancelled) return
        if ('unavailable' in data) { lastReports.delete(cacheKey); setReports('unavailable'); return }
        lastReports.set(cacheKey, data)
        setReports(data)
      })
      .catch(() => { if (!cancelled) fail() })
    return () => { cancelled = true }
  }, [cacheKey, reportsLocked, preview])

  const tab = (id: string) => `/${hostname}/${id}`

  if (!summary) {
    return (
      <div className="space-y-6 max-w-4xl">
        <h2 className="text-xl font-bold text-gray-900">Overview</h2>
        {failed ? (
          <p className="text-sm text-gray-500">The overview couldn't be loaded. Try reloading the page.</p>
        ) : (
          <div aria-busy="true" aria-label="Loading overview" className="space-y-6">
            <Placeholder className="h-12" />
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <Placeholder className="h-24" /><Placeholder className="h-24" /><Placeholder className="h-24" /><Placeholder className="h-24" />
            </div>
            <Placeholder className="h-24" />
          </div>
        )}
      </div>
    )
  }

  const { scanner, timeline_scan: timeline, onboarding } = summary
  const attention = byUrgency([...summary.attention, ...(typeof reports === 'object' ? reports.attention : [])])
  const needsAttention = (t: AttentionItem['tab']) => attention.some((a) => a.tab === t && a.severity !== 'info')
  const showReports = reports !== 'unavailable' || locked

  return (
    <div className="space-y-6 max-w-4xl">
      <h2 className="text-xl font-bold text-gray-900">Overview</h2>

      <AttentionList items={attention} hostname={hostname} pending={reports === 'loading'} />

      <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${showReports ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
        <ScannerCard scanner={scanner} to={tab('bot_scanner')} />
        {timeline
          ? <TimelineScanCard timeline={timeline} needsAttention={needsAttention('timeline_scan')} to={tab('timeline_scan')} />
          : <NotOnPlan title="Timeline Scan" to={tab('timeline_scan')} />}
        {onboarding
          ? <OnboardingCard onboarding={onboarding} needsAttention={needsAttention('onboarding')} to={tab('onboarding')} />
          : <NotOnPlan title="Onboarding" to={tab('onboarding')} />}
        {locked ? <NotOnPlan title="Reports" to={tab('reports')} /> : <ReportsCard reports={reports} to={tab('reports')} />}
      </div>

      {/* This week, one row per feature in use */}
      <div>
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">This week</p>
        <ul className="bg-white border border-gray-200 rounded-xl divide-y divide-gray-100" aria-label="This week">
          <WeekRow title="Bot Scanner" to={tab('scanner_stats')}>
            {scanner.week.checked === 0 ? (
              <span className="text-xs text-gray-500">
                {scanner.enabled
                  ? 'Armed and watching. Numbers appear here after the first scan.'
                  : 'Off. Turn the scanner on to start checking new accounts.'}
              </span>
            ) : (
              <>
                <Stat value={scanner.week.checked} label="checked" />
                <Stat value={scanner.week.actioned} label="actioned" />
                <span className="flex flex-wrap gap-x-3 gap-y-1">
                  <Stat value={scanner.week.silenced} label="silenced" minor />
                  <Stat value={scanner.week.frozen} label="frozen" minor />
                  <Stat value={scanner.week.suspended} label="suspended" minor />
                </span>
              </>
            )}
          </WeekRow>
          {timeline && (timeline.enabled || timeline.week.posts_seen > 0) && (
            <WeekRow title="Timeline Scan" to={tab('timeline_scan')}>
              <Stat value={timeline.week.posts_seen} label="posts checked" />
              <Stat value={timeline.week.posts_matched} label="matched a rule" />
              <Stat value={timeline.week.reported} label="reported" />
              <Stat value={timeline.week.dismissed} label="dismissed" minor />
            </WeekRow>
          )}
          {onboarding && (onboarding.enabled || onboarding.sent_week > 0 || onboarding.waiting > 0) && (
            <WeekRow title="Onboarding" to={tab('onboarding')}>
              <Stat value={onboarding.sent_week} label="welcome posts sent" />
              <Stat value={onboarding.waiting} label="sign-ups waiting now" />
            </WeekRow>
          )}
        </ul>
      </div>

      {/* Two-column: recent signups + recent actions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">

        {/* Recent signups */}
        <div className="bg-white border border-gray-200 rounded-xl p-5">
          <div className="flex items-baseline justify-between mb-3">
            <h3 className="text-sm font-semibold text-gray-800">
              Recent signups
              {scanner.recent_signup_count > 0 && (
                <span className="ml-2 text-xs font-normal text-gray-400">{scanner.recent_signup_count}</span>
              )}
            </h3>
            <Link to={tab('review_log')} className="text-xs text-indigo-600 hover:underline">
              Review Log →
            </Link>
          </div>
          {scanner.welcome_counts && scanner.recent_signup_count > 0 && (
            <p className="text-xs text-gray-500 -mt-1.5 mb-2">
              {count(scanner.welcome_counts.welcomed)} welcomed · {count(scanner.welcome_counts.waiting)} waiting for a welcome
            </p>
          )}

          {scanner.recent_signups.length === 0 ? (
            <div className="py-6 text-center">
              <span className="text-2xl text-gray-300" aria-hidden>🌱</span>
              <p className="text-sm font-medium text-gray-600 mt-1">No recent signups</p>
              <p className="text-xs text-gray-400 mt-0.5">New accounts the scanner checks will appear here</p>
            </div>
          ) : (
            <ul className="divide-y divide-gray-50">
              {scanner.recent_signups.map(r => (
                <li key={r.account_id} className="py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">
                      @{r.username ?? r.account_id}
                    </p>
                    <p className="text-xs text-gray-400">{agoOrNever(r.scanned_at)}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <WelcomeBadge welcome={r.welcome} note={r.welcome_note} />
                    <ScoreBadge score={r.score} />
                  </div>
                </li>
              ))}
              {scanner.recent_signup_count > scanner.recent_signups.length && (
                <li className="pt-2">
                  <Link to={tab('review_log')} className="text-xs text-indigo-600 hover:underline">
                    +{scanner.recent_signup_count - scanner.recent_signups.length} more in Review Log
                  </Link>
                </li>
              )}
            </ul>
          )}
        </div>

        {/* Recent actions */}
        <div className="bg-white border border-gray-200 rounded-xl p-5">
          <div className="flex items-baseline justify-between mb-3">
            <h3 className="text-sm font-semibold text-gray-800">Recent actions</h3>
            <Link to={tab('scanner_actions')} className="text-xs text-indigo-600 hover:underline">
              Action Log →
            </Link>
          </div>

          {scanner.recent_actions.length === 0 ? (
            <div className="py-6 text-center">
              <span className="text-2xl text-gray-300" aria-hidden>🕊️</span>
              <p className="text-sm font-medium text-gray-600 mt-1">Nothing to report</p>
              <p className="text-xs text-gray-400 mt-0.5">Actions you or the scanner take will appear here</p>
            </div>
          ) : (
            <ul className="divide-y divide-gray-50">
              {scanner.recent_actions.map(entry => (
                <li key={entry.id} className="py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">
                      @{entry.username ?? entry.account_id}
                    </p>
                    <p className="text-xs text-gray-400">
                      {entry.source === 'admin' ? `by ${entry.actor_username ?? 'admin'}` : 'by scanner'}
                      {' · '}{agoOrNever(entry.actioned_at)}
                    </p>
                  </div>
                  <div className="shrink-0">
                    <ActionBadge action={entry.action} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
