import { elevationUrl } from '../lib/api.ts'
import { tokenHasAnyWriteScope } from '../../shared/scope.ts'

// Sidebar indicator showing whether the current session's Mastodon token
// holds write scope. Read-only links to the elevation flow; read+write jumps
// to Settings → Mastodon permissions for downgrade/management.
//
// Note: this reflects the *session* token, not the bot scanner's selected
// token — those can diverge. The bot scanner tab has its own indicator for
// the scanner-token case.
export function PermissionBadge({ scope, onManage }: { scope: string; onManage: () => void }) {
  const hasWrite = tokenHasAnyWriteScope(scope)

  const baseClasses = 'block w-full px-3 py-1.5 mb-1 text-left text-xs font-medium text-amber-700 hover:text-amber-900 rounded-lg ring-1 ring-amber-700 hover:ring-amber-900 transition-colors'

  return hasWrite ? (
    <button
      onClick={onManage}
      title="Click to manage Mastodon permissions"
      className={baseClasses}
    >
      Read + write mode
    </button>
  ) : (
    <a
      href={elevationUrl()}
      title="Grant write access to enable suspending accounts, welcome posts, and auto-actions"
      className={baseClasses}
    >
      Read-only mode
    </a>
  )
}
