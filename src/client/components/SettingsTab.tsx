import type { AuthStatus } from '../auth-types.ts'
import InstanceSettingsSection from './settings/InstanceSettingsSection.tsx'
import Privacy from './settings/Privacy.tsx'

export interface SettingsTabProps {
  auth: AuthStatus
  onLogout: () => void
  onRefresh: () => void
}

export default function SettingsTab({ auth, onLogout }: SettingsTabProps) {
  return (
    <div className="max-w-2xl space-y-6">
      <h2 className="text-xl font-semibold text-gray-900">Settings</h2>
      <Privacy />
      <InstanceSettingsSection auth={auth} onLogout={onLogout} />
    </div>
  )
}
