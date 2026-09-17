import { describe, it, expect } from 'vitest'
import { passesLanguageGate } from './onboarding-language.js'

describe('passesLanguageGate', () => {
  it('passes any account when there is no target and no exclusions', () => {
    expect(passesLanguageGate(null, [], 'en')).toBe(true)
    expect(passesLanguageGate(null, [], null)).toBe(true)
  })

  it('target_locale only passes an exact (case-insensitive) match', () => {
    expect(passesLanguageGate('fr', [], 'fr')).toBe(true)
    expect(passesLanguageGate('fr', [], 'FR')).toBe(true)
    expect(passesLanguageGate('fr', [], 'en')).toBe(false)
    expect(passesLanguageGate('fr', [], null)).toBe(false)
  })

  it('excluded_locales blocks a matching (case-insensitive) account locale', () => {
    expect(passesLanguageGate(null, ['fr', 'de'], 'fr')).toBe(false)
    expect(passesLanguageGate(null, ['fr', 'de'], 'DE')).toBe(false)
    expect(passesLanguageGate(null, ['fr', 'de'], 'en')).toBe(true)
  })

  it('excluded_locales does not block an account with no locale set', () => {
    expect(passesLanguageGate(null, ['fr', 'de'], null)).toBe(true)
  })

  it('a target_locale that is also excluded never passes (contradiction is inert, not an error)', () => {
    expect(passesLanguageGate('fr', ['fr'], 'fr')).toBe(false)
  })
})
