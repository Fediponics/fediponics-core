import { describe, it, expect, vi } from 'vitest'
import { registerScannerExtraSection, getScannerExtraSections, type ScannerExtraSection } from './scannerExtraSections.tsx'

describe('scannerExtraSections', () => {
  it('starts with no registered sections in a fresh module instance', async () => {
    vi.resetModules()
    const mod = await import('./scannerExtraSections.tsx')
    expect(mod.getScannerExtraSections()).toEqual([])
  })

  it('registers a section and returns it', () => {
    const section: ScannerExtraSection = () => null
    registerScannerExtraSection(section)
    expect(getScannerExtraSections()).toContain(section)
  })

  it('does not register the same section twice', () => {
    const before = getScannerExtraSections().length
    const section: ScannerExtraSection = () => null
    registerScannerExtraSection(section)
    registerScannerExtraSection(section)
    const after = getScannerExtraSections()
    expect(after.length).toBe(before + 1)
    expect(after.filter(s => s === section)).toHaveLength(1)
  })

  it('allows multiple distinct sections', () => {
    const before = getScannerExtraSections().length
    const a: ScannerExtraSection = () => null
    const b: ScannerExtraSection = () => null
    registerScannerExtraSection(a)
    registerScannerExtraSection(b)
    const after = getScannerExtraSections()
    expect(after.length).toBe(before + 2)
    expect(after).toContain(a)
    expect(after).toContain(b)
  })
})
