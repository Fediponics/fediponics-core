import { describe, it, expect } from 'vitest'
import { tokenHasScope, tokenHasAnyWriteScope } from './scope.js'

describe('tokenHasScope', () => {
  it('returns false for null scope', () => {
    expect(tokenHasScope(null, 'read')).toBe(false)
  })
  it('returns false for undefined scope', () => {
    expect(tokenHasScope(undefined, 'read')).toBe(false)
  })
  it('matches an exact scope in a space-separated list', () => {
    expect(tokenHasScope('read write:statuses', 'read')).toBe(true)
    expect(tokenHasScope('read write:statuses', 'write:statuses')).toBe(true)
  })
  it('returns false when the needed scope is absent', () => {
    expect(tokenHasScope('read', 'write')).toBe(false)
  })
  it('write covers any write:* subscope', () => {
    expect(tokenHasScope('write', 'write:statuses')).toBe(true)
    expect(tokenHasScope('write', 'write:follows')).toBe(true)
    expect(tokenHasScope('write', 'write:media')).toBe(true)
  })
  it('write does not cover admin:write', () => {
    expect(tokenHasScope('write', 'admin:write')).toBe(false)
  })
  it('admin:write covers admin:write but not write:* subscopes', () => {
    expect(tokenHasScope('admin:write', 'admin:write')).toBe(true)
    expect(tokenHasScope('admin:write', 'write:statuses')).toBe(false)
  })
  it('handles extra whitespace in scope string', () => {
    expect(tokenHasScope('  read  write  ', 'write')).toBe(true)
  })
})

describe('tokenHasAnyWriteScope', () => {
  it('returns false for null', () => {
    expect(tokenHasAnyWriteScope(null)).toBe(false)
  })
  it('returns false for undefined', () => {
    expect(tokenHasAnyWriteScope(undefined)).toBe(false)
  })
  it('returns true for bare write scope', () => {
    expect(tokenHasAnyWriteScope('read write')).toBe(true)
  })
  it('returns true for write:* subscopes', () => {
    expect(tokenHasAnyWriteScope('read write:statuses')).toBe(true)
    expect(tokenHasAnyWriteScope('write:follows')).toBe(true)
  })
  it('returns true for admin:write', () => {
    expect(tokenHasAnyWriteScope('read admin:write')).toBe(true)
  })
  it('returns false for read-only scopes', () => {
    expect(tokenHasAnyWriteScope('read read:accounts read:statuses')).toBe(false)
  })
})
