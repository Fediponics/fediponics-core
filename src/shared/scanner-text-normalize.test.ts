import { describe, it, expect } from 'vitest'
import { normalizeForMatching } from './scanner-text-normalize.js'

describe('normalizeForMatching', () => {
  it('returns empty string for null/undefined/empty', () => {
    expect(normalizeForMatching(null)).toBe('')
    expect(normalizeForMatching(undefined)).toBe('')
    expect(normalizeForMatching('')).toBe('')
  })

  it('passes through plain ASCII (lowercased)', () => {
    expect(normalizeForMatching('Viagra')).toBe('viagra')
    expect(normalizeForMatching('Hello World')).toBe('hello world')
  })

  it('strips zero-width characters', () => {
    expect(normalizeForMatching('v​i‌a‍g⁠r﻿a')).toBe('viagra')
  })

  it('strips soft hyphen and bidi overrides', () => {
    expect(normalizeForMatching('vi­a‮gra')).toBe('viagra')
  })

  it('normalizes fullwidth Latin via NFKC', () => {
    expect(normalizeForMatching('ｖｉａｇｒａ')).toBe('viagra')
  })

  it('normalizes math italic / script alphabets via NFKC', () => {
    expect(normalizeForMatching('𝓋𝒾𝒶𝑔𝓇𝒶')).toBe('viagra')
    expect(normalizeForMatching('𝐯𝐢𝐚𝐠𝐫𝐚')).toBe('viagra')
  })

  it('strips combining marks (zalgo, accented characters)', () => {
    expect(normalizeForMatching('café')).toBe('cafe')
    expect(normalizeForMatching('café')).toBe('cafe')
    expect(normalizeForMatching('v́îãḡr̅ă')).toBe('viagra')
  })

  it('maps Cyrillic lookalikes to Latin', () => {
    // víаgra — Cyrillic а (U+0430)
    expect(normalizeForMatching('víа́gra')).toBe('viagra')
    // Mixed Cyrillic О, С → O, C
    expect(normalizeForMatching('РayРal')).toBe('paypal')
  })

  it('maps Greek lookalikes to Latin', () => {
    // Greek Ο (omicron) → O, ν → v
    expect(normalizeForMatching('Νike')).toBe('nike')
    expect(normalizeForMatching('Ροwer')).toBe('power')
  })

  it('combines multiple evasion tricks', () => {
    // Cyrillic а + zero-width + fullwidth + zalgo
    expect(normalizeForMatching('v​íа́gｒa')).toBe('viagra')
  })

  it('preserves non-confusable Cyrillic/Greek text', () => {
    // Letters with no Latin lookalike should remain (after NFKC), so genuine
    // Russian/Greek text isn't silently turned into garbage.
    expect(normalizeForMatching('Привет')).toContain('п')
    expect(normalizeForMatching('Здравствуй')).toContain('д')
  })

  it('handles domain-style evasion', () => {
    // Lookalike domain: pаypal.com with Cyrillic а
    expect(normalizeForMatching('pа́ypal.com')).toBe('paypal.com')
  })
})
