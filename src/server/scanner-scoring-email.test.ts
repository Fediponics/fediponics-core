import { describe, it, expect } from 'vitest'
import { normalizeEmail, scoreEmailSignals, mailboxKey, emailDomainKey, emptyEmailBatch, addToEmailBatch } from './scanner-scoring-email.js'
import { DEFAULT_EMAIL_SIGNALS } from '../shared/scanner-signal-configs.js'
import type { EmailSignalsConfig } from '../shared/scanner-signal-configs.js'
import type { IpqsEmailResult } from './scanner-dns.js'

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

// ── DNS-backed signals ──────────────────────────────────────────────────────
//
// These signals all live inside the `if (!commonProviderSet.has(domainLower))`
// branch, so we use a custom non-top-provider domain and supply a dnsResult tuple.

type DnsResult = Parameters<typeof scoreEmailSignals>[0]['dnsResult']

function makeDns(overrides: {
  domainReachable?: boolean
  hasMx?: boolean
  delegatesToDisposable?: boolean
  records?: { exchange: string; priority: number; isDisposable: boolean }[]
  spf?: 'missing' | 'permissive' | 'strict'
  dmarc?: 'missing' | 'none' | 'weak' | 'strict'
  isInStopForumSpam?: number
  hasGravatar?: boolean
  registrationDate?: string | null
} = {}): DnsResult {
  const {
    domainReachable = true, hasMx = true, delegatesToDisposable = false,
    records = [], spf = 'strict', dmarc = 'strict', isInStopForumSpam = 0, hasGravatar = false, registrationDate,
  } = overrides
  return [
    domainReachable,
    { domain: 'example.com', hasMx, delegatesToDisposable, records, spf, dmarc,
      rdap: registrationDate === undefined ? null : {
        registration_date: registrationDate, expiration_date: null, last_changed_date: null,
        registrar: null, status: [], dnssec: false,
      },
    },
    isInStopForumSpam,
    hasGravatar,
  ]
}

// runEmailDns: same as runEmail but with a dnsResult and a non-top-provider domain.
function runEmailDns(
  email: string,
  config: Partial<EmailSignalsConfig>,
  dns: DnsResult,
  opts: Parameters<typeof scoreEmailSignals>[0]['opts'] = {}
) {
  return scoreEmailSignals({
    email: normalizeEmail(email),
    ipqsEmail: null,
    dnsResult: dns,
    opts,
    emailSignalConfig: { ...allOff, ...config },
  })
}

describe('scoreEmailSignals — subdomain scoring', () => {
  it('scores a single subdomain level for a non-top-provider address', () => {
    // mail.example.com → subdomainCount=1, score = 1 * subdomainOpts.score
    const { score, reasons } = runEmailDns(
      'user@mail.example.com',
      {},
      null,
      { subdomain: { enabled: true, score: 25 } }
    )
    expect(score).toBe(25)
    expect(reasons.some(r => r.includes('subdomain'))).toBe(true)
  })

  it('scales linearly with depth (2 subdomain levels = 2× score)', () => {
    // a.b.example.com → subdomainCount=2
    const { score } = runEmailDns(
      'user@a.b.example.com',
      {},
      null,
      { subdomain: { enabled: true, score: 25 } }
    )
    expect(score).toBe(50)
  })

  it('does not score a bare domain with no subdomain', () => {
    const { score } = runEmailDns(
      'user@example.com',
      {},
      null,
      { subdomain: { enabled: true, score: 25 } }
    )
    expect(score).toBe(0)
  })

  it('does not score when the subdomain signal is disabled', () => {
    const { score } = runEmailDns(
      'user@mail.example.com',
      {},
      null,
      { subdomain: { enabled: false, score: 25 } }
    )
    expect(score).toBe(0)
  })
})

