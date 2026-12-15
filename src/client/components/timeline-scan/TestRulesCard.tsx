import PostList, { type Post } from './PostList.tsx'
import { SECONDARY_BUTTON, type Rule, type TestMode, type TestResult } from './types.ts'

// Test runs against recent or searched posts. Results stay on this page only.
export default function TestRulesCard({ rules, connected, notConnected, testing, testResult, testPosts, busy, onTest, onClear, onReport, onDismiss }: {
  rules: Rule[]
  connected: boolean
  notConnected: string | null
  testing: TestMode | null
  testResult: TestResult | null
  testPosts: Post[]
  busy: boolean
  onTest: (mode: TestMode) => void
  onClear: () => void
  onReport: (p: Post, comment: string) => Promise<boolean>
  onDismiss: (p: Post) => Promise<void>
}) {
  const canTest = connected && testing === null && rules.length > 0
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
      <div>
        <h3 className="text-base font-semibold text-gray-800">Test the rules</h3>
        <p className="text-sm text-gray-500 mt-0.5">
          Checks every rule, including disabled ones, and never reports on its own. The results aren't saved: they stay on
          this page until the next test, and only a post you report from them is kept, with your other reports.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => onTest('timeline')} disabled={!canTest} className={SECONDARY_BUTTON}>
          {testing === 'timeline' ? 'Checking…' : 'Check the latest 200 public posts'}
        </button>
        <button type="button" onClick={() => onTest('search')} disabled={!canTest} className={SECONDARY_BUTTON}>
          {testing === 'search' ? 'Searching…' : 'Search Mastodon for the rules\' text'}
        </button>
        {(testPosts.length > 0 || testResult) && (
          <button type="button" onClick={onClear} disabled={busy || testing !== null}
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
          <PostList posts={testPosts} rules={rules} onReport={onReport} onDismiss={onDismiss} />
        </div>
      )}
    </div>
  )
}
