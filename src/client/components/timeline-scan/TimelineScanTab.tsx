import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch, apiSend, alertApiError, parseApiError } from '../../lib/api.ts'
import { AUTH_REFRESH_EVENT } from '../../lib/useAuthState.ts'
import { setTabBadgeCount } from '../../lib/useTabBadges.ts'
import {
  BROAD_RULE_MIN_CHECKED, BROAD_RULE_SHARE, RAISED_REPORT_LIMITS, RAISED_REPORT_LIMIT_HOURS, REPORTS_PER_HOUR, SCAN_SCOPES, SCAN_SCOPE_LABEL,
  isBroadRule, sharePercent, type RuleStats, type ScanScope, type TimelineScanRule,
} from '../../../shared/timeline-scan-rules.ts'
import {
  TIMELINE_SCAN_MATCH_RETENTION_DAYS, TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE, TIMELINE_SCAN_REPORTED_MATCH_RETENTION_DAYS,
} from '../../../shared/timeline-scan-retention.ts'
import RuleEditor, { emptyRule, type DryRunResult, type RuleDraft } from './RuleEditor.tsx'
import PostList, { BADGE, describeGroups, type Post } from './PostList.tsx'
import AccountPanel, { type Account } from './AccountPanel.tsx'

interface Config {
  enabled: boolean
  ephemeral_token_mode: boolean
  // Its own Ephemeral toggle was on when it was replaced by the instance setting.
  storage_notice: boolean
  stream_status: string | null
  stream_error: string | null
  stream_updated_at: number | null
  posts_seen: number
  posts_seen_since: number | null
  scope: ScanScope
  report_limit: number
  report_limit_until: number | null
  report_limit_by: string | null
}

type Rule = TimelineScanRule & RuleStats & { updated_at: number }
type View = 'review' | 'setup'
type Filter = 'review' | 'reported' | 'dismissed' | 'all'

interface TestResult { mode: 'timeline' | 'search'; checked: number; matched: number; note: string | null }

const POLL_MS = 5000
const SECONDARY_BUTTON = 'px-3 py-1.5 text-sm border border-gray-200 rounded hover:bg-gray-50 disabled:opacity-50'

const FILTER_LABEL: Record<Filter, string> = { review: 'To review', reported: 'Reported', dismissed: 'Dismissed', all: 'All' }
const EMPTY: Record<Filter, string> = {
  review: 'Nothing to review. Posts that review-only rules match, and reports that failed, appear here.',
  reported: 'No reported posts yet.',
  dismissed: 'No dismissed posts.',
  all: 'No matched posts yet.',
}

interface Settings { config: Config; account: Account; can_raise_report_limit: boolean; removed_token?: string | null }

// The hourly report cap, and an administrator's way to raise it for a while during a spam wave.
function ReportLimit({ config, canRaise, busy, onSet }: {
  config: Config; canRaise: boolean; busy: boolean; onSet: (limit: number | null) => void
}) {
  const raisedUntil = config.report_limit_until
  return (
    <div className="flex items-center gap-2 flex-wrap text-xs text-gray-500">
      <span className="inline-flex items-center gap-1.5">
        <span>
          Files at most <span className="font-medium text-gray-700">{config.report_limit}</span> reports an hour
          {raisedUntil
            ? <>, raised by {config.report_limit_by ?? 'an administrator'} until {new Date(raisedUntil * 1000).toLocaleString()}.</>
            : '. Matches over the limit wait under Review.'}
        </span>
        <InfoTooltip text={`Mastodon lets one account file up to 400 reports a day, and timeline scan files at most ${config.report_limit} an hour.`} />
      </span>
      {canRaise && (raisedUntil ? (
        <button type="button" onClick={() => onSet(null)} disabled={busy}
          className="px-2 py-0.5 border border-gray-200 rounded hover:bg-gray-50 disabled:opacity-50">
          Put back to {REPORTS_PER_HOUR}
        </button>
      ) : (
        <label className="flex items-center gap-1.5">
          <span>During a spam wave, raise it for {RAISED_REPORT_LIMIT_HOURS} hours to</span>
          <select value="" disabled={busy} onChange={(e) => e.target.value && onSet(Number(e.target.value))}
            className="px-1.5 py-0.5 border border-gray-200 rounded bg-white disabled:opacity-50">
            <option value="">…</option>
            {RAISED_REPORT_LIMITS.map((n) => <option key={n} value={n}>{n} an hour</option>)}
          </select>
        </label>
      ))}
    </div>
  )
}