describe('scoreEmailSignals — SPF signals', () => {
  it('scores spfMissing when SPF record is absent', () => {
    const { score, reasons } = runEmailDns(
      'user@example.com',
      { spfMissing: { enabled: true, score: 15 } },
      makeDns({ spf: 'missing' })
    )
    expect(score).toBe(15)
    expect(reasons.some(r => r.includes('no SPF'))).toBe(true)
  })

  it('does not score spfMissing when SPF is present', () => {
    const { score } = runEmailDns(
      'user@example.com',
      { spfMissing: { enabled: true, score: 15 } },
      makeDns({ spf: 'strict' })
    )
    expect(score).toBe(0)
  })

  it('scores spfPermissive when SPF allows all senders', () => {
    const { score, reasons } = runEmailDns(
      'user@example.com',
      { spfPermissive: { enabled: true, score: 10 } },
      makeDns({ spf: 'permissive' })
    )
    expect(score).toBe(10)
    expect(reasons.some(r => r.includes('allows all senders'))).toBe(true)
  })

  it('does not double-score SPF (missing fires, permissive is an else branch)', () => {
    // spf='missing' → spfMissing fires; spfPermissive should NOT also fire
    const { score } = runEmailDns(
      'user@example.com',
      { spfMissing: { enabled: true, score: 15 }, spfPermissive: { enabled: true, score: 10 } },
      makeDns({ spf: 'missing' })
    )
    expect(score).toBe(15) // only spfMissing, not spfPermissive
  })
})

describe('scoreEmailSignals — DMARC signals', () => {
  it('scores dmarcMissing when DMARC policy is absent', () => {
    const { score, reasons } = runEmailDns(
      'user@example.com',
      { dmarcMissing: { enabled: true, score: 12 } },
      makeDns({ dmarc: 'missing' })
    )
    expect(score).toBe(12)
    expect(reasons.some(r => r.includes('no DMARC'))).toBe(true)
  })

  it('scores dmarcPolicyNone when DMARC policy is p=none', () => {
    const { score, reasons } = runEmailDns(
      'user@example.com',
      { dmarcPolicyNone: { enabled: true, score: 8 } },
      makeDns({ dmarc: 'none' })
    )
    expect(score).toBe(8)
    expect(reasons.some(r => r.includes('p=none'))).toBe(true)
  })

  it('does not score when DMARC is reject or quarantine', () => {
    const config = { dmarcMissing: { enabled: true, score: 12 }, dmarcPolicyNone: { enabled: true, score: 8 } }
    expect(runEmailDns('user@example.com', config, makeDns({ dmarc: 'strict' })).score).toBe(0)
    expect(runEmailDns('user@example.com', config, makeDns({ dmarc: 'weak' })).score).toBe(0)
  })
})

describe('scoreEmailSignals — Stop Forum Spam', () => {
  it('scores when the domain count is > 0 and < 255', () => {
    const { score, reasons } = runEmailDns(
      'user@example.com',
      { stopForumSpam: { enabled: true, score: 40, useBlacklist: false, hashEmail: false } },
      makeDns({ isInStopForumSpam: 5 })
    )
    expect(score).toBe(40)
    expect(reasons.some(r => r.includes('Stop Forum Spam'))).toBe(true)
  })

  it('does not score when count is 0 (not listed)', () => {
    const { score } = runEmailDns(
      'user@example.com',
      { stopForumSpam: { enabled: true, score: 40, useBlacklist: false, hashEmail: false } },
      makeDns({ isInStopForumSpam: 0 })
    )
    expect(score).toBe(0)
  })

  it('does not score the 255 sentinel when useBlacklist is false', () => {
    // 255 = "blacklisted domain" — only scored when the operator opts in
    const { score } = runEmailDns(
      'user@example.com',
      { stopForumSpam: { enabled: true, score: 40, useBlacklist: false, hashEmail: false } },
      makeDns({ isInStopForumSpam: 255 })
    )
    expect(score).toBe(0)
  })

  it('scores the 255 sentinel when useBlacklist is true', () => {
    const { score } = runEmailDns(
      'user@example.com',
      { stopForumSpam: { enabled: true, score: 40, useBlacklist: true, hashEmail: false } },
      makeDns({ isInStopForumSpam: 255 })
    )
    expect(score).toBe(40)
  })
})

