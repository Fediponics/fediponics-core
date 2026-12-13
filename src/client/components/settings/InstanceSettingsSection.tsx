import type { ReactNode } from 'react'
import MastodonPermissions from './MastodonPermissions.tsx'
import WebhookSection from './WebhookSection.tsx'
import TokenStorageCard from './TokenStorageCard.tsx'
import type { AuthStatus } from '../../auth-types.ts'

// The instance Settings tab's cards: those shared by every admin, then this
// person's own access. `children` are a deployment's own instance-level cards, shown first.
export default function InstanceSettingsSection({ auth, onLogout, children }: { auth: AuthStatus; onLogout: () => void; children?: ReactNode }) {
  return (
    <div className="space-y-4">
      {children}
      <TokenStorageCard />
      <WebhookSection webhookScanningEnabled={auth.entitlements?.webhookScanning !== false} />
      <h3 className="pt-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Your access</h3>
      <MastodonPermissions scope={auth.scope ?? ''} onLogout={onLogout} />
    </div>
  )
}
