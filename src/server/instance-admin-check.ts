import { parseRolePermissions, hasAdministratorPermission, hasStaffPermissions } from './mastodon-roles.js'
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


// Like checkAdministratorPermission, for any staff role (administrator or
// moderator). 'not_staff' only when Mastodon names the account's role and it
// has no staff permission. Every refusal (revoked token, disabled login, or a
// firewall answering 403) is 'token_rejected', which signing in again settles,
// so a transient 403 can never be mistaken for a lost role.
export type StaffCheck = 'staff' | 'not_staff' | 'token_rejected' | 'unknown'

export async function checkStaffRole(instanceUrl: string, accessToken: string): Promise<StaffCheck> {
  const check = await verifyCredentials(instanceUrl, accessToken)
  if (check.result === 'unknown') return 'unknown'
  if (check.result === 'rejected') return 'token_rejected'
  return hasStaffPermissions(parseRolePermissions(check.account)) ? 'staff' : 'not_staff'
}