describe('scoreEmailSignals — domain unreachable', () => {
  it('scores when the domain does not respond on HTTPS', () => {
    const { score, reasons } = runEmailDns(
      'user@example.com',
      { domainUnreachable: { enabled: true, score: 20 } },
      makeDns({ domainReachable: false })
    )
    expect(score).toBe(20)
    expect(reasons.some(r => r.includes('does not respond on HTTPS'))).toBe(true)
  })

  it('does not score when the domain is reachable', () => {
    const { score } = runEmailDns(
      'user@example.com',
      { domainUnreachable: { enabled: true, score: 20 } },
      makeDns({ domainReachable: true })
    )
    expect(score).toBe(0)
  })
})

describe('scoreEmailSignals — Gravatar trust signal', () => {
  it('deducts points when the email has a Gravatar (real-person signal)', () => {
    const { score, reasons } = runEmailDns(
      'user@example.com',
      { gravatar: { enabled: true, score: 5 } },
      makeDns({ hasGravatar: true })
    )
    expect(score).toBe(-5)
    expect(reasons.some(r => r.includes('Gravatar'))).toBe(true)
  })

  it('does not deduct when there is no Gravatar', () => {
    const { score } = runEmailDns(
      'user@example.com',
      { gravatar: { enabled: true, score: 5 } },
      makeDns({ hasGravatar: false })
    )
    expect(score).toBe(0)
  })
})

// ── Disposable email signals ────────────────────────────────────────────────

describe('scoreEmailSignals — disposableAlt', () => {
  it('scores when the domain is in the alt list and the signal is enabled', () => {
    // guerrillamail.com is in the bundled alt list
    const { score, signals } = runEmail('user@guerrillamail.com', {
      disposableAlt: { enabled: true, score: 45 },
    })
    expect(score).toBe(45)
    expect(signals.some(s => s.key === 'disposableAlt')).toBe(true)
  })

  it('does not score when the signal is disabled', () => {
    const { score } = runEmail('user@guerrillamail.com', {
      disposableAlt: { enabled: false, score: 45 },
    })
    expect(score).toBe(0)
  })

  it('does not score a legitimate domain', () => {
    const { score } = runEmail('user@gmail.com', {
      disposableAlt: { enabled: true, score: 45 },
    })
    expect(score).toBe(0)
  })
})

describe('scoreEmailSignals — disposableCustom', () => {
  // Use .com domains so the uncommonTld opt-based signal does not add noise
  const customSet = new Set(['customdisposable-test.com', 'customtrash-test.com'])

  it('scores when the domain is in the custom set', () => {
    const { score, signals } = runEmail('user@customdisposable-test.com', {
      disposableCustom: { enabled: true, score: 45 },
    }, { disposableCustomDomains: customSet })
    expect(score).toBe(45)
    expect(signals.some(s => s.key === 'disposableCustom')).toBe(true)
  })

  it('matches a subdomain of a custom-listed domain', () => {
    const { score } = runEmail('user@sub.customdisposable-test.com', {
      disposableCustom: { enabled: true, score: 45 },
    }, { disposableCustomDomains: customSet, subdomain: { enabled: false, score: 0 } })
    expect(score).toBe(45)
  })

  it('does not score when the signal is disabled', () => {
    const { score } = runEmail('user@customdisposable-test.com', {
      disposableCustom: { enabled: false, score: 45 },
    }, { disposableCustomDomains: customSet })
    expect(score).toBe(0)
  })

  it('does not score when the custom set is empty', () => {
    const { score } = runEmail('user@customdisposable-test.com', {
      disposableCustom: { enabled: true, score: 45 },
    }, { disposableCustomDomains: new Set() })
    expect(score).toBe(0)
  })

  it('does not score when no custom set is provided', () => {
    const { score } = runEmail('user@customdisposable-test.com', {
      disposableCustom: { enabled: true, score: 45 },
    })
    expect(score).toBe(0)
  })

  it('does not score an unlisted domain', () => {
    const { score } = runEmail('user@gmail.com', {
      disposableCustom: { enabled: true, score: 45 },
    }, { disposableCustomDomains: customSet })
    expect(score).toBe(0)
  })
})

