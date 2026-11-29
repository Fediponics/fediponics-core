import { apiFetch, redirectToElevation } from '../../lib/api.ts'
import { tokenHasAnyWriteScope } from '../../../shared/scope.ts'

interface MastodonPermissionsProps {
  scope: string
  onLogout: () => void
}

export default function MastodonPermissions({ scope, onLogout }: MastodonPermissionsProps) {
  const hasWrite = tokenHasAnyWriteScope(scope)

  const handleElevate = () => redirectToElevation()

  const handleDowngrade = async () => {
    if (!confirm(
      `Switch back to read-only access?\n\n` +
      `Your current token will be deleted from this app and revoked at your Mastodon instance. ` +
      `This signs you out on every device, and you'll need to sign in again to grant read-only access. ` +
      `Welcome posts and auto-actions will stop working until you re-elevate.`
    )) return
    const res = await apiFetch('/auth/downgrade', { method: 'POST' })
    if (!res.ok) return
    // revoked=false: local cleanup succeeded but Mastodon's revoke call
    // didn't — without a fresh consent prompt, signing back in may silently
    // re-grant write access. Warn the user before logging them out.
    const body = await res.json().catch(() => ({})) as { revoked?: boolean }
    if (body.revoked === false) {
      alert(
        `Your token was removed from this app, but your Mastodon instance couldn't be contacted to revoke it.\n\n` +
        `If you sign back in, Mastodon may silently re-issue write access under your prior grant. ` +
        `Open your Mastodon "Authorized apps" settings and revoke this app manually to be sure.`
      )
    }
    onLogout()
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200">
      <div className="p-6">
        <h3 className="font-medium text-gray-900 mb-1">Mastodon permissions</h3>
        <p className="text-sm text-gray-500 mb-3">
          This app asks for the minimum permissions it needs. Write access is only required to
          post welcome statuses, take auto-actions on accounts, or perform manual moderator
          actions (suspend, silence, disable). You can grant or revoke it at any time.
        </p>
        <div className="text-sm mb-4">
          <span className="text-gray-500">Current access: </span>
          {hasWrite ? (
            <span className="font-medium text-amber-700">Read + write</span>
          ) : (
            <span className="font-medium text-green-700">Read-only</span>
          )}
        </div>
        {hasWrite ? (
          <button
            onClick={handleDowngrade}
            className="px-4 py-2 text-sm font-medium text-indigo-600 border border-indigo-300 rounded-lg hover:bg-indigo-50 transition-colors"
          >
            Switch to read-only
          </button>
        ) : (
          <button
            onClick={handleElevate}
            className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 transition-colors"
          >
            Grant write access
          </button>
        )}
      </div>
    </div>
  )
}
