import { describe, it, expect } from 'vitest'
import { scannerSaveBlocker } from './saveBlocker.ts'
import { MAX_REGEX_LINES } from '../../../shared/scanner-regex.ts'
import type { CustomKeywordGroupConfig } from '../../../shared/scanner-defaults.ts'

const base = {
  silenceEnabled: true, silenceThreshold: 40,
  freezeEnabled: true, freezeThreshold: 60,
  suspendEnabled: true, suspendThreshold: 80,
  customKeywordGroups: [] as CustomKeywordGroupConfig[],
}

const group = (words: string[], useRegex = true): CustomKeywordGroupConfig => ({
  id: 'g', label: 'Spam', enabled: true, score: 10, words, useRegex,
  targets: { displayName: true, bio: true, posts: true },
})

describe('scannerSaveBlocker', () => {
  it('allows ascending enabled thresholds', () => {
    expect(scannerSaveBlocker(base)).toBeNull()
  })

  it('blocks enabled thresholds out of order', () => {
    expect(scannerSaveBlocker({ ...base, freezeThreshold: 40 })).toMatch(/ascending order/)
  })

  it('ignores disabled thresholds when checking order', () => {
    expect(scannerSaveBlocker({ ...base, freezeEnabled: false, freezeThreshold: 10 })).toBeNull()
  })

  it('blocks an invalid regex pattern and names the line', () => {
    expect(scannerSaveBlocker({ ...base, customKeywordGroups: [group(['ok', '(unclosed'])] }))
      .toMatch(/"Spam" has an invalid regex pattern \(line 2/)
  })

  it('blocks a regex group over the line limit', () => {
    const words = Array.from({ length: MAX_REGEX_LINES + 1 }, (_, i) => `w${i}`)
    expect(scannerSaveBlocker({ ...base, customKeywordGroups: [group(words)] })).toMatch(/over the limit/)
  })

  it('skips groups that are not regex mode', () => {
    expect(scannerSaveBlocker({ ...base, customKeywordGroups: [group(['(unclosed'], false)] })).toBeNull()
  })
})