describe('scoreEmailSignals — disposable list dedup', () => {
  // mailinator.com is in the bundled community (local) list
  const customSet = new Set(['mailinator.com'])

  it('counts only the higher score when a domain matches both the local and custom lists', () => {
    const { score, signals, reasons } = runEmail('user@mailinator.com', {
      disposableLocal: { enabled: true, score: 20 },
      disposableCustom: { enabled: true, score: 45 },
    }, { disposableCustomDomains: customSet })
    expect(score).toBe(45)
    const matches = signals.filter(s => s.key === 'disposableLocal' || s.key === 'disposableCustom')
    expect(matches).toEqual([{ key: 'disposableCustom', score: 45, detail: 'mailinator.com' }])
    expect(reasons.some(r => r.includes('also on 1 other blocklist'))).toBe(true)
  })

  it('picks the local list when it scores higher than the custom list', () => {
    const { score, signals } = runEmail('user@mailinator.com', {
      disposableLocal: { enabled: true, score: 50 },
      disposableCustom: { enabled: true, score: 45 },
    }, { disposableCustomDomains: customSet })
    expect(score).toBe(50)
    const matches = signals.filter(s => s.key === 'disposableLocal' || s.key === 'disposableCustom')
    expect(matches).toEqual([{ key: 'disposableLocal', score: 50, detail: 'mailinator.com' }])
  })

  it('does not add an "also on" suffix when only one list matches', () => {
    const { reasons } = runEmail('user@mailinator.com', {
      disposableLocal: { enabled: true, score: 20 },
    })
    expect(reasons.some(r => r.includes('also on'))).toBe(false)
  })
})

describe('scoreEmailSignals — mxDisposable with alt and custom lists', () => {
  const altMxRecord = { exchange: 'guerrillamail.com', priority: 10, isDisposable: false }
  const customSet = new Set(['custommx-test.com'])
  const customMxRecord = { exchange: 'custommx-test.com', priority: 10, isDisposable: false }

  it('fires when an MX exchange is in the alt list and disposableAlt is enabled', () => {
    const { score, signals } = runEmailDns(
      'user@example.com',
      { mxDisposable: { enabled: true, score: 40 }, disposableAlt: { enabled: true, score: 45 } },
      makeDns({ records: [altMxRecord] }),
    )
    expect(score).toBe(40)
    expect(signals.some(s => s.key === 'mxDisposable')).toBe(true)
  })

  it('does not fire via alt list when disposableAlt is disabled', () => {
    const { score } = runEmailDns(
      'user@example.com',
      { mxDisposable: { enabled: true, score: 40 }, disposableAlt: { enabled: false, score: 45 } },
      makeDns({ records: [altMxRecord] }),
    )
    expect(score).toBe(0)
  })

  it('fires when an MX exchange is in the custom set and disposableCustom is enabled', () => {
    const { score, signals } = runEmailDns(
      'user@example.com',
      { mxDisposable: { enabled: true, score: 40 }, disposableCustom: { enabled: true, score: 45 } },
      makeDns({ records: [customMxRecord] }),
      { disposableCustomDomains: customSet },
    )
    expect(score).toBe(40)
    expect(signals.some(s => s.key === 'mxDisposable')).toBe(true)
  })

  it('does not fire via custom list when disposableCustom is disabled', () => {
    const { score } = runEmailDns(
      'user@example.com',
      { mxDisposable: { enabled: true, score: 40 }, disposableCustom: { enabled: false, score: 45 } },
      makeDns({ records: [customMxRecord] }),
      { disposableCustomDomains: customSet },
    )
    expect(score).toBe(0)
  })

  it('does not fire via community list when disposableLocal is disabled', () => {
    // delegatesToDisposable=true (set at DNS time from community list), but the toggle is off
    const { score } = runEmailDns(
      'user@example.com',
      { mxDisposable: { enabled: true, score: 40 }, disposableLocal: { enabled: false, score: 45 } },
      makeDns({ delegatesToDisposable: true }),
    )
    expect(score).toBe(0)
  })

  it('does not fire when mxDisposable itself is disabled', () => {
    const { score } = runEmailDns(
      'user@example.com',
      { mxDisposable: { enabled: false, score: 40 }, disposableLocal: { enabled: true, score: 45 } },
      makeDns({ delegatesToDisposable: true }),
    )
    expect(score).toBe(0)
  })
})

