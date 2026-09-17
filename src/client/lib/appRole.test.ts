import { describe, it, expect } from 'vitest'
import { isAdminOrOwner } from './appRole.ts'

describe('isAdminOrOwner', () => {
  it('is true for owner and admin', () => {
    expect(isAdminOrOwner('owner')).toBe(true)
    expect(isAdminOrOwner('admin')).toBe(true)
  })

  it('is false for a regular user or an unset role', () => {
    expect(isAdminOrOwner('user')).toBe(false)
    expect(isAdminOrOwner(undefined)).toBe(false)
  })
})
