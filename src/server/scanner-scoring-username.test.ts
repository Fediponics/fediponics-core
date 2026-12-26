import { describe, it, expect } from 'vitest'
import {
  scoreUsernameSignals, isSimilarUsername, scoreSimilarUsernames, scoreUsernameTemplates, usernameTemplate, isNumberedUsernameMatch, scoreNumberedUsernames,
} from './scanner-scoring-username.js'
import { DEFAULT_USERNAME_SIGNALS } from '../shared/scanner-signal-configs.js'
import type { UsernameSignalsConfig } from '../shared/scanner-signal-configs.js'

const allOff = Object.fromEntries(
  Object.keys(DEFAULT_USERNAME_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
) as unknown as UsernameSignalsConfig

// username is lowercased before the call (matching scanner-scoring.ts).
// originalUsername preserves the original case for botPattern checks. When
// omitted it defaults to the pre-lowercase value passed as `username`, which
// means tests that don't care about case can skip the third argument.
function run(username: string, config: Partial<UsernameSignalsConfig>, originalUsername?: string) {
  return scoreUsernameSignals(
    username.toLowerCase(),
    originalUsername ?? username,
    { ...allOff, ...config }
  )
}

describe('scoreUsernameSignals — trailingDigits', () => {
  const cfg = { trailingDigits: { enabled: true, score: 25 } }

  it('scores full points for 6+ trailing digits', () => {
    const { score, reasons } = run('alice123456', cfg)
    expect(score).toBe(25)
    expect(reasons[0]).toMatch(/6\+ digits/)
  })

  it('scores ~72% for 4–5 trailing digits', () => {
    const { score, reasons } = run('alice1234', cfg)
    expect(score).toBe(Math.round(25 * 0.72))
    expect(reasons[0]).toMatch(/4\+ digits/)
  })

  it('scores ~32% for 2–3 trailing digits', () => {
    const { score, reasons } = run('alice12', cfg)
    expect(score).toBe(Math.round(25 * 0.32))
    expect(reasons[0]).toMatch(/ends with numbers/)
  })

  it('does not flag trailing single digit', () => {
    expect(run('alice1', cfg).score).toBe(0)
  })

  it('does not flag non-trailing digits', () => {
    expect(run('ali12ce', cfg).score).toBe(0)
  })

  it('does not flag when disabled', () => {
    expect(run('alice123456', { trailingDigits: { enabled: false, score: 25 } }).score).toBe(0)
  })
})

describe('scoreUsernameSignals — digitRatio', () => {
  const cfg = { digitRatio: { enabled: true, score: 20 } }

  it('scores full points when >50% of characters are digits', () => {
    // '123ab' — 3 of 5 = 60%
    const { score, reasons } = run('123ab', cfg)
    expect(score).toBe(20)
    expect(reasons[0]).toMatch(/>50%/)
  })

  it('scores ~50% when digit ratio is 36–50%', () => {
    // 'abc12' — 2 of 5 = 40%
    const { score, reasons } = run('abc12', cfg)
    expect(score).toBe(Math.round(20 * 0.5))
    expect(reasons[0]).toMatch(/high digit ratio/)
  })

  it('does not flag a low digit ratio', () => {
    // 'alice1' — 1 of 6 ≈ 17%
    expect(run('alice1', cfg).score).toBe(0)
  })

  it('does not flag when disabled', () => {
    expect(run('123ab', { digitRatio: { enabled: false, score: 20 } }).score).toBe(0)
  })
})

describe('scoreUsernameSignals — vowelRatio', () => {
  const cfg = { vowelRatio: { enabled: true, score: 25 } }

  it('scores full points when <10% of letters are vowels', () => {
    // 'bcdfghjklm' — 0 vowels of 10 = 0%
    const { score, reasons } = run('bcdfghjklm', cfg)
    expect(score).toBe(25)
    expect(reasons[0]).toMatch(/Almost no vowels/)
  })

  it('scores ~48% when vowel ratio is 10–19%', () => {
    // 'bcdfghjkla' — 1 vowel (a) of 10 = 10%, which is ≥10% but <20%
    const { score, reasons } = run('bcdfghjkla', cfg)
    expect(score).toBe(Math.round(25 * 0.48))
    expect(reasons[0]).toMatch(/Very few vowels/)
  })

  it('does not flag a username with normal vowel distribution', () => {
    // 'alice' — 3 vowels of 5 = 60%
    expect(run('alice', cfg).score).toBe(0)
  })

  it('skips the check when fewer than 5 letters', () => {
    // 'bcd' — 0 vowels but only 3 letters, below the minimum
    expect(run('bcd', cfg).score).toBe(0)
  })

  it('does not flag when disabled', () => {
    expect(run('bcdfghjklm', { vowelRatio: { enabled: false, score: 25 } }).score).toBe(0)
  })
})

describe('scoreUsernameSignals — hex', () => {
  const cfg = { hex: { enabled: true, score: 30 } }

  it('flags a username that is entirely 8+ hex chars', () => {
    const { score, reasons } = run('deadbeef12345678', cfg)
    expect(score).toBe(30)
    expect(reasons[0]).toMatch(/UUID or hex/)
  })

  it('flags a UUID-like pattern (4 hex - 4 hex)', () => {
    const { score, reasons } = run('a1b2-c3d4', cfg)
    expect(score).toBe(30)
    expect(reasons[0]).toMatch(/UUID or hex/)
  })

  it('does not flag a short hex-looking name (fewer than 8 chars)', () => {
    // 'cafe' is valid hex but only 4 chars
    expect(run('cafe', cfg).score).toBe(0)
  })

  it('does not flag a normal username that contains some hex chars', () => {
    expect(run('alice', cfg).score).toBe(0)
  })

  it('flags a hex run behind a short letter prefix', () => {
    for (const u of ['ms7788a59ecb77be6d', 'msaebbec938050e372', 'bp_0cf710b58930f4']) {
      expect(run(u, cfg).score, u).toBe(30)
    }
  })

  it('does not flag a prefixed hex run that is short, unmixed, or behind a long prefix', () => {
    for (const u of ['ms7788a59ecb', 'ms123456789012', 'johnny1234567890ab', 'gardener1984']) {
      expect(run(u, cfg).score, u).toBe(0)
    }
  })

  it('does not flag when disabled', () => {
    expect(run('deadbeef12345678', { hex: { enabled: false, score: 30 } }).score).toBe(0)
  })
})

describe('scoreUsernameSignals — length', () => {
  const cfg = { length: { enabled: true, score: 12 } }

  it('scores full points for username longer than 24 chars', () => {
    const { score, reasons } = run('a'.repeat(25), cfg)
    expect(score).toBe(12)
    expect(reasons[0]).toMatch(/Unusually long/)
  })

  it('scores ~50% for username 19–24 chars', () => {
    const { score, reasons } = run('a'.repeat(20), cfg)
    expect(score).toBe(Math.round(12 * 0.5))
    expect(reasons[0]).toMatch(/Long username/)
  })

  it('does not flag a username of 18 chars or fewer', () => {
    expect(run('a'.repeat(18), cfg).score).toBe(0)
  })

  it('does not flag when disabled', () => {
    expect(run('a'.repeat(25), { length: { enabled: false, score: 12 } }).score).toBe(0)
  })
})

describe('scoreUsernameSignals — consonantRun', () => {
  const cfg = { consonantRun: { enabled: true, score: 18 } }

  it('flags a username with a 5+ consecutive consonant run', () => {
    // 'bcdfghjkl' — 9 consecutive consonants
    const { score, reasons } = run('bcdfghjkl', cfg)
    expect(score).toBe(18)
    expect(reasons[0]).toMatch(/consonant run/)
  })

  it('does not flag when the run length is 4 or fewer', () => {
    // 'bcgh' — 4 consonants in a row (digits stripped first, so 'bc1gh' → 'bcgh')
    expect(run('bc1gh', cfg).score).toBe(0)
  })

  it('strips digits before checking for a consonant run', () => {
    // 'bcdf1ghjkl' → digits stripped → 'bcdfghjkl' (9 consecutive consonants) → flags
    const { score } = run('bcdf1ghjkl', cfg)
    expect(score).toBe(18)
  })

  it('does not flag a pronounceable username', () => {
    expect(run('alice', cfg).score).toBe(0)
  })

  it('does not flag when disabled', () => {
    expect(run('bcdfghjkl', { consonantRun: { enabled: false, score: 18 } }).score).toBe(0)
  })
})

describe('scoreUsernameSignals — botPattern', () => {
  const cfg = { botPattern: { enabled: true, score: 20 } }

  it('flags FirstName_LastName template (titlecase)', () => {
    const { score, reasons } = run('alice_smith', cfg, 'Alice_Smith')
    expect(score).toBe(20)
    expect(reasons[0]).toMatch(/FirstName_LastName/)
  })

  it('does not flag all-lowercase first_last (case-sensitive pattern)', () => {
    expect(run('alice_smith', cfg, 'alice_smith').score).toBe(0)
  })

  it('flags Name+NNxx template (e.g. Alice43nu)', () => {
    const { score, reasons } = run('alice43nu', cfg, 'Alice43nu')
    expect(score).toBe(Math.round(20 * 0.9)) // 0.9 = partial-score tier for NNxx pattern
    expect(reasons[0]).toMatch(/NNxx/)
  })

  it('does not flag a plain username', () => {
    expect(run('alice', cfg, 'alice').score).toBe(0)
  })

  it('does not flag when disabled', () => {
    expect(run('alice_smith', { botPattern: { enabled: false, score: 20 } }, 'Alice_Smith').score).toBe(0)
  })
})

describe('isSimilarUsername', () => {
  it('matches the reported Victorinnoent / Victorinnocen pair', () => {
    expect(isSimilarUsername('Victorinnoent', 'Victorinnocen')).toBe(true)
  })

  it('ignores digits and underscores', () => {
    expect(isSimilarUsername('victor_innocent', 'victorinnocent09')).toBe(true)
  })

  it('counts an adjacent swap as one edit', () => {
    expect(isSimilarUsername('margaret', 'magraret')).toBe(true)
  })

  it('allows only one edit for names under 10 letters', () => {
    expect(isSimilarUsername('michael', 'michaela')).toBe(true)
    expect(isSimilarUsername('michael', 'michelle')).toBe(false)
  })

  it('skips names under 6 letters', () => {
    expect(isSimilarUsername('alex1', 'alexa')).toBe(false)
    expect(isSimilarUsername('sam_1', 'sam_2')).toBe(false)
  })

  it('does not match unrelated names', () => {
    expect(isSimilarUsername('gardenfan', 'plantlover')).toBe(false)
  })
})

describe('scoreSimilarUsernames', () => {
  const check = { enabled: true, score: 20, matchTiers: [{ count: 1, score: 10 }, { count: 2, score: 20 }] }

  it('gives half score for one similar account and excludes itself', () => {
    const r = scoreSimilarUsernames('Victorinnoent', ['Victorinnoent', 'Victorinnocen', 'gardenfan'], check)
    expect(r.score).toBe(10)
    expect(r.signals).toEqual([{ key: 'similarUsername', score: 10, detail: '1' }])
    expect(r.reasons[0]).toBe('Username similar to another account in this scan batch (@Victorinnocen) (+10)')
  })

  it('gives full score for two or more and caps the listed names', () => {
    const batch = ['victorinno1', 'victorinno2', 'victorinno3', 'victorinno4', 'victorinno5']
    const r = scoreSimilarUsernames('victorinno1', batch, check)
    expect(r.score).toBe(20)
    expect(r.reasons[0]).toBe('Username similar to 4 other accounts in this scan batch (@victorinno2, @victorinno3, @victorinno4, +1 more) (+20)')
  })

  it('scores large clusters higher with the default tiers', () => {
    const batch = [11, 14, 17, 22, 26, 28, 32, 33, 35, 36, 38].map((n) => `namo${n}lotus`)
    expect(scoreSimilarUsernames('namo14lotus', batch, { enabled: true, score: 20 }).score).toBe(35)
    const big = Array.from({ length: 16 }, (_, n) => `namo${n + 10}lotus`)
    expect(scoreSimilarUsernames('namo10lotus', big, { enabled: true, score: 20 }).score).toBe(50)
  })

  it('scores nothing when disabled or alone', () => {
    expect(scoreSimilarUsernames('victorinnoent', ['victorinnoent', 'victorinnocen'], { enabled: false, score: 20 }).score).toBe(0)
    expect(scoreSimilarUsernames('victorinnoent', ['victorinnoent'], check).score).toBe(0)
  })
})

describe('isSimilarUsername — options', () => {
  it('respects the minimum length', () => {
    expect(isSimilarUsername('robert', 'roberta', { minLength: 6, strictness: 'normal' })).toBe(true)
    expect(isSimilarUsername('robert', 'roberta', { minLength: 8, strictness: 'normal' })).toBe(false)
    expect(isSimilarUsername('alex', 'alexa', { minLength: 4, strictness: 'normal' })).toBe(true)
  })

  it('allows 1 edit when strict, even for long names', () => {
    expect(isSimilarUsername('Victorinnoent', 'Victorinnocen', { minLength: 6, strictness: 'strict' })).toBe(false)
    expect(isSimilarUsername('victorinnocent', 'victorinnocen', { minLength: 6, strictness: 'strict' })).toBe(true)
  })

  it('allows 2 edits when loose, and 3 for names of 12+ letters', () => {
    expect(isSimilarUsername('margaret', 'margrit', { minLength: 6, strictness: 'loose' })).toBe(true)
    expect(isSimilarUsername('margaret', 'margrit', { minLength: 6, strictness: 'normal' })).toBe(false)
    expect(isSimilarUsername('victorinnocent', 'viktorinocenz', { minLength: 6, strictness: 'loose' })).toBe(true)
    expect(isSimilarUsername('victorinnocent', 'viktorinocenz', { minLength: 6, strictness: 'normal' })).toBe(false)
  })
})

describe('scoreSimilarUsernames — options', () => {
  it('uses the configured options', () => {
    const batch = ['robert', 'roberta']
    expect(scoreSimilarUsernames('robert', batch, { enabled: true, score: 20, minLength: 6, strictness: 'normal' as const, matchTiers: [{ count: 1, score: 10 }] }).score).toBe(10)
    expect(scoreSimilarUsernames('robert', batch, { enabled: true, score: 20, minLength: 8, strictness: 'normal' as const, matchTiers: [{ count: 1, score: 10 }] }).score).toBe(0)
  })

  it('falls back to the defaults for invalid options', () => {
    const check = { enabled: true, score: 20, minLength: 0, strictness: 'wild', matchTiers: [{ count: 1, score: 10 }] } as never
    expect(scoreSimilarUsernames('alex', ['alex', 'alexa'], check).score).toBe(0)
    expect(scoreSimilarUsernames('Victorinnoent', ['Victorinnoent', 'Victorinnocen'], check).score).toBe(10)
  })

  it('scores by match tiers when set', () => {
    const check = { enabled: true, score: 30, minLength: 6, strictness: 'normal' as const, matchTiers: [{ count: 1, score: 30 }] }
    expect(scoreSimilarUsernames('Victorinnoent', ['Victorinnoent', 'Victorinnocen'], check).score).toBe(30)
  })
})

describe('usernameTemplate', () => {
  it('splits a short prefix from a random hex or digit tail', () => {
    expect(usernameTemplate('ms7788a59ecb77be6d')).toEqual({ name: 'ms7788a59ecb77be6d', split: 2, kind: 'hex' })
    expect(usernameTemplate('user20481937')).toEqual({ name: 'user20481937', split: 4, kind: 'digits' })
  })

  it('keeps a hex tail that happens to end in digits as hex', () => {
    expect(usernameTemplate('ms7788a59e12345678')).toEqual({ name: 'ms7788a59e12345678', split: 2, kind: 'hex' })
    expect(usernameTemplate('ms7788a59e12345678', { ...DEFAULT_USERNAME_SIGNALS.usernameTemplate, digitTails: false })).not.toBeNull()
  })

  it('reads a name followed by digits as a digit tail, not hex', () => {
    expect(usernameTemplate('abe12345678')).toEqual({ name: 'abe12345678', split: 3, kind: 'digits' })
  })

  it('ignores names without a long random tail, or with a long prefix', () => {
    for (const u of ['alice', 'gardener1984', 'msfacade', 'ms7788a5', 'tomatogrower1a2b3c4d']) expect(usernameTemplate(u), u).toBeNull()
  })
})

describe('scoreUsernameTemplates', () => {
  const check = { enabled: true, score: 25, matchTiers: [{ count: 1, score: 13 }, { count: 2, score: 25 }] }
  const batch = ['ms7788a59ecb77be6d', 'ms39d1c825160ea8a0', 'msc0cf710b58930f48', 'alice', 'ms6c07b2110ec689a6x']

  it('gives full score with 2+ others and names the shared prefix', () => {
    const { score, reasons, signals } = scoreUsernameTemplates('ms7788a59ecb77be6d', batch, check)
    expect(score).toBe(25)
    expect(reasons[0]).toBe('Username follows the same template as 2 other accounts in this scan batch ("ms" + 16 random hex characters: @ms39d1c825160ea8a0, @msc0cf710b58930f48) (+25)')
    expect(signals).toEqual([{ key: 'usernameTemplate', score: 25, detail: '2' }])
  })

  it('gives half score with one other', () => {
    expect(scoreUsernameTemplates('ms7788a59ecb77be6d', ['ms7788a59ecb77be6d', 'ms39d1c825160ea8a0'], check).score).toBe(13)
  })

  it('scores by the highest match tier reached', () => {
    const tiered = { ...check, matchTiers: [{ count: 3, score: 40 }, { count: 1, score: 5 }] }
    const ms = ['ms7788a59ecb77be6d', 'ms39d1c825160ea8a0', 'msc0cf710b58930f48', 'ms6c07b2110ec689a6']
    expect(scoreUsernameTemplates(ms[0], ms.slice(0, 2), tiered).score).toBe(5)
    expect(scoreUsernameTemplates(ms[0], ms.slice(0, 3), tiered).score).toBe(5)
    expect(scoreUsernameTemplates(ms[0], ms, tiered).score).toBe(40)
    expect(scoreUsernameTemplates(ms[0], ms.slice(0, 2), { ...check, matchTiers: [{ count: 2, score: 30 }] }).score).toBe(0)
  })

  it('defaults to half score at 2 others and full at 4, also when tiers are invalid', () => {
    const ms = ['ms7788a59ecb77be6d', 'ms39d1c825160ea8a0', 'msc0cf710b58930f48', 'ms6c07b2110ec689a6', 'ms0a1b2c3d4e5f6a7b']
    for (const c of [{ enabled: true, score: 25 }, { ...check, matchTiers: [{ count: 0, score: 40 }] }]) {
      expect(scoreUsernameTemplates(ms[0], ms.slice(0, 2), c).score).toBe(0)
      expect(scoreUsernameTemplates(ms[0], ms.slice(0, 3), c).score).toBe(13)
      expect(scoreUsernameTemplates(ms[0], ms.slice(0, 4), c).score).toBe(13)
      expect(scoreUsernameTemplates(ms[0], ms, c).score).toBe(25)
    }
  })

  it('still matches when the prefix letters change', () => {
    const { score, reasons } = scoreUsernameTemplates('bp7788a59ecb77be6d', ['ms39d1c825160ea8a0', 'xy0cf710b58930f48a'], check)
    expect(score).toBe(25)
    expect(reasons[0]).toMatch(/\(2 characters \+ 16 random hex characters:/)
  })

  it('still matches when a new prefix letter happens to be hex', () => {
    const batch2 = ['ms39d1c825160ea8a0', 'ad0cf710b58930f48a', 'mc6c07b2110ec689a6']
    expect(scoreUsernameTemplates('ad0cf710b58930f48a', batch2, check).score).toBe(25)
    expect(scoreUsernameTemplates('ms39d1c825160ea8a0', batch2, check).score).toBe(25)
  })

  it('keeps a hex tail ending in digits in its group', () => {
    expect(scoreUsernameTemplates('ms7788a59e12345678', batch, check).score).toBe(25)
  })

  it('needs the same prefix for digit tails, so names with birthdates don\'t group', () => {
    expect(scoreUsernameTemplates('anna19900512', ['mark19871203', 'jane19950817'], check).score).toBe(0)
    expect(scoreUsernameTemplates('user20481937', ['user93017462', 'user55120938'], check).score).toBe(25)
  })

  it('does not match a different tail length, kind, or the account itself', () => {
    expect(scoreUsernameTemplates('ms7788a59ecb77be6d', ['MS7788a59ecb77be6d', 'ms39d1c825160ea8', 'ms1234567890123456'], check).score).toBe(0)
  })

  it('scores nothing when disabled or missing', () => {
    expect(scoreUsernameTemplates('ms7788a59ecb77be6d', batch, { enabled: false, score: 25 }).score).toBe(0)
    expect(scoreUsernameTemplates('ms7788a59ecb77be6d', batch, undefined).score).toBe(0)
  })
})

describe('scoreUsernameTemplates — options', () => {
  const base = { ...DEFAULT_USERNAME_SIGNALS.usernameTemplate, score: 20, matchTiers: [{ count: 2, score: 20 }] }
  const ms = ['ms7788a59ecb77be6d', 'ms39d1c825160ea8a0', 'msc0cf710b58930f48']
  const rotated = ['bp7788a59ecb77be6d', 'zz39d1c825160ea8a0', 'qw0cf710b58930f48a']

  it('exact prefix matching only groups identical prefixes', () => {
    const exact = { ...base, prefixMatch: 'exact' as const }
    expect(scoreUsernameTemplates(ms[0], ms, exact).score).toBe(20)
    expect(scoreUsernameTemplates(rotated[0], rotated, exact).score).toBe(0)
    expect(scoreUsernameTemplates(rotated[0], rotated, base).score).toBe(20)
  })

  it('skips tails shorter than the minimum tail length', () => {
    const short = ['ms7788a59e', 'ms39d1c825', 'msc0cf710b']
    expect(scoreUsernameTemplates(short[0], short, base).score).toBe(20)
    expect(scoreUsernameTemplates(short[0], short, { ...base, minTailLength: 12 }).score).toBe(0)
  })

  it('groups short hex tails at the default tail length', () => {
    const techref = ['techrefe19cb', 'techref573af', 'techref0b4e1']
    expect(scoreUsernameTemplates(techref[0], techref, base).score).toBe(20)
  })

  it('skips prefixes longer than the maximum prefix length', () => {
    const crypto = ['crypto7a1b2c3d4e5f', 'crypto0e9d8c7b6a5f', 'crypto5f4e3d2c1b0a']
    expect(scoreUsernameTemplates(crypto[0], crypto, base).score).toBe(20)
    expect(scoreUsernameTemplates(crypto[0], crypto, { ...base, maxPrefixLength: 4 }).score).toBe(0)
    expect(scoreUsernameTemplates(ms[0], ms, { ...base, maxPrefixLength: 0 }).score).toBe(0)
  })

  it('counts only the enabled tail kinds', () => {
    const digits = ['user20481937', 'user93017462', 'user55120938']
    expect(scoreUsernameTemplates(digits[0], digits, { ...base, digitTails: false }).score).toBe(0)
    expect(scoreUsernameTemplates(ms[0], ms, { ...base, digitTails: false }).score).toBe(20)
    expect(scoreUsernameTemplates(ms[0], ms, { ...base, hexTails: false }).score).toBe(0)
    expect(scoreUsernameTemplates(digits[0], digits, { ...base, hexTails: false }).score).toBe(20)
  })

  it('falls back to the defaults for invalid options', () => {
    const check = { enabled: true, score: 20, minTailLength: 99, maxPrefixLength: -1, prefixMatch: 'fuzzy', hexTails: 'yes', matchTiers: [{ count: 2, score: 20 }] } as never
    expect(scoreUsernameTemplates(ms[0], ms, check).score).toBe(20)
  })
})

describe('isNumberedUsernameMatch', () => {
  it('matches names that differ only in their digits or underscores', () => {
    expect(isNumberedUsernameMatch('namo35lotus', 'namo38lotus')).toBe(true)
    expect(isNumberedUsernameMatch('Namo35Lotus', 'namo_7_lotus')).toBe(true)
    expect(isNumberedUsernameMatch('gardener1987', 'gardener42')).toBe(true)
    // Different numbers, though their digits run together the same.
    expect(isNumberedUsernameMatch('namo1lotus23', 'namo12lotus3')).toBe(true)
  })

  it('needs different digits in both names and 6+ letters', () => {
    expect(isNumberedUsernameMatch('namolotus', 'namo38lotus')).toBe(false)
    expect(isNumberedUsernameMatch('namo_lotus', 'namolotus')).toBe(false)
    expect(isNumberedUsernameMatch('namo35lotus', 'NAMO35LOTUS')).toBe(false)
    expect(isNumberedUsernameMatch('namo35lotus', 'namo_35_lotus')).toBe(false)
    expect(isNumberedUsernameMatch('anna1990', 'anna1992')).toBe(false)
    // The same number in another place isn't a series.
    expect(isNumberedUsernameMatch('namo35lotus', 'namolotus35')).toBe(false)
    expect(isNumberedUsernameMatch('gardener1', '1gardener')).toBe(false)
    expect(isNumberedUsernameMatch('namo35lotus', 'namolotus36')).toBe(false)
    // Zero padding is the same number.
    expect(isNumberedUsernameMatch('gardener1', 'gardener01')).toBe(false)
    expect(isNumberedUsernameMatch('gardener01', 'gardener02')).toBe(true)
  })

  it('does not match names whose letters differ', () => {
    expect(isNumberedUsernameMatch('namo35lotus', 'namo38dharma')).toBe(false)
    expect(isNumberedUsernameMatch('namo35lotus', 'namo38lotsu')).toBe(false)
  })
})

describe('scoreNumberedUsernames', () => {
  const check = { enabled: true, score: 30 }
  const lotus = [11, 14, 17, 22, 26, 28, 32, 33, 35, 36, 38].map((n) => `namo${n}lotus`)

  it('scores by default tiers and lists a few matches', () => {
    const r = scoreNumberedUsernames('namo14lotus', lotus, check)
    expect(r.score).toBe(45)
    expect(r.signals).toEqual([{ key: 'numberedUsername', score: 45, detail: '10' }])
    expect(r.reasons[0]).toBe('Username matches 10 other accounts in this scan batch except for its numbers (@namo11lotus, @namo17lotus, @namo22lotus, +7 more) (+45)')
    expect(scoreNumberedUsernames('namo14lotus', lotus.slice(0, 3), check).score).toBe(10)
    expect(scoreNumberedUsernames('namo14lotus', lotus.slice(0, 5), check).score).toBe(20)
    expect(scoreNumberedUsernames('namo10lotus', Array.from({ length: 16 }, (_, n) => `namo${n + 10}lotus`), check).score).toBe(60)
  })

  it('uses saved tiers', () => {
    expect(scoreNumberedUsernames('namo14lotus', lotus, { ...check, matchTiers: [{ count: 1, score: 70 }] }).score).toBe(70)
  })

  it('scores nothing when disabled, missing, alone or below every tier', () => {
    expect(scoreNumberedUsernames('namo14lotus', lotus, { enabled: false, score: 30 }).score).toBe(0)
    expect(scoreNumberedUsernames('namo14lotus', lotus, undefined).score).toBe(0)
    expect(scoreNumberedUsernames('namo14lotus', ['namo14lotus'], check).score).toBe(0)
    expect(scoreNumberedUsernames('namo14lotus', ['namo14lotus', 'namo11lotus'], check).score).toBe(0)
  })
})
