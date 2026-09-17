import InstanceChrome from '../InstanceChrome.tsx'
import MastodonPermissions from './MastodonPermissions.tsx'
import WebhookSection from './WebhookSection.tsx'
import { resolveInstanceColor } from '../../lib/instanceColors.ts'
import type { AuthStatus } from '../../auth-types.ts'

// Groups settings belonging to the connected Mastodon instance (shared by
// every admin), not this browser/account. Uses InstanceChrome so it reads
// as "this instance," distinct from the account-level settings around it.
export default function InstanceSettingsSection({ auth, onLogout }: { auth: AuthStatus; onLogout: () => void }) {
  const instanceHost = auth.instance_url ? new URL(auth.instance_url).hostname : null
  const instanceColor = auth.instance_url ? resolveInstanceColor(auth.instance_url, auth.instance_color ?? null) : null
  return (
    <InstanceChrome active={!!instanceColor} color={instanceColor} host={instanceHost}>
      <div className="space-y-4">
        <MastodonPermissions scope={auth.scope ?? ''} onLogout={onLogout} />
        <WebhookSection webhookScanningEnabled={auth.entitlements?.webhookScanning !== false} />
      </div>
    </InstanceChrome>
  )
}
