import { describe, it, expect } from 'vitest'
import { countryFlag } from './countryFlag.js'

describe('countryFlag', () => {
  it('converts US to the US flag emoji', () => {
    expect(countryFlag('US')).toBe('🇺🇸')
  })
  it('converts DE to the German flag emoji', () => {
    expect(countryFlag('DE')).toBe('🇩🇪')
  })
  it('converts GB to the UK flag emoji', () => {
    expect(countryFlag('GB')).toBe('🇬🇧')
  })
  it('returns empty string for lowercase codes', () => {
    expect(countryFlag('us')).toBe('')
  })
  it('returns empty string for mixed case', () => {
    expect(countryFlag('Us')).toBe('')
  })
  it('returns empty string for a three-letter code', () => {
    expect(countryFlag('USA')).toBe('')
  })
  it('returns empty string for a single letter', () => {
    expect(countryFlag('U')).toBe('')
  })
  it('returns empty string for empty string', () => {
    expect(countryFlag('')).toBe('')
  })
  it('returns empty string for numeric codes', () => {
    expect(countryFlag('12')).toBe('')
  })
})
