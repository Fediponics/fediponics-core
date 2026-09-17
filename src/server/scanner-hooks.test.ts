import { describe, it, expect, afterEach } from 'vitest'
import { setScannerScoringHook, getScannerScoringHook, type ScannerScoringHook } from './scanner-hooks.js'

afterEach(() => setScannerScoringHook(null))

describe('scanner-hooks', () => {
  it('returns null when no hook is registered', () => {
    expect(getScannerScoringHook()).toBeNull()
  })

  it('returns the registered hook', () => {
    const hook: ScannerScoringHook = { scoreBatch: async () => new Map() }
    setScannerScoringHook(hook)
    expect(getScannerScoringHook()).toBe(hook)
  })

  it('replaces a previously registered hook', () => {
    const first: ScannerScoringHook = { scoreBatch: async () => new Map() }
    const second: ScannerScoringHook = { scoreBatch: async () => new Map() }
    setScannerScoringHook(first)
    setScannerScoringHook(second)
    expect(getScannerScoringHook()).toBe(second)
  })

  it('can be cleared back to null', () => {
    setScannerScoringHook({ scoreBatch: async () => new Map() })
    setScannerScoringHook(null)
    expect(getScannerScoringHook()).toBeNull()
  })
})
