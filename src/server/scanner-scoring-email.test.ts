import { describe, it, expect } from 'vitest'
import { normalizeEmail, scoreEmailSignals } from './scanner-scoring-email.js'
import { DEFAULT_EMAIL_SIGNALS } from '../shared/scanner-signal-configs.js'
import type { EmailSignalsConfig } from '../shared/scanner-signal-configs.js'

describe('normalizeEmail', () => {
  it('strips + subaddress tag from local part', () => {
    expect(normalizeEmail('user+tag@example.com')).toBe('user@example.com')
  })

  it('returns email unchanged when no + is present', () => {
    expect(normalizeEmail('user@example.com')).toBe('user@example.com')
  })

  it('strips only through the first +, discarding everything after it', () => {
    expect(normalizeEmail('user+a+b@example.com')).toBe('user@example.com')
  })

  it('preserves the domain exactly (case and all labels)', () => {
    expect(normalizeEmail('user+tag@Sub.DOMAIN.example.co.uk')).toBe('user@Sub.DOMAIN.example.co.uk')
  })

  it('returns input unchanged when no @ is present', () => {
    expect(normalizeEmail('notanemail')).toBe('notanemail')
  })

  it('returns empty string unchanged', () => {
    expect(normalizeEmail('')).toBe('')
  })
})

const allOff = Object.fromEntries(
  Object.keys(DEFAULT_EMAIL_SIGNALS).map((k) => [k, { enabled: false, score: 0 }])
) as unknown as EmailSignalsConfig

// scoreEmailSignals expects a pre-normalized email; runEmail mirrors what the
// scanner does: normalize first, then score.
function runEmail(
  email: string,
  config: Partial<EmailSignalsConfig>,
  opts: Parameters<typeof scoreEmailSignals>[0]['opts'] = {}
) {
  return scoreEmailSignals({
    email: normalizeEmail(email),
    ipqsEmail: null,
    dnsResult: null,
    opts,
    emailSignalConfig: { ...allOff, ...config },
  })
}

describe('scoreEmailSignals — signals operate on stripped local part', () => {
  it('does not flag localDigits when digits are only in the + tag', () => {
    // normalizeEmail strips '+123456', leaving local part 'alice' → no digit flag
    const { score, reasons } = runEmail('alice+123456@gmail.com', {
      localDigits: { enabled: true, score: 30 },
    })
    expect(score).toBe(0)
    expect(reasons.some(r => r.includes('digit'))).toBe(false)
  })

  it('still flags localDigits when digits appear before the + in the real local part', () => {
    const { reasons } = runEmail('alice123456+tag@gmail.com', {
      localDigits: { enabled: true, score: 30 },
    })
    expect(reasons.some(r => r.includes('digit'))).toBe(true)
  })

  it('does not flag localVowelRatio when consonant-heavy string is only in the + tag', () => {
    // normalizeEmail strips '+zzzzzzz', leaving 'john' (4 letters < 6-letter minimum → check skipped)
    const { score, reasons } = runEmail('john+zzzzzzz@gmail.com', {
      localVowelRatio: { enabled: true, score: 25 },
    })
    expect(score).toBe(0)
    expect(reasons.some(r => r.includes('vowel'))).toBe(false)
  })

  it('still applies domain-based TLD check after stripping tag (domain is unaffected)', () => {
    const { reasons } = runEmail(
      'user+tag@example.xyz',
      {},
      { suspiciousTlds: { enabled: true, score: 30, tlds: new Set(['xyz']) } }
    )
    expect(reasons.some(r => r.includes('Suspicious email TLD'))).toBe(true)
  })
})

describe('scoreEmailSignals — localDigits scoring tiers', () => {
  const baseScore = 30

  it('awards full score for 6+ consecutive digits', () => {
    const { score, reasons } = runEmail('user123456@example.com', {
      localDigits: { enabled: true, score: baseScore },
    })
    expect(score).toBe(baseScore)
    expect(reasons.some(r => r.includes('6+'))).toBe(true)
  })

  it('awards ~67% score for exactly 4 consecutive digits', () => {
    const { score, reasons } = runEmail('user1234@example.com', {
      localDigits: { enabled: true, score: baseScore },
    })
    expect(score).toBe(Math.round(baseScore * 0.67))
    expect(reasons.some(r => r.includes('4+'))).toBe(true)
  })

  it('awards ~33% score for exactly 2 consecutive digits', () => {
    const { score, reasons } = runEmail('user12@example.com', {
      localDigits: { enabled: true, score: baseScore },
    })
    expect(score).toBe(Math.round(baseScore * 0.33))
    expect(reasons.some(r => r.includes('consecutive digits'))).toBe(true)
  })

  it('awards no score when digits are non-consecutive', () => {
    const { score } = runEmail('u1s2e3r@example.com', {
      localDigits: { enabled: true, score: baseScore },
    })
    expect(score).toBe(0)
  })
})

describe('scoreEmailSignals — localVowelRatio', () => {
  it('flags local parts with < 10% vowels (6+ letters)', () => {
    // 'xzxzxzxzxz' — 10 letters, 0 vowels
    const { score, reasons } = runEmail('xzxzxzxzxz@example.com', {
      localVowelRatio: { enabled: true, score: 25 },
    })
    expect(score).toBe(25)
    expect(reasons.some(r => r.includes('vowel'))).toBe(true)
  })

  it('does not flag local parts with sufficient vowels', () => {
    // 'alice' — 5 letters, 3 vowels (~60%)
    const { score } = runEmail('alicesmith@example.com', {
      localVowelRatio: { enabled: true, score: 25 },
    })
    expect(score).toBe(0)
  })

  it('skips the check for short local parts (< 6 letters)', () => {
    // 'xyz' — only 3 letters, check skipped
    const { score } = runEmail('xyz@example.com', {
      localVowelRatio: { enabled: true, score: 25 },
    })
    expect(score).toBe(0)
  })
})
