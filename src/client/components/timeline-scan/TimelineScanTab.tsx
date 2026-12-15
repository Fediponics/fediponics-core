import { useCallback, useEffect, useState } from 'react'
import { apiFetch, apiSend, alertApiError, parseApiError } from '../../lib/api.ts'
import { AUTH_REFRESH_EVENT } from '../../lib/useAuthState.ts'
import { setTabBadgeCount } from '../../lib/useTabBadges.ts'
import type { ScanScope, TimelineScanRule } from '../../../shared/timeline-scan-rules.ts'
import type { DryRunResult, RuleDraft } from './RuleEditor.tsx'
import type { Post } from './PostList.tsx'
import type { Account } from './AccountPanel.tsx'
import type { Config, Filter, Rule, TestMode, TestResult, View } from './types.ts'
import TimelineScanIntro from './TimelineScanIntro.tsx'
import ScanSwitchCard from './ScanSwitchCard.tsx'
import ReviewPanel from './ReviewPanel.tsx'
import RulesCard from './RulesCard.tsx'
import TestRulesCard from './TestRulesCard.tsx'

const POLL_MS = 5000

interface Settings { config: Config; account: Account; can_raise_report_limit: boolean; removed_token?: string | null }

// /auth/status carries whether timeline scan is active, for the sidebar's dot.
const refreshSidebarDot = () => window.dispatchEvent(new Event(AUTH_REFRESH_EVENT))

function notConnectedMessage(account: Account): string | null {
  const who = `@${account.username ?? 'the chosen account'}`
  if (account.chosen_state === 'signed_out') return `${who} is signed out. It runs once they sign in to Fediponics again.`
  if (account.chosen_state === 'unusable') return `${who}'s token can't be used. They need to sign in to Fediponics again, or you choose another account.`
  return null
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
  const [testing, setTesting] = useState<TestMode | null>(null)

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

  const test = async (mode: TestMode) => {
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
  const notConnected = notConnectedMessage(account)

  return (
    <div className="space-y-6">
      <TimelineScanIntro config={config} />

      <ScanSwitchCard config={config} account={account} connected={connected} canSwitch={canSwitch} notConnected={notConnected}
        canRaiseLimit={canRaiseLimit} removedNotice={removedNotice} busy={busy}
        onSetEnabled={setEnabled} onSetReportLimit={setReportLimit} onDismissStorageNotice={dismissStorageNotice} onChooseAccount={choose} />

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
        <ReviewPanel filter={filter} onFilterChange={(f) => { setFilter(f); setPosts(null) }} reviewCount={reviewCount}
          posts={posts} rules={rules} atMatchLimit={atMatchLimit} connected={connected} notConnected={notConnected}
          enabled={config.enabled} busy={busy} onClear={clearLive} onGoToSetup={() => setView('setup')} onReport={report} onDismiss={dismiss} />
      ) : (
        <>
          <RulesCard scope={config.scope} rules={rules} editing={editing} busy={busy} rulesNotice={rulesNotice}
            onScopeChange={setScope} onDismissNotice={() => setRulesNotice(null)} onEdit={setEditing} onSave={saveRule}
            onToggle={toggleRule} onRemove={removeRule} onDryRun={connected ? dryRunRule : undefined} />

          <TestRulesCard rules={rules} connected={connected} notConnected={notConnected} testing={testing} testResult={testResult}
            testPosts={testPosts} busy={busy} onTest={test} onClear={clearTest} onReport={report} onDismiss={dismiss} />
        </>
      )}
    </div>
  )
}
