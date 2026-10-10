import { instanceFetch } from './ssrf.js'
import type { Instance } from './db/instances.js'

const REVOKE_TIMEOUT_MS = 10_000

type RevokeInstance = Pick<Instance, 'instance_url' | 'client_id' | 'client_secret' | 'prev_client_id' | 'prev_client_secret'>

// Form-encoded per RFC 7009 (Doorkeeper); JSON has been observed silently ignored.
async function postRevoke(instanceUrl: string, clientId: string, clientSecret: string, accessToken: string): Promise<number> {
  const res = await instanceFetch(`${instanceUrl}/oauth/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, token: accessToken }).toString(),
  })
  return res.status
}

// Best-effort revocation at Mastodon; callers clean up locally either way.
// Mastodon answers 403 when the token was issued to a different OAuth app,
// which happens after a re-registration, so that retries as the previous app.
export async function revokeMastodonToken(instance: RevokeInstance, accessToken: string): Promise<boolean> {
  if (!instance.client_id || !instance.client_secret) return false
  try {
    let status = await postRevoke(instance.instance_url, instance.client_id, instance.client_secret, accessToken)
    if (status === 403 && instance.prev_client_id && instance.prev_client_secret) {
      status = await postRevoke(instance.instance_url, instance.prev_client_id, instance.prev_client_secret, accessToken)
    }
    if (status < 200 || status >= 300) {
      console.warn(`[auth] Mastodon /oauth/revoke returned ${status} for ${instance.instance_url}`)
      return false
    }
    return true
  } catch (err) {
    console.warn(`[auth] Mastodon /oauth/revoke failed for ${instance.instance_url}:`, err)
    return false
  }
}
