import { describe, it, expect } from 'vitest'
import { normalizeForMatching, makeDualMatcher, decorativeScriptStats, isDecorativeLetter, DECORATIVE_MIN_LETTERS } from './scanner-text-normalize.js'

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

  it('folds Vietnamese đ/Đ to d/D', () => {
    // đ is a distinct base letter (U+0111), not d + combining mark, so NFKD
    // alone does not decompose it.
    expect(normalizeForMatching('đầu tư')).toBe('dau tu')
    expect(normalizeForMatching('đặt hàng')).toBe('dat hang')
    expect(normalizeForMatching('tiền điện tử')).toBe('tien dien tu')
  })
})

describe('makeDualMatcher', () => {
  describe('match()', () => {
    it('throws when pattern lacks /g flag', () => {
      const m = makeDualMatcher('hello')
      expect(() => m.match(/hello/)).toThrow('requires a /g-flagged pattern')
    })

    it('returns plain-text matches with homoglyph: false', () => {
      const m = makeDualMatcher('buy viagra now')
      const { matches, homoglyph } = m.match(/viagra/g)
      expect(matches).toEqual(['viagra'])
      expect(homoglyph).toBe(false)
    })

    it('detects homoglyph match and sets homoglyph: true', () => {
      // Cyrillic 'а' in viаgra — simple lowercase pass misses it
      const m = makeDualMatcher('viаgra')
      const { matches, homoglyph } = m.match(/viagra/g)
      expect(matches).toEqual(['viagra'])
      expect(homoglyph).toBe(true)
    })

    it('returns empty matches when pattern does not match', () => {
      const m = makeDualMatcher('hello world')
      const { matches, homoglyph } = m.match(/viagra/g)
      expect(matches).toEqual([])
      expect(homoglyph).toBe(false)
    })

    it('counts both simple and homoglyph occurrences', () => {
      // One plain "viagra" + one Cyrillic-а "viаgra" = 2 matches total
      const m = makeDualMatcher('viagra viаgra')
      const { matches, homoglyph } = m.match(/viagra/g)
      expect(matches).toHaveLength(2)
      expect(homoglyph).toBe(true)
    })
  })

  describe('test()', () => {
    it('returns matched: true and homoglyph: false for plain match', () => {
      const m = makeDualMatcher('buy cheap meds')
      expect(m.test(/cheap/)).toEqual({ matched: true, homoglyph: false })
    })

    it('returns matched: true and homoglyph: true for homoglyph-only match', () => {
      const m = makeDualMatcher('viаgra')
      expect(m.test(/viagra/)).toEqual({ matched: true, homoglyph: true })
    })

    it('returns matched: false and homoglyph: false when no match', () => {
      const m = makeDualMatcher('nothing here')
      expect(m.test(/viagra/)).toEqual({ matched: false, homoglyph: false })
    })
  })

  describe('homoglyphMatchingEnabled: false', () => {
    it('does not match Cyrillic lookalikes and never sets homoglyph: true', () => {
      const m = makeDualMatcher('viаgra', { homoglyphMatchingEnabled: false })
      expect(m.test(/viagra/)).toEqual({ matched: false, homoglyph: false })
    })
  })
})

describe('decorativeScriptStats', () => {
  it('returns zeroes for null/undefined/empty', () => {
    expect(decorativeScriptStats(null)).toEqual({ decorative: 0, total: 0, ratio: 0, samples: [] })
    expect(decorativeScriptStats('')).toEqual({ decorative: 0, total: 0, ratio: 0, samples: [] })
  })

  it('scores plain ASCII text as 0', () => {
    expect(decorativeScriptStats('Fancy Name').ratio).toBe(0)
  })

  it('does not count accented Latin as decorative', () => {
    expect(decorativeScriptStats('café résumé').decorative).toBe(0)
  })

  it('does not count native non-Latin scripts as decorative', () => {
    expect(decorativeScriptStats('Привет мир').ratio).toBe(0)   // Cyrillic
    expect(decorativeScriptStats('Καλημέρα κόσμε').ratio).toBe(0) // Greek
    expect(decorativeScriptStats('こんにちは世界').ratio).toBe(0)  // Japanese
  })

  it('does not count flag emoji (regional indicators) as decorative', () => {
    expect(decorativeScriptStats('🇺🇸🇬🇧').decorative).toBe(0)
  })

  it('scores math alphanumeric text as fully decorative', () => {
    // 𝗙𝗔𝗡𝗖𝗬 — mathematical sans-serif bold
    expect(decorativeScriptStats('𝗙𝗔𝗡𝗖𝗬').ratio).toBe(1)
  })

  it('scores fullwidth text as fully decorative', () => {
    expect(decorativeScriptStats('Ｆａｎｃｙ').ratio).toBe(1)
  })

  it('scores small-caps text as fully decorative', () => {
    // ꜰᴀɴᴄʏ — Latin small capitals (NFKD does not fold these)
    expect(decorativeScriptStats('ꜰᴀɴᴄʏ').ratio).toBe(1)
  })

  it('scores Canadian-syllabics faux-Latin as fully decorative', () => {
    expect(decorativeScriptStats('ᖴᗩᑎᑕ').ratio).toBe(1)
  })

  it('scores Letterlike-Symbols script/fraktur letters as decorative', () => {
    // ℱℛℰℰ = FREE, built from Letterlike Symbols (the "holes" in the math block)
    expect(decorativeScriptStats('ℱℛℰℰ').ratio).toBe(1)
  })

  it('does not count non-letter Letterlike symbols (™, №) as decorative', () => {
    expect(isDecorativeLetter('™')).toBe(false)
    expect(isDecorativeLetter('№')).toBe(false)
    // A plain word with a trademark sign stays well below threshold
    expect(decorativeScriptStats('Acme™').ratio).toBe(0)
  })

  it('keeps a stray stylized character to a low ratio', () => {
    // One decorative letter among plain text should not read as a decorative font
    expect(decorativeScriptStats('Hello 𝓐').ratio).toBeLessThan(0.2)
  })

  it('exposes a minimum-letter constant for the scorer gate', () => {
    expect(DECORATIVE_MIN_LETTERS).toBeGreaterThanOrEqual(1)
  })

  it('collects up to 4 distinct sample characters', () => {
    const s = decorativeScriptStats('𝗔𝗔𝗕𝗖𝗗𝗘')
    expect(s.samples).toHaveLength(4)
    expect(new Set(s.samples).size).toBe(4)
  })
})

describe('isDecorativeLetter', () => {
  it('flags stylized letters and ignores plain/accented/native ones', () => {
    expect(isDecorativeLetter('𝓐')).toBe(true)   // math script
    expect(isDecorativeLetter('Ａ')).toBe(true)   // fullwidth
    expect(isDecorativeLetter('ᴀ')).toBe(true)   // small cap
    expect(isDecorativeLetter('ℱ')).toBe(true)   // Letterlike script F
    expect(isDecorativeLetter('A')).toBe(false)  // plain ASCII
    expect(isDecorativeLetter('é')).toBe(false)  // accented Latin
    expect(isDecorativeLetter('д')).toBe(false)  // Cyrillic
  })
})
