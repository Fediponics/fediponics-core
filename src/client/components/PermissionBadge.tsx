import { elevationUrl } from '../lib/api.ts'
import { tokenHasAnyWriteScope } from '../../shared/scope.ts'

// Sidebar indicator for whether the session's Mastodon token holds write
// scope. Read-only links to elevation; read+write jumps to Settings.
// Reflects the *session* token, not the bot scanner's — those can
// diverge, and the scanner tab has its own indicator.
export function PermissionBadge({ scope, onManage }: { scope: string; onManage: () => void }) {
  const hasWrite = tokenHasAnyWriteScope(scope)

  const baseClasses = 'block w-full cursor-pointer px-3 py-1.5 mb-1 text-center text-xs font-medium text-amber-700 hover:text-amber-900 bg-white hover:bg-amber-50 rounded-lg ring-1 ring-amber-700 hover:ring-amber-900 shadow-sm transition-colors'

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
      title="Grant write access to enable suspending accounts, onboarding posts, and auto-actions"
      className={baseClasses}
    >
      Read-only mode
    </a>
  )
}