describe('scoreEmailSignals — mxCustomProviders', () => {
  const mailgunRecord = { exchange: 'mxa.mailgun.org', priority: 10, isDisposable: false }
  const otherRecord = { exchange: 'mx.other-provider.net', priority: 10, isDisposable: false }

  it('fires with the matching entry\'s own score when an MX exchange matches a configured provider host', () => {
    const { score, signals, reasons } = runEmailDns(
      'user@example.com',
      {},
      makeDns({ records: [mailgunRecord] }),
      { mxCustomProviders: { enabled: true, entries: [{ host: 'mailgun.org', score: 20 }] } },
    )
    expect(score).toBe(20)
    expect(signals.some(s => s.key === 'mxCustomProvider' && s.score === 20)).toBe(true)
    expect(reasons.some(r => r.includes('mailgun.org'))).toBe(true)
  })

  it('matches a subdomain exchange against a parent host entry', () => {
    // mxa.mailgun.org should match a configured host of "mailgun.org"
    const { score } = runEmailDns(
      'user@example.com',
      {},
      makeDns({ records: [mailgunRecord] }),
      { mxCustomProviders: { enabled: true, entries: [{ host: 'mailgun.org', score: 15 }] } },
    )
    expect(score).toBe(15)
  })

  it('does not fire when no MX exchange matches any configured host', () => {
    const { score } = runEmailDns(
      'user@example.com',
      {},
      makeDns({ records: [otherRecord] }),
      { mxCustomProviders: { enabled: true, entries: [{ host: 'mailgun.org', score: 20 }] } },
    )
    expect(score).toBe(0)
  })

  it('does not fire when the signal is disabled, even with a matching entry', () => {
    const { score } = runEmailDns(
      'user@example.com',
      {},
      makeDns({ records: [mailgunRecord] }),
      { mxCustomProviders: { enabled: false, entries: [{ host: 'mailgun.org', score: 20 }] } },
    )
    expect(score).toBe(0)
  })

  it('picks the highest-scoring match when multiple entries match different MX records', () => {
    const { score, signals } = runEmailDns(
      'user@example.com',
      {},
      makeDns({ records: [mailgunRecord, otherRecord] }),
      {
        mxCustomProviders: {
          enabled: true,
          entries: [
            { host: 'mailgun.org', score: 15 },
            { host: 'other-provider.net', score: 30 },
          ],
        },
      },
    )
    expect(score).toBe(30)
    expect(signals.some(s => s.key === 'mxCustomProvider' && s.detail === 'other-provider.net')).toBe(true)
  })

  it('stacks with mxDisposable when both fire on the same domain', () => {
    const disposableMailgunRecord = { exchange: 'mxa.mailgun.org', priority: 10, isDisposable: true }
    const { score } = runEmailDns(
      'user@example.com',
      { mxDisposable: { enabled: true, score: 40 }, disposableLocal: { enabled: true, score: 45 } },
      makeDns({ records: [disposableMailgunRecord], delegatesToDisposable: true }),
      { mxCustomProviders: { enabled: true, entries: [{ host: 'mailgun.org', score: 20 }] } },
    )
    expect(score).toBe(60)
  })
})

