import { MASTODON_403 } from '../lib/api.ts'

export function ApiErrorMessage({ error }: { error: string }) {
  if (error === MASTODON_403) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm space-y-1">
        <p className="font-semibold text-red-700">Access denied (403)</p>
        <p className="text-red-600">Managing this feature requires the <strong>Admin</strong> role on your Mastodon instance — Moderator access is not sufficient.</p>
        <p className="text-red-600">If your account is an admin, try signing out and re-authorizing the app to refresh your OAuth scopes.</p>
      </div>
    )
  }
  return <div className="bg-red-50 text-red-700 px-4 py-3 rounded-lg text-sm">{error}</div>
}
