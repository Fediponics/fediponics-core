// Cross-tenant Fediponics app role (owner/admin/user) — not the Mastodon
// instance's own admin/moderator role, see the role-layers note in
// auth-roles.ts. One shared check so "which app_role counts as privileged"
// can't drift between call sites.
export function isAdminOrOwner(role: 'owner' | 'admin' | 'user' | undefined): boolean {
  return role === 'owner' || role === 'admin'
}
