import { instanceFetch } from './ssrf.js'
import { MASTODON_TIMEOUT_MS } from './mastodon-instance.js'

// 401 revoked token, 403 disabled/unapproved login, 422 no user (Api::BaseController#require_user!).
const DEFINITIVE_REJECTIONS = new Set([401, 403, 422])

export interface VerifiedAccount { username?: string; role?: { name?: string; permissions?: unknown } | null }

// 'rejected': Mastodon refuses this token or its user. 'unknown': it couldn't
// be reached or answered with an error, which isn't evidence either way.
export type CredentialsCheck =
  | { result: 'account'; account: VerifiedAccount }
  | { result: 'rejected'; status: number }
  | { result: 'unknown'; reason: string }

// The one call that asks Mastodon who a token belongs to right now.
export async function verifyCredentials(instanceUrl: string, accessToken: string): Promise<CredentialsCheck> {
  let res: Awaited<ReturnType<typeof instanceFetch>>
  try {
    res = await instanceFetch(`${instanceUrl}/api/v1/accounts/verify_credentials`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(MASTODON_TIMEOUT_MS),
    })
  } catch (err) {
    return { result: 'unknown', reason: `unreachable (${err instanceof Error ? err.message : String(err)})` }
  }
  if (DEFINITIVE_REJECTIONS.has(res.status)) return { result: 'rejected', status: res.status }
  // 429, 5xx and anything else unexpected are transient.
  if (!res.ok) return { result: 'unknown', reason: `HTTP ${res.status}` }
  const account = await res.json().catch(() => null) as VerifiedAccount | null
  if (account == null || typeof account !== 'object') return { result: 'unknown', reason: 'unparseable response' }
  return { result: 'account', account }
}
