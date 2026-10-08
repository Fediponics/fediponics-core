import { instanceFetch } from './ssrf.js'
import { parseRolePermissions, hasAdministratorPermission } from './mastodon-roles.js'

const VERIFY_TIMEOUT_MS = 10_000

// 'token_rejected': Mastodon no longer accepts the token (revoked), so the
// user can prove their role again by signing in. 'unknown': Mastodon
// couldn't be reached or answered with an error, which isn't evidence
// either way.
export type AdministratorCheck = 'admin' | 'not_admin' | 'token_rejected' | 'unknown'

// Asks Mastodon whether the token's account holds the Administrator
// permission right now.
export async function checkAdministratorPermission(instanceUrl: string, accessToken: string): Promise<AdministratorCheck> {
  try {
    const verify = await instanceFetch(`${instanceUrl}/api/v1/accounts/verify_credentials`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    })
    if (verify.status === 401) return 'token_rejected'
    // 403 disabled login, 422 no user.
    if (verify.status === 403 || verify.status === 422) return 'not_admin'
    if (!verify.ok) return 'unknown'
    const account = await verify.json() as { role?: { permissions?: unknown } | null }
    return hasAdministratorPermission(parseRolePermissions(account)) ? 'admin' : 'not_admin'
  } catch {
    return 'unknown'
  }
}

// null = no evidence either way.
export async function holdsAdministratorPermission(instanceUrl: string, accessToken: string): Promise<boolean | null> {
  const check = await checkAdministratorPermission(instanceUrl, accessToken)
  return check === 'unknown' ? null : check === 'admin'
}
