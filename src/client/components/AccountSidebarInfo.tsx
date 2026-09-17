import { AuthStatus } from '../auth-types.ts'
import { resolveInstanceColor } from '../lib/instanceColors.ts'

export interface AccountSidebarInfoProps {
  auth: AuthStatus
  onSelectTab: (tab: string) => void
  onLogout?: () => void
}

export default function AccountSidebarInfo({ auth }: AccountSidebarInfoProps) {
  const instanceHost = auth.instance_url ? new URL(auth.instance_url).hostname : auth.instance_url
  const instanceColor = auth.instance_url
    ? resolveInstanceColor(auth.instance_url, auth.instance_color ?? null)
    : null

  return (
    <div
      className="px-3 py-2 rounded-lg bg-white/50 mb-1"
      style={instanceColor ? { boxShadow: `inset 0 0 0 2px ${instanceColor}` } : undefined}
    >
      <p className="text-xs font-semibold text-gray-900 leading-tight truncate">{instanceHost}</p>
      {auth.username && <p className="text-xs text-gray-400 truncate">@{auth.username}</p>}
    </div>
  )
}
