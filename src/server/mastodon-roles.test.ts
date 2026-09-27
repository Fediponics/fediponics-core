import { describe, expect, it } from 'vitest'
import { parseRolePermissions, hasStaffPermissions, hasAdministratorPermission } from './mastodon-roles.js'

// Bitmasks as verify_credentials reports them (computed, incl. everyone's bits).
const REGULAR_USER = '65536'           // everyone role: invite_users only
const MODERATOR = '1308'               // default Moderator role
const MODERATOR_WITH_INVITES = '66844' // 1308 | invite_users
const ADMIN = '1'
const REPORTS_ONLY = '16'              // custom role: manage_reports alone

const staff = (permissions: unknown) => hasStaffPermissions(parseRolePermissions({ role: { permissions } }))

describe('hasStaffPermissions', () => {
  it('rejects a regular user, whose bitmask is non-zero (invite_users)', () => {
    expect(staff(REGULAR_USER)).toBe(false)
  })

  it('rejects an account with no permissions at all', () => {
    expect(staff('0')).toBe(false)
  })

  it('accepts the default Moderator role, with or without the everyone bits', () => {
    expect(staff(MODERATOR)).toBe(true)
    expect(staff(MODERATOR_WITH_INVITES)).toBe(true)
  })

  it('accepts an administrator', () => {
    expect(staff(ADMIN)).toBe(true)
  })

  it('rejects a custom role without manage_users', () => {
    expect(staff(REPORTS_ONLY)).toBe(false)
  })
})

describe('parseRolePermissions', () => {
  it('reads a missing role (non-Mastodon servers) as no permissions', () => {
    expect(parseRolePermissions({})).toBe(0n)
    expect(parseRolePermissions({ role: null })).toBe(0n)
  })

  it('reads malformed values as no permissions instead of throwing', () => {
    expect(parseRolePermissions({ role: { permissions: 'garbage' } })).toBe(0n)
    expect(parseRolePermissions({ role: { permissions: 1.5 } })).toBe(0n)
    expect(parseRolePermissions({ role: { permissions: { evil: true } } })).toBe(0n)
  })

  it('accepts a numeric value as well as the documented string', () => {
    expect(parseRolePermissions({ role: { permissions: 1308 } })).toBe(1308n)
  })
})

describe('hasAdministratorPermission', () => {
  it('is set only by the administrator bit', () => {
    expect(hasAdministratorPermission(parseRolePermissions({ role: { permissions: ADMIN } }))).toBe(true)
    expect(hasAdministratorPermission(parseRolePermissions({ role: { permissions: MODERATOR } }))).toBe(false)
  })
})
