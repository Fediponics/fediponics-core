import type { AuthStatus } from '../auth-types.ts'
import Privacy from './settings/Privacy.tsx'
import SignedInDevices from './settings/SignedInDevices.tsx'

export interface AccountTabProps {
  auth: AuthStatus
  onLogout: () => void
  onRefresh: () => void
}

// Settings that follow the person, whichever instance is open.
export default function AccountTab({ onLogout }: AccountTabProps) {
  return (
    <div className="max-w-2xl space-y-6">
      <h2 className="text-xl font-semibold text-gray-900">Account</h2>
      <SignedInDevices onLogout={onLogout} />
      <Privacy />
    </div>
  )
}
