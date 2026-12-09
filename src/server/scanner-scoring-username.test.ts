import { describe, it, expect } from 'vitest'
import { scoreUsernameSignals, isSimilarUsername, scoreSimilarUsernames } from './scanner-scoring-username.js'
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
  const check = { enabled: true, score: 20 }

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
    expect(scoreSimilarUsernames('robert', batch, { enabled: true, score: 20, minLength: 6, strictness: 'normal' }).score).toBe(10)
    expect(scoreSimilarUsernames('robert', batch, { enabled: true, score: 20, minLength: 8, strictness: 'normal' }).score).toBe(0)
  })

  it('falls back to the defaults for invalid options', () => {
    const check = { enabled: true, score: 20, minLength: 0, strictness: 'wild' } as never
    expect(scoreSimilarUsernames('alex', ['alex', 'alexa'], check).score).toBe(0)
    expect(scoreSimilarUsernames('Victorinnoent', ['Victorinnoent', 'Victorinnocen'], check).score).toBe(10)
  })
})