describe('scoreEmailSignals — IPQS disposable double-flag guard', () => {
  function makeIpqs(disposable: boolean): IpqsEmailResult {
    return { fraud_score: 0, disposable, honeypot: false, spam_trap_score: 0, recent_abuse: false, leaked: false, valid: true }
  }

  // Pass IPQS sub-options through opts, not through emailSignalConfig
  const ipqsOpts: Parameters<typeof scoreEmailSignals>[0]['opts'] = {
    ipqsEmail: {
      disposable: { enabled: true, score: 35 },
      honeypot: { enabled: false, score: 0 },
      spamTrap: { enabled: false, score: 0 },
      fraudScore: { enabled: false, bands: [] },
      recentAbuse: { enabled: false, score: 0 },
      leaked: { enabled: false, score: 0 },
    },
  }

  function runWithIpqs(
    email: string,
    config: Partial<EmailSignalsConfig>,
    ipqsEmail: IpqsEmailResult,
    opts: Parameters<typeof scoreEmailSignals>[0]['opts'] = {},
  ) {
    return scoreEmailSignals({
      email: normalizeEmail(email),
      ipqsEmail,
      dnsResult: null,
      opts: { ...ipqsOpts, ...opts },
      emailSignalConfig: { ...allOff, ...config },
    })
  }

  it('scores ipqsDisposable when IPQS says disposable and no list already caught it', () => {
    const { signals } = runWithIpqs(
      'user@unknowndomain.example',
      {},
      makeIpqs(true),
    )
    expect(signals.some(s => s.key === 'ipqsDisposable')).toBe(true)
  })

  it('does not stack ipqsDisposable when disposableAlt already caught the domain', () => {
    // guerrillamail.com is in the bundled alt list
    const { signals } = runWithIpqs(
      'user@guerrillamail.com',
      { disposableAlt: { enabled: true, score: 45 } },
      makeIpqs(true),
    )
    expect(signals.some(s => s.key === 'ipqsDisposable')).toBe(false)
    expect(signals.some(s => s.key === 'disposableAlt')).toBe(true)
  })

  it('does not stack ipqsDisposable when disposableCustom already caught the domain', () => {
    const customSet = new Set(['custombad-test.com'])
    const { signals } = runWithIpqs(
      'user@custombad-test.com',
      { disposableCustom: { enabled: true, score: 45 } },
      makeIpqs(true),
      { disposableCustomDomains: customSet },
    )
    expect(signals.some(s => s.key === 'ipqsDisposable')).toBe(false)
    expect(signals.some(s => s.key === 'disposableCustom')).toBe(true)
  })
})

describe('scoreEmailSignals — domainAge', () => {
  const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString()
  // buildScoringOptions hands the scorer bands sorted ascending by days.
  const domainAge = { enabled: true, bands: [{ days: 30, score: 25 }, { days: 180, score: 10 }] }
  const run = (registrationDate: string | null | undefined, cfg = domainAge) =>
    runEmailDns('user@example.com', {}, makeDns({ registrationDate }), { domainAge: cfg })

  it('awards the tightest tier a young domain falls under', () => {
    const { score, signals, reasons } = run(daysAgo(5))
    expect(score).toBe(25)
    expect(signals.some(s => s.key === 'domainAge' && s.score === 25 && s.detail === '5d')).toBe(true)
    expect(reasons.some(r => r.includes('registered 5 days ago'))).toBe(true)
  })

  it('falls through to a looser tier for an older domain', () => {
    expect(run(daysAgo(100)).score).toBe(10)
  })

  it('does not score a domain older than every tier', () => {
    const { score, signals } = run(daysAgo(400))
    expect(score).toBe(0)
    expect(signals.some(s => s.key === 'domainAge')).toBe(false)
  })

  it('treats a domain exactly at a tier boundary as outside that tier', () => {
    expect(run(daysAgo(30)).score).toBe(10)
  })

  it('never scores when the registration date is unknown', () => {
    expect(run(null).score).toBe(0)
    expect(run(undefined).score).toBe(0) // rdap itself null (skipped/failed lookup)
  })

  it('ignores an unparseable or future registration date', () => {
    expect(run('not-a-date').score).toBe(0)
    expect(run(daysAgo(-10)).score).toBe(0)
  })

  it('does nothing when disabled', () => {
    expect(run(daysAgo(5), { ...domainAge, enabled: false }).score).toBe(0)
  })
})

describe('mailboxKey', () => {
  it('folds case and +tags on any domain', () => {
    expect(mailboxKey('Jane.Doe+spam@Example.COM')).toBe('jane.doe@example.com')
  })

  it('drops Gmail dots and treats googlemail.com as gmail.com', () => {
    expect(mailboxKey('j.o.h.n+x@gmail.com')).toBe('john@gmail.com')
    expect(mailboxKey('JOHN@googlemail.com')).toBe('john@gmail.com')
  })

  it('keeps dots on other domains, where they are a different inbox', () => {
    expect(mailboxKey('j.ohn@outlook.com')).not.toBe(mailboxKey('jo.hn@outlook.com'))
  })

  it('splits at the first @, like normalizeEmail, so batch and scoring keys agree', () => {
    const raw = '"a+b@c"@example.com'
    expect(mailboxKey(normalizeEmail(raw))).toBe(mailboxKey(raw))
    expect(emailDomainKey(normalizeEmail(raw))).toBe(emailDomainKey(raw))
  })

  it('returns null without a local part or domain', () => {
    expect(mailboxKey('+tag@example.com')).toBeNull()
    expect(mailboxKey('nobody@')).toBeNull()
    expect(mailboxKey('notanemail')).toBeNull()
  })
})

