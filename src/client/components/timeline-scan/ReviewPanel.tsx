import {
  TIMELINE_SCAN_MATCH_RETENTION_DAYS, TIMELINE_SCAN_MAX_MATCHES_PER_INSTANCE, TIMELINE_SCAN_REPORTED_MATCH_RETENTION_DAYS,
} from '../../../shared/timeline-scan-retention.ts'
import PostList, { type Post } from './PostList.tsx'
import { Disclosure, Segmented } from './controls.tsx'
import type { Filter, Rule } from './types.ts'

const FILTER_LABEL: Record<Filter, string> = { review: 'To review', reported: 'Reported', dismissed: 'Dismissed', all: 'All' }
const EMPTY: Record<Filter, string> = {
  review: 'Nothing to review. Posts that review-only rules match, and reports that failed, appear here.',
  reported: 'No reported posts yet.',
  dismissed: 'No dismissed posts.',
  all: 'No matched posts yet.',
}

function emptyHint({ connected, notConnected, hasRules, enabled, filter }: {
  connected: boolean; notConnected: string | null; hasRules: boolean; enabled: boolean; filter: Filter
}): string {
  if (!connected) return notConnected ?? 'Choose the account it runs as above to start.'
  if (!hasRules) return 'Add a rule under Setup to start.'
  if (!enabled) return 'Timeline scan is off. Turn it on above to watch the stream.'
  return EMPTY[filter]
}

interface ReviewPanelProps {
  filter: Filter
  onFilterChange: (filter: Filter) => void
  reviewCount: number
  posts: Post[] | null
  rules: Rule[]
  atMatchLimit: boolean
  connected: boolean
  notConnected: string | null
  enabled: boolean
  busy: boolean
  onClear: () => void
  onGoToSetup: () => void
  onReport: (p: Post, comment: string) => Promise<boolean>
  onDismiss: (p: Post) => Promise<void>
}

// The matched-post queue, with its filter and the match-limit warning.
export default function ReviewPanel({
  filter, onFilterChange, reviewCount, posts, rules, atMatchLimit, connected, notConnected, enabled, busy, onClear, onGoToSetup, onReport, onDismiss,
}: ReviewPanelProps) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3 flex-wrap mb-1">
        <Segmented label="Show" value={filter} onChange={onFilterChange}
          options={(Object.keys(FILTER_LABEL) as Filter[]).map((f) => ({
            value: f, label: f === 'review' && reviewCount > 0 ? `${FILTER_LABEL[f]} (${reviewCount.toLocaleString()})` : FILTER_LABEL[f],
          }))} />
        <button type="button" onClick={onClear} disabled={busy}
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
          <button type="button" onClick={onGoToSetup} className="font-medium underline hover:text-amber-950">Setup</button>{' '}
          so they match fewer posts.
        </div>
      )}
      {posts === null ? (
        <div className="text-center py-16 text-gray-400 text-sm">Loading…</div>
      ) : posts.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-8 text-center space-y-1">
          <p className="text-2xl">📡</p>
          <h4 className="font-semibold text-gray-800">{filter === 'review' ? 'All caught up' : 'Nothing here'}</h4>
          <p className="text-sm text-gray-500">{emptyHint({ connected, notConnected, hasRules: rules.length > 0, enabled, filter })}</p>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <PostList posts={posts} rules={rules} onReport={onReport} onDismiss={onDismiss} hidePendingBadge={filter === 'review'} />
        </div>
      )}
    </div>
  )
}
