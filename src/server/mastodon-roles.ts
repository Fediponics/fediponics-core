// Mastodon UserRole::FLAGS. verify_credentials reports the computed bitmask,
// which includes the everyone role's invite_users bit, so non-zero ≠ staff.
const ADMINISTRATOR = 1n << 0n
const MANAGE_USERS = 1n << 10n

// Required to sign in. manage_users backs /api/v1/admin/accounts; the default Moderator role (1308) has it.
const STAFF_BITS = ADMINISTRATOR | MANAGE_USERS

// Missing role (non-Mastodon servers) or malformed value = no permissions.
export function parseRolePermissions(account: { role?: { permissions?: unknown } | null }): bigint {
  const raw = account.role?.permissions
  if (typeof raw !== 'string' && typeof raw !== 'number') return 0n
  try { return BigInt(raw) } catch { return 0n }
}

export function hasStaffPermissions(perms: bigint): boolean {
  return (perms & STAFF_BITS) !== 0n
}

export function hasAdministratorPermission(perms: bigint): boolean {
  return (perms & ADMINISTRATOR) !== 0n
}