// What Mastodon's public streams leave out (FanOutOnWriteService, streaming/index.js).
function unseenPosts(scope: ScanScope): string[] {
  return [
    'Replies to other people. A reply in the poster\'s own thread is included.',
    'Boosts. The original post is checked when it\'s first posted, if it\'s in scope.',
    'Unlisted, followers-only and private mention posts.',
    'Posts from accounts your server has limited, including every account on a server you\'ve limited.',
    ...(scope === 'local' ? [] : [
      'Posts from accounts on other servers that nobody here follows, unless a relay delivers them.',
      'Posts from other servers that arrive more than 6 hours after they were written.',
    ]),
    'Posts from accounts or servers the account it runs as blocks or mutes, from accounts that block it, and in languages its language filter leaves out.',
    'Posts that arrive while the stream is reconnecting.',
  ]
}

// /auth/status carries whether timeline scan is active, for the sidebar's dot.
const refreshSidebarDot = () => window.dispatchEvent(new Event(AUTH_REFRESH_EVENT))

function postsPerMinute(c: Config): string | null {
  if (!c.posts_seen_since || c.posts_seen === 0) return null
  const minutes = Math.max(1, (Date.now() / 1000 - c.posts_seen_since) / 60)
  return (c.posts_seen / minutes).toFixed(1)
}

// `large` is the master switch, sized and coloured as the bot scanner's.
function Toggle({ on, label, disabled, large, onClick }: { on: boolean; label: string; disabled?: boolean; large?: boolean; onClick: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
      className={`relative inline-flex items-center rounded-full transition-colors shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${
        large ? `h-7 w-12 ${on ? 'bg-green-500' : 'bg-gray-200'}` : `h-5 w-8 ${on ? 'bg-indigo-500' : 'bg-gray-200'}`}`}>
      <span className={`inline-block transform rounded-full bg-white shadow transition-transform ${
        large ? `h-5 w-5 ${on ? 'translate-x-6' : 'translate-x-1'}` : `h-3.5 w-3.5 ${on ? 'translate-x-3.5' : 'translate-x-0.5'}`}`} />
    </button>
  )
}

// Small "?" whose native tooltip carries the text, as in the scanner's VendorReputationPanel.
function InfoTooltip({ text }: { text: string }) {
  return (
    <span title={text} aria-label={text} tabIndex={0}
      className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full border border-gray-300 text-gray-400 text-[9px] font-semibold leading-none cursor-help">
      ?
    </span>
  )
}

function Disclosure({ title, className = '', children }: { title: string; className?: string; children: React.ReactNode }) {
  return (
    <details className={`bg-white border border-gray-200 rounded-xl px-4 py-3 group ${className}`}>
      <summary className="text-xs font-semibold uppercase tracking-wide text-gray-400 cursor-pointer select-none marker:content-none flex items-center gap-2">
        <span className="text-gray-400 transition-transform group-open:rotate-90">▸</span>
        {title}
      </summary>
      <div className="pt-3 space-y-2">{children}</div>
    </details>
  )
}

