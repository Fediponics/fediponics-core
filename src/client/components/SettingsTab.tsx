import type { AuthStatus } from '../auth-types.ts'
import InstanceSettingsSection from './settings/InstanceSettingsSection.tsx'

export interface SettingsTabProps {
  auth: AuthStatus
  onLogout: () => void
  onRefresh: () => void
}

// The instance's Settings tab. Personal settings are on the Account tab.
export default function SettingsTab({ auth, onLogout }: SettingsTabProps) {
  return (
    <div className="max-w-2xl space-y-6">
      <h2 className="text-xl font-semibold text-gray-900">Settings</h2>
      <InstanceSettingsSection auth={auth} onLogout={onLogout} />
    </div>
  )
}
