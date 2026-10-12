import { parseRolePermissions, hasAdministratorPermission } from './mastodon-roles.js'
import { verifyCredentials } from './mastodon-verify-credentials.js'

// 'token_rejected': Mastodon no longer accepts the token (revoked), so the
// user can prove their role again by signing in. 'unknown': Mastodon
// couldn't be reached or answered with an error, which isn't evidence
// either way.
export type AdministratorCheck = 'admin' | 'not_admin' | 'token_rejected' | 'unknown'

// Asks Mastodon whether the token's account holds the Administrator
// permission right now.
export async function checkAdministratorPermission(instanceUrl: string, accessToken: string): Promise<AdministratorCheck> {
  const check = await verifyCredentials(instanceUrl, accessToken)
  if (check.result === 'unknown') return 'unknown'
  // 403 disabled login and 422 no user are an answer; a 401 can be fixed by signing in.
  if (check.result === 'rejected') return check.status === 401 ? 'token_rejected' : 'not_admin'
  return hasAdministratorPermission(parseRolePermissions(check.account)) ? 'admin' : 'not_admin'
}

// null = no evidence either way.
export async function holdsAdministratorPermission(instanceUrl: string, accessToken: string): Promise<boolean | null> {
  const check = await checkAdministratorPermission(instanceUrl, accessToken)
  return check === 'unknown' ? null : check === 'admin'
}