// The page title's status pill, styled as the bot scanner's.
function StatusPill({ config }: { config: Config }) {
  const [label, cls, dot] = !config.enabled ? ['Stopped', 'bg-gray-100 text-gray-500 ring-gray-200', 'bg-gray-400']
    : config.stream_status === 'connected' ? ['Running', 'bg-green-100 text-green-700 ring-green-200', 'bg-green-500']
      : config.stream_status === 'error' ? ['Stream error', 'bg-amber-100 text-amber-800 ring-amber-200', 'bg-amber-500']
        : config.stream_status === 'connecting' || config.stream_status === 'reconnecting'
          ? ['Reconnecting', 'bg-amber-100 text-amber-800 ring-amber-200', 'bg-amber-500']
          : ['Starting', 'bg-gray-100 text-gray-600 ring-gray-200', 'bg-gray-400']
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ring-1 ${cls}`}>
      <span className={`inline-flex rounded-full h-2 w-2 ${dot}`} />
      {label}
    </span>
  )
}

function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string
}) {
  return (
    <div className="flex rounded-md border border-gray-200 overflow-hidden bg-white text-xs" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)} aria-pressed={value === o.value}
          className={`px-2.5 py-1 ${value === o.value ? 'bg-gray-100 text-gray-800 font-medium' : 'text-gray-500 hover:bg-gray-50'}`}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export default function TimelineScanTab() {
  const [config, setConfig] = useState<Config | null>(null)
  const [account, setAccount] = useState<Account | null>(null)
  const [canRaiseLimit, setCanRaiseLimit] = useState(false)
  const [removedNotice, setRemovedNotice] = useState<string | null>(null)
  // Rules that stopped reporting because of a save here.
  const [rulesNotice, setRulesNotice] = useState<string | null>(null)
  const [rules, setRules] = useState<Rule[]>([])
  const [reviewCount, setReviewCount] = useState(0)
  const [atMatchLimit, setAtMatchLimit] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [filter, setFilter] = useState<Filter>('review')
  const [posts, setPosts] = useState<Post[] | null>(null)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [testPosts, setTestPosts] = useState<Post[]>([])
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [testing, setTesting] = useState<'timeline' | 'search' | null>(null)

  const load = useCallback(async () => {
    const res = await apiFetch('/api/timeline-scan')
    if (!res.ok) { setLoadError(await parseApiError(res)); return }
    setLoadError(null)
    const data = await res.json() as Settings & { rules: Rule[]; review_count: number; at_match_limit: boolean }
    setConfig(data.config)
    setAccount(data.account)
    setCanRaiseLimit(data.can_raise_report_limit)
    setRules(data.rules)
    setReviewCount(data.review_count)
    setAtMatchLimit(data.at_match_limit)
    // Every load, so the sidebar skips its own fetch and can't keep an older count.
    setTabBadgeCount('timeline_scan', data.review_count)
    // Open on Setup until there's an account and a rule to review anything from.
    setView((v) => v ?? (!data.account.token_id || data.rules.length === 0 ? 'setup' : 'review'))
  }, [])

  const loadPosts = useCallback(async () => {
    const res = await apiFetch(`/api/timeline-scan/posts?filter=${filter}&limit=100`)
    if (res.ok) setPosts(await res.json() as Post[])
  }, [filter])

  // The status, rules and queue, every few seconds, so moderators see each other's decisions.
  useEffect(() => {
    let cancelled = false
    const poll = async () => {
      if (cancelled) return
      await Promise.all([load(), loadPosts()])
    }
    void poll()
    const t = setInterval(() => { void poll() }, POLL_MS)
    return () => { cancelled = true; clearInterval(t) }
  }, [load, loadPosts])

  const run = async (fn: () => Promise<void>, fallback: string) => {
    setBusy(true)
    try { await fn() } catch (err) { alertApiError(err, fallback) } finally { setBusy(false) }
  }

  const applySettings = async (res: Response) => {
    const data = await res.json() as Settings
    setConfig(data.config)
    setAccount(data.account)
    setCanRaiseLimit(data.can_raise_report_limit)
    setRemovedNotice(data.removed_token ? `@${data.removed_token}'s token was deleted: nothing else used it, and nobody was signed in with it.` : null)
    refreshSidebarDot()
  }

  const dismissStorageNotice = () => run(async () => {
    await applySettings(await apiSend('/api/timeline-scan/storage-notice', { method: 'DELETE' }))
  }, 'Could not dismiss the notice')

  const choose = (tokenId: string | null) => run(async () => {
    if (tokenId === null && !window.confirm('Stop using this account? Timeline scan switches off until you choose one.')) return
    await applySettings(await apiSend('/api/timeline-scan/account', { method: 'PUT', json: { token_id: tokenId } }))
  }, 'Could not change the account')

  const setEnabled = (enabled: boolean) => run(async () => {
    await applySettings(await apiSend('/api/timeline-scan/enabled', { method: 'PUT', json: { enabled } }))
  }, 'Could not change timeline scan')

  const setReportLimit = (limit: number | null) => run(async () => {
    await applySettings(await apiSend('/api/timeline-scan/report-limit', { method: 'PUT', json: { limit } }))
  }, 'Could not change the report limit')

  const setScope = (scope: ScanScope) => run(async () => {
    const reporting = rules.filter((r) => r.mode === 'report').length
    if (reporting > 0 && !window.confirm(
      `Each rule's counts measured the posts scanned now, so changing this starts them all again, and ${reporting === 1 ? 'the rule that reports goes' : `the ${reporting} rules that report go`} back to review only. Change it?`,
    )) return
    const res = await apiSend('/api/timeline-scan/scope', { method: 'PUT', json: { scope } })
    const { stopped_reporting: stopped } = await res.clone().json() as { stopped_reporting: number }
    await applySettings(res)
    setRulesNotice(stopped > 0
      ? `${stopped === 1 ? 'A rule is' : `${stopped} rules are`} back to review only, as the posts scanned changed. Switch them to report once they've checked enough posts.`
      : null)
    await load()
  }, 'Could not change which posts are scanned')

  const saveRule = async (id: string | 'new', draft: RuleDraft) => {
    const res = await apiSend(id === 'new' ? '/api/timeline-scan/rules' : `/api/timeline-scan/rules/${id}`, { method: id === 'new' ? 'POST' : 'PUT', json: draft })
    const saved = await res.json() as { name: string; back_to_review?: boolean }
    setRulesNotice(saved.back_to_review
      ? `“${saved.name}” is back to review only, as its conditions changed. It stops reporting until it has checked enough posts again.`
      : null)
    setEditing(null)
    await load()
  }

  const dryRunRule = async (groups: TimelineScanRule['groups']): Promise<DryRunResult> => {
    const res = await apiSend('/api/timeline-scan/dry-run', { method: 'POST', json: { groups } })
    return await res.json() as DryRunResult
  }

  const toggleRule =({ id, posts_checked: _c, posts_matched: _m, ...draft }: Rule) => run(async () => {
    await apiSend(`/api/timeline-scan/rules/${id}`, { method: 'PUT', json: { ...draft, enabled: !draft.enabled } })
    await load()
  }, 'Could not change the rule')

  const removeRule = (rule: TimelineScanRule) => run(async () => {
    if (!window.confirm(`Delete the rule “${rule.name}”? Posts it matched stay, under its name.`)) return
    await apiSend(`/api/timeline-scan/rules/${rule.id}`, { method: 'DELETE' })
    await load()
  }, 'Could not delete the rule')

  const test = async (mode: 'timeline' | 'search') => {
    setTesting(mode)
    setTestResult(null)
    try {
      const res = await apiSend('/api/timeline-scan/test', { method: 'POST', json: { mode } })
      const { posts: matches, ...result } = await res.json() as TestResult & { posts: Post[] }
      setTestResult(result)
      setTestPosts(matches)
    } catch (err) {
      alertApiError(err, 'The test run failed')
    } finally {
      setTesting(null)
    }
  }

  // Test results live only on this page.
  const clearTest = () => {
    setTestPosts([])
    setTestResult(null)
  }

  const clearLive = () => run(async () => {
    const waiting = reviewCount > 0 ? `, including ${reviewCount} waiting for review` : ''
    if (!window.confirm(`Remove every matched post except the reported ones${waiting}?`)) return
    await apiSend('/api/timeline-scan/posts', { method: 'DELETE' })
    await Promise.all([load(), loadPosts()])
  }, 'Could not clear the matched posts')

  // A decided post leaves the queue at once; other lists show its new state.
  const decided = (next: Post) => {
    setTestPosts((list) => list.map((x) => (x.id === next.id ? next : x)))
    setPosts((list) => list && (filter === 'review' ? list.filter((x) => x.id !== next.id) : list.map((x) => (x.id === next.id ? next : x))))
    void load()
  }

  // True once the report went through, so the form can close.
  const report = async (p: Post, comment: string): Promise<boolean> => {
    try {
      if (p.source === 'test') {
        // A test match has no row until it's reported; it then becomes the stored, reported post.
        const res = await apiSend('/api/timeline-scan/test/report', { method: 'POST', json: { status_id: p.status_id, comment } })
        const stored = await res.json() as Post
        setTestPosts((list) => list.map((x) => (x.id === p.id ? stored : x)))
        void load()
        return true
      }
      const res = await apiSend(`/api/timeline-scan/posts/${p.id}/report`, { method: 'POST', json: { comment } })
      decided(await res.json() as Post)
      return true
    } catch (err) {
      alertApiError(err, 'The report failed')
      void loadPosts()
      return false
    }
  }

  const dismiss = async (p: Post) => {
    try {
      const res = await apiSend(`/api/timeline-scan/posts/${p.id}/dismiss`, { method: 'POST' })
      decided(await res.json() as Post)
    } catch (err) {
      alertApiError(err, 'Could not dismiss the post')
      void loadPosts()
    }
  }

  // Once loaded, a failed poll (e.g. a 502 mid-deploy) keeps the page; the next poll retries.
  if (loadError && !config) return <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">{loadError}</div>
  if (!config || !account || !view) return <div className="text-center py-16 text-gray-400 text-sm">Loading…</div>

  const connected = account.token_id !== null
  // A signed-out choice can still be switched on: it starts at their next sign-in.
  const canSwitch = config.enabled || connected || account.chosen_state === 'signed_out'
  const who = `@${account.username ?? 'the chosen account'}`
  const notConnected = account.chosen_state === 'signed_out' ? `${who} is signed out. It runs once they sign in to Fediponics again.`
    : account.chosen_state === 'unusable' ? `${who}'s token can't be used. They need to sign in to Fediponics again, or you choose another account.`
      : null
  const rate = postsPerMinute(config)
  const canTest = connected && testing === null && rules.length > 0

  return (
    <div className="space-y-6">
      <div role="note" className="flex items-start gap-3 bg-amber-50 border border-amber-300 rounded-xl px-4 py-3">
        <span aria-hidden="true" className="text-lg leading-none mt-0.5">🧪</span>
        <div className="text-sm text-amber-900">
          <p className="font-semibold">Experimental</p>
          <p className="mt-0.5">
            Timeline scan is still being tried out, so it might change or be removed. Tell us how it works for you,
            and what you'd change, at <a href="mailto:contact@fediponics.com" className="font-medium underline hover:text-amber-950">contact@fediponics.com</a>.
          </p>
        </div>
      </div>
      <div>
        <div className="flex items-center gap-3">
          <h2 className="text-xl font-bold text-gray-900">Timeline Scan</h2>
          <StatusPill config={config} />
        </div>
        <p className="text-sm text-gray-500 mt-1">
          Checks public posts as they reach your instance, and reports the ones your rules match.
          It reads Mastodon's live public timeline, so some posts never reach it.
        </p>
        <Disclosure title="What timeline scan can't see" className="mt-3">
          <p className="text-xs text-gray-500">Mastodon leaves these out of the public timeline, so no rule can match them.</p>
          <ul className="space-y-1.5 text-sm text-gray-600">
            {unseenPosts(config.scope).map((item) => (
              <li key={item} className="flex gap-2.5">
                <span className="mt-0.5 text-gray-400 shrink-0">•</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-gray-400">Edited posts are checked again when the edit arrives.</p>
        </Disclosure>
      </div>

      <div className={`bg-white border rounded-xl transition-colors ${config.enabled ? 'border-green-200' : 'border-gray-200'}`}>
        <div className="p-5 flex items-center gap-3">
          <Toggle large on={config.enabled} label="Timeline scan on" disabled={busy || !canSwitch} onClick={() => setEnabled(!config.enabled)} />
          <div className="min-w-0">
            <p className="font-semibold text-gray-900">Timeline scan {config.enabled ? 'on' : 'off'}</p>
            <p className="text-xs text-gray-500 mt-0.5">
              {!connected ? (notConnected ?? 'Choose the account it runs as to turn it on.')
                : !config.enabled ? 'Master switch: rules only run while this is on.'
                  : <>Stream {config.stream_status ?? 'starting (within 30 seconds)'}{rate && <> · {config.posts_seen.toLocaleString()} posts seen, about {rate} a minute</>}</>}
            </p>
          </div>
        </div>
        <div className="px-5 pb-5 space-y-3">
          {connected && <ReportLimit config={config} canRaise={canRaiseLimit} busy={busy} onSet={setReportLimit} />}
          {config.enabled && config.stream_error && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">{config.stream_error}</div>
          )}
          {removedNotice && (
            <div role="status" className="bg-green-50 border border-green-200 rounded-lg px-3 py-2 text-xs text-green-700">{removedNotice}</div>
          )}
          {config.storage_notice && !config.ephemeral_token_mode && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800 flex items-start gap-3" data-testid="storage-notice">
              <p className="flex-1">
                Timeline scan&apos;s own Ephemeral setting, which you had on, has been replaced by one token storage setting
                for the whole instance. This instance stores tokens, so timeline scan now keeps its account&apos;s token
                after they sign out. To have every sign-out delete tokens again, choose Ephemeral in{' '}
                <Link to="/settings" className="underline">Settings</Link>.
              </p>
              <button type="button" onClick={dismissStorageNotice} disabled={busy} className="shrink-0 font-medium hover:underline">Dismiss</button>
            </div>
          )}
          <AccountPanel account={account} busy={busy} onChoose={choose} />
        </div>
      </div>

      <div className="flex gap-1 border-b border-gray-200" role="tablist" aria-label="Timeline scan view">
        {(['review', 'setup'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
            className={`-mb-px flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${view === v
              ? 'border-indigo-500 text-indigo-700'
              : 'border-transparent text-gray-500 hover:text-gray-800 hover:border-gray-300'}`}>
            {v === 'review' ? 'Review' : 'Setup'}
            {v === 'review' && reviewCount > 0 && (
              <span className="text-xs px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800">{reviewCount.toLocaleString()}</span>
            )}
          </button>
        ))}
      </div>

      {view === 'review' ? (
        <div>
          <div className="flex items-center justify-between gap-3 flex-wrap mb-1">
            <Segmented label="Show" value={filter} onChange={(f) => { setFilter(f); setPosts(null) }}
              options={(Object.keys(FILTER_LABEL) as Filter[]).map((f) => ({
                value: f, label: f === 'review' && reviewCount > 0 ? `${FILTER_LABEL[f]} (${reviewCount.toLocaleString()})` : FILTER_LABEL[f],
              }))} />
            <button type="button" onClick={clearLive} disabled={busy}
              className="px-2 py-0.5 text-xs text-red-600 hover:bg-red-50 rounded disabled:opacity-50">
              Clear matched posts…
            </button>
          </div>
          <Disclosure title="How review works" className="my-3">
            <p className="text-sm text-gray-600">
              Report a post to send it to your moderators in Mastodon, or dismiss it if it isn't spam. Each post appears once, however many rules
              it matched. Undecided posts expire after {TIMELINE_SCAN_MATCH_RETENTION_DAYS} days, and only the latest{' '}
              {TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE.toLocaleString()} are kept. Reported posts are kept for {TIMELINE_SCAN_REPORTED_MATCH_RETENTION_DAYS} days
              as the record of the report, without the post's text after {TIMELINE_SCAN_MATCH_RETENTION_DAYS} days. A post's text is removed when it's
              dismissed or its author deletes it.
            </p>
          </Disclosure>
          {atMatchLimit && (
            <div role="alert" className="bg-amber-50 border border-amber-300 rounded-lg px-3 py-2 mb-3 text-sm text-amber-900">
              <span className="font-semibold">Matched posts are at the {TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE.toLocaleString()} limit.</span>{' '}
              Reviewed or not, the oldest are removed to make room for new matches. Reported posts don't count toward the limit.
              Narrow the rules under{' '}
              <button type="button" onClick={() => setView('setup')} className="font-medium underline hover:text-amber-950">Setup</button>{' '}
              so they match fewer posts.
            </div>
          )}
          {posts === null ? (
            <div className="text-center py-16 text-gray-400 text-sm">Loading…</div>
          ) : posts.length === 0 ? (
            <div className="bg-white border border-gray-200 rounded-xl p-8 text-center space-y-1">
              <p className="text-2xl">📡</p>
              <h4 className="font-semibold text-gray-800">{filter === 'review' ? 'All caught up' : 'Nothing here'}</h4>
              <p className="text-sm text-gray-500">
                {!connected ? (notConnected ?? 'Choose the account it runs as above to start.')
                  : rules.length === 0 ? 'Add a rule under Setup to start.'
                    : !config.enabled ? 'Timeline scan is off. Turn it on above to watch the stream.' : EMPTY[filter]}
              </p>
            </div>
          ) : (
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
              <PostList posts={posts} rules={rules} onReport={report} onDismiss={dismiss} hidePendingBadge={filter === 'review'} />
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2 flex-wrap">
              <label htmlFor="timeline-scan-scope" className="text-xs font-medium text-gray-600">Scan posts from</label>
              <select id="timeline-scan-scope" value={config.scope} disabled={busy} onChange={(e) => setScope(e.target.value as ScanScope)}
                className="px-2 py-1 text-xs border border-gray-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400 disabled:opacity-50">
                {SCAN_SCOPES.map((s) => <option key={s} value={s}>{SCAN_SCOPE_LABEL[s]}</option>)}
              </select>
              {config.scope !== 'remote' && (
                <span className="text-xs text-gray-400">Reports on your own accounts go to your moderators, like any user report.</span>
              )}
            </div>


            {rulesNotice && (
              <div role="status" className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800 flex items-start gap-2">
                <span className="flex-1">{rulesNotice}</span>
                <button type="button" onClick={() => setRulesNotice(null)} aria-label="Dismiss" className="text-amber-700 hover:text-amber-900">×</button>
              </div>
            )}
            {rules.length === 0 && editing !== 'new' ? (
              <p className="text-sm text-gray-500">No rules yet. New rules start as review only: their matches wait under Review, and nothing is reported.</p>
            ) : (
              <div className="space-y-2">
                {rules.map((rule) => editing === rule.id ? (
                  <RuleEditor key={rule.id} initial={rule} stats={rule} scope={config.scope}
                    onSave={(d) => saveRule(rule.id, d)} onCancel={() => setEditing(null)} onDryRun={connected ? dryRunRule : undefined} />
                ) : (
                  <div key={rule.id} className="border border-gray-200 rounded-lg p-3 flex items-start gap-3">
                    <span className="mt-0.5"><Toggle on={rule.enabled} label={`Rule ${rule.name} on`} disabled={busy} onClick={() => toggleRule(rule)} /></span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-gray-800">{rule.name}</span>
                        {rule.mode === 'report'
                          ? <span className={`${BADGE} bg-indigo-50 text-indigo-600`}>Reports</span>
                          : <span className={`${BADGE} bg-amber-50 text-amber-700`}>Review only</span>}
                        {rule.mode === 'report' && rule.forward && <span className={`${BADGE} bg-gray-100 text-gray-600`}>forwarded</span>}
                        {!rule.enabled && <span className="text-xs text-gray-400">disabled</span>}
                      </div>
                      <p className="text-sm text-gray-600 break-words mt-1">{describeGroups(rule.groups)}</p>
                      {rule.mode === 'report' && <p className="text-xs text-gray-400 mt-1 break-words">Report comment: {rule.report_comment}</p>}
                      {rule.posts_checked > 0 && (
                        <p className="text-xs text-gray-400 mt-1">
                          Matched {rule.posts_matched.toLocaleString()} of {rule.posts_checked.toLocaleString()} posts checked ({sharePercent(rule)})
                        </p>
                      )}
                      {rule.mode === 'review' && rule.posts_checked < BROAD_RULE_MIN_CHECKED && (
                        <p className="text-xs text-gray-400 mt-1">
                          Before this rule can report automatically, it needs {BROAD_RULE_MIN_CHECKED} posts checked
                          ({rule.posts_checked.toLocaleString()} so far), to make sure it isn't too broad. Leave it on and wait for live posts,
                          or open Edit and use “Dry run on recent posts” to check the latest {BROAD_RULE_MIN_CHECKED} now.
                        </p>
                      )}
                      {isBroadRule(rule) && (
                        <div className="mt-1.5 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">
                          This rule matches {sharePercent(rule)} of posts, more than the {BROAD_RULE_SHARE * 100}% a spam rule usually does.
                          Only the latest {TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE.toLocaleString()} matched posts are kept,
                          so a broad rule pushes out the others.
                          Add conditions to narrow it.
                        </div>
                      )}
                    </div>
                    <div className="flex flex-col gap-1 items-end shrink-0">
                      <button type="button" onClick={() => setEditing(rule.id)} disabled={editing !== null}
                        className="px-2 py-0.5 text-xs border border-gray-200 rounded hover:bg-gray-50 disabled:opacity-50">
                        Edit
                      </button>
                      <button type="button" onClick={() => removeRule(rule)} disabled={busy}
                        className="px-2 py-0.5 text-xs text-red-600 hover:bg-red-50 rounded disabled:opacity-50">
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {editing === 'new' ? (
              <RuleEditor initial={emptyRule()} scope={config.scope} onSave={(d) => saveRule('new', d)} onCancel={() => setEditing(null)}
                onDryRun={connected ? dryRunRule : undefined} />
            ) : editing === null && (
              <button type="button" onClick={() => setEditing('new')} className={SECONDARY_BUTTON}>+ Add rule</button>
            )}
          </div>

          <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
            <div>
              <h3 className="text-base font-semibold text-gray-800">Test the rules</h3>
              <p className="text-sm text-gray-500 mt-0.5">
                Checks every rule, including disabled ones, and never reports on its own. The results aren't saved: they stay on
                this page until the next test, and only a post you report from them is kept, with your other reports.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => test('timeline')} disabled={!canTest} className={SECONDARY_BUTTON}>
                {testing === 'timeline' ? 'Checking…' : 'Check the latest 200 public posts'}
              </button>
              <button type="button" onClick={() => test('search')} disabled={!canTest} className={SECONDARY_BUTTON}>
                {testing === 'search' ? 'Searching…' : 'Search Mastodon for the rules\' text'}
              </button>
              {(testPosts.length > 0 || testResult) && (
                <button type="button" onClick={clearTest} disabled={busy || testing !== null}
                  className="ml-auto px-2 py-0.5 text-xs text-red-600 hover:bg-red-50 rounded disabled:opacity-50">
                  Clear results
                </button>
              )}
            </div>
            {testing === null && (!connected || rules.length === 0) && (
              <p className="text-xs text-amber-700">
                {!connected ? `${notConnected ?? 'Choose the account it runs as, at the top of the page, to test the rules.'} Tests read Mastodon as that account.`
                  : 'Add a rule above to test it.'}
              </p>
            )}
            {testResult && (
              <p className="text-sm text-gray-700">
                Checked {testResult.checked} posts, {testResult.matched} matched.
                {testResult.note && <span className="block text-xs text-amber-700 mt-0.5">{testResult.note}</span>}
              </p>
            )}
            {testPosts.length > 0 && (
              <div className="border border-gray-200 rounded-lg overflow-hidden">
                <PostList posts={testPosts} rules={rules} onReport={report} onDismiss={dismiss} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
