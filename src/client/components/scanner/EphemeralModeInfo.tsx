import { Link } from 'react-router-dom'

// Shown in place of the interval/webhook trigger toggles when ephemeral mode
// is on. Tells the user what to do next (read the API docs, trigger via curl)
// and warns about welcome-post follow-up timing and the explicit-logout caveat.
export function EphemeralModeInfo({
  instanceUrl,
  welcomePostEnabled,
}: {
  instanceUrl: string
  welcomePostEnabled: boolean
}) {
  const hostname = (() => { try { return new URL(instanceUrl).hostname } catch { return '' } })()

  return (
    <div className="border border-indigo-100 bg-indigo-50/40 rounded-lg p-3 space-y-3">
      <div>
        <p className="text-sm font-medium text-gray-800">Ephemeral mode is on</p>
        <p className="text-xs text-gray-600 mt-1">
          Scheduled scans and webhooks are disabled — the app holds no long-lived OAuth token for this instance, so
          there's nothing to drive a background scanner with. Trigger scans externally with your own Mastodon admin
          token instead.
        </p>
      </div>

      <Link
        to={`/${hostname}/bot_scanner/api-access`}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:text-indigo-700"
      >
        See API access docs (required Mastodon scopes, curl example, response shape)
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
        </svg>
      </Link>

      {welcomePostEnabled && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
          <p className="text-xs font-medium text-amber-900">Welcome-post follow-up checks</p>
          <p className="text-xs text-amber-800 mt-1">
            You have welcome posts enabled. Follow-up signals (<code className="font-mono bg-amber-100 px-1 rounded">too_fast_reply</code>,{' '}
            <code className="font-mono bg-amber-100 px-1 rounded">too_fast_fav</code>,{' '}
            <code className="font-mono bg-amber-100 px-1 rounded">too_fast_boost</code>) only fire when you trigger a scan,
            so run the API on a regular cadence — interactions that arrive between two runs are still detected on the next run.
          </p>
        </div>
      )}

      <p className="text-xs text-gray-500">
        Note: ephemeral mode takes effect on explicit logout. If your session expires without logging out, the stored
        token will linger — the next scan attempt will warn about it.
      </p>
    </div>
  )
}
