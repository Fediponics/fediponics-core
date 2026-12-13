import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

// Each tool's read-only view of the instance's token storage, which is set
// once under Settings (settings/TokenStorageCard.tsx) because it affects
// every tool. `effect` says what the current mode means for this tool.
export function TokenStorageNote({ ephemeral, effect }: { ephemeral: boolean; effect: ReactNode }) {
  return (
    <div className={`rounded-lg border px-3 py-2 text-xs space-y-1 ${ephemeral ? 'border-indigo-200 bg-indigo-50' : 'border-gray-100 bg-gray-50'}`}
      data-testid="token-storage-note">
      <p className="flex flex-wrap items-baseline gap-x-1.5">
        <span className="font-medium text-gray-700">Token storage:</span>
        <span className={ephemeral ? 'font-medium text-indigo-800' : 'text-gray-700'}>{ephemeral ? 'Ephemeral (API only)' : 'Stored token'}</span>
        <span className="text-gray-400">· applies to the whole instance ·</span>
        <Link to="/settings" className="text-indigo-600 hover:underline">Change in Settings</Link>
      </p>
      <div className={ephemeral ? 'text-indigo-800' : 'text-gray-600'}>{effect}</div>
    </div>
  )
}