describe('emailDomainKey', () => {
  it('lowercases, and maps googlemail.com to gmail.com', () => {
    expect(emailDomainKey('a@Mail.Example.org')).toBe('mail.example.org')
    expect(emailDomainKey('a@googlemail.com')).toBe('gmail.com')
  })
})

describe('scoreEmailSignals — batch signals', () => {
  const sharedMailbox = { ...DEFAULT_EMAIL_SIGNALS.sharedMailbox, enabled: true, score: 40 }
  const sharedEmailDomain = { ...DEFAULT_EMAIL_SIGNALS.sharedEmailDomain, enabled: true, score: 20 }
  const batchOf = (...emails: string[]) => {
    const batch = emptyEmailBatch()
    for (const e of emails) addToEmailBatch(batch, e)
    return batch
  }
  const runBatch = (
    email: string, batch: ReturnType<typeof emptyEmailBatch> | undefined,
    config: Partial<EmailSignalsConfig> = { sharedMailbox, sharedEmailDomain },
  ) =>
    scoreEmailSignals({
      email: normalizeEmail(email), ipqsEmail: null, dnsResult: null, opts: {},
      emailSignalConfig: { ...allOff, ...config }, batch,
    })
  const pts = (r: ReturnType<typeof runBatch>, key: string) => r.signals.find((s) => s.key === key)?.score ?? 0

  it('scores Gmail dot and +tag variants of one inbox: half at 1 other, full at 2', () => {
    const two = batchOf('jsmith@gmail.com', 'j.smith+a@googlemail.com')
    expect(pts(runBatch('jsmith@gmail.com', two), 'sharedMailbox')).toBe(20)
    const three = batchOf('jsmith@gmail.com', 'j.smith+a@googlemail.com', 'js.mith@gmail.com')
    const r = runBatch('js.mith@gmail.com', three)
    expect(pts(r, 'sharedMailbox')).toBe(40)
    expect(r.reasons.some((x) => x.startsWith('Email reaches the same inbox as 2 other accounts'))).toBe(true)
  })

  it('does not score an inbox only this account uses', () => {
    expect(pts(runBatch('jsmith@gmail.com', batchOf('jsmith@gmail.com', 'other@gmail.com')), 'sharedMailbox')).toBe(0)
  })

  it('scores an uncommon domain from the third other account, full at five', () => {
    const domain = (n: number) => batchOf(...Array.from({ length: n }, (_, i) => `user${i}@catchall.example`))
    expect(pts(runBatch('user0@catchall.example', domain(3)), 'sharedEmailDomain')).toBe(0)
    expect(pts(runBatch('user0@catchall.example', domain(4)), 'sharedEmailDomain')).toBe(10)
    expect(pts(runBatch('user0@catchall.example', domain(6)), 'sharedEmailDomain')).toBe(20)
  })

  it('never scores common providers, even when a custom provider list leaves them out', () => {
    const batch = batchOf('a@gmail.com', 'b@gmail.com', 'c@gmail.com', 'd@gmail.com', 'e@gmail.com')
    expect(pts(runBatch('a@gmail.com', batch), 'sharedEmailDomain')).toBe(0)
    const custom = scoreEmailSignals({
      email: 'a@gmail.com', ipqsEmail: null, dnsResult: null, opts: { notCommonProviderDomains: new Set(['posteo.de']) },
      emailSignalConfig: { ...allOff, sharedEmailDomain }, batch,
    })
    expect(pts(custom, 'sharedEmailDomain')).toBe(0)
  })

  it("ignores domains the admin adds to their common provider list", () => {
    const batch = batchOf('a@posteo.de', 'b@posteo.de', 'c@posteo.de', 'd@posteo.de', 'e@posteo.de')
    expect(pts(runBatch('a@posteo.de', batch), 'sharedEmailDomain')).toBe(10)
    const r = scoreEmailSignals({
      email: 'a@posteo.de', ipqsEmail: null, dnsResult: null, opts: { notCommonProviderDomains: new Set(['posteo.de']) },
      emailSignalConfig: { ...allOff, sharedEmailDomain }, batch,
    })
    expect(pts(r, 'sharedEmailDomain')).toBe(0)
  })

  it('does not score the domain again for accounts already scored for sharing the inbox', () => {
    const oneInbox = batchOf('a+1@spam.example', 'a+2@spam.example', 'a+3@spam.example')
    const r = runBatch('a+1@spam.example', oneInbox)
    expect(pts(r, 'sharedMailbox')).toBe(40)
    expect(pts(r, 'sharedEmailDomain')).toBe(0)
    // Other inboxes on the domain still count.
    const mixed = batchOf('a+1@spam.example', 'a+2@spam.example', 'b@spam.example', 'c@spam.example', 'd@spam.example')
    expect(pts(runBatch('a+1@spam.example', mixed), 'sharedEmailDomain')).toBe(10)
  })

  it('counts +tag variants of one address as one inbox, even with the inbox check off', () => {
    const oneInbox = batchOf('me+a@own.example', 'me+b@own.example', 'me+c@own.example', 'me+d@own.example')
    expect(pts(runBatch('me+a@own.example', oneInbox, { sharedEmailDomain }), 'sharedEmailDomain')).toBe(0)
  })

  it('never scores a disposable domain as shared, even with the disposable checks off', () => {
    const batch = batchOf('a@mailinator.com', 'b@mailinator.com', 'c@mailinator.com', 'd@mailinator.com')
    const r = runBatch('a@mailinator.com', batch, { sharedEmailDomain, disposableLocal: { enabled: true, score: 45 } })
    expect(pts(r, 'disposableLocal')).toBe(45)
    expect(pts(r, 'sharedEmailDomain')).toBe(0)
    expect(pts(runBatch('a@mailinator.com', batch, { sharedEmailDomain }), 'sharedEmailDomain')).toBe(0)
  })

  it("treats domains on the admin's custom disposable list as throwaway", () => {
    const batch = batchOf('a@burner.example', 'b@burner.example', 'c@burner.example', 'd@burner.example')
    const r = scoreEmailSignals({
      email: 'a@burner.example', ipqsEmail: null, dnsResult: null, opts: { disposableCustomDomains: new Set(['burner.example']) },
      emailSignalConfig: { ...allOff, sharedEmailDomain }, batch,
    })
    expect(pts(r, 'sharedEmailDomain')).toBe(0)
  })

  it('skips alias services, where unrelated people share a domain', () => {
    const batch = batchOf('a@mozmail.com', 'b@mozmail.com', 'c@mozmail.com', 'd@mozmail.com', 'e@mozmail.com')
    expect(pts(runBatch('a@mozmail.com', batch), 'sharedEmailDomain')).toBe(0)
  })

  it('uses saved match tiers', () => {
    const batch = batchOf('a@catchall.example', 'b@catchall.example')
    const r = runBatch('a@catchall.example', batch, { sharedEmailDomain: { ...sharedEmailDomain, matchTiers: [{ count: 1, score: 7 }] } })
    expect(pts(r, 'sharedEmailDomain')).toBe(7)
  })

  it('does nothing when disabled or without a batch', () => {
    const batch = batchOf(
      'jsmith@gmail.com', 'j.smith@gmail.com', 'a@catchall.example', 'b@catchall.example', 'c@catchall.example', 'd@catchall.example',
    )
    expect(runBatch('jsmith@gmail.com', batch, {}).signals).toEqual([])
    expect(pts(runBatch('a@catchall.example', batch, {}), 'sharedEmailDomain')).toBe(0)
    expect(pts(runBatch('jsmith@gmail.com', undefined), 'sharedMailbox')).toBe(0)
  })
})
