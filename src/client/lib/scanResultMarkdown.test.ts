import { describe, it, expect } from 'vitest'
import { accountStatusLabels, actionLabel, formatScanResultMarkdown } from './scanResultMarkdown.ts'
import type { IpReputationResult, EmailReputationResult } from '../../shared/scanner-reputation-types.ts'
import type { DomainDnsResult } from '../../shared/scanner-dns-types.ts'

describe('actionLabel', () => {
  it('maps each ScannerAction to the same text as ActionBadge', () => {
    expect(actionLabel('suspended')).toBe('Suspend')
    expect(actionLabel('frozen')).toBe('Freeze')
    expect(actionLabel('silenced')).toBe('Silence/Limit')
    expect(actionLabel('sensitized')).toBe('Sensitive')
    expect(actionLabel('unsuspended')).toBe('Unsuspend')
    expect(actionLabel('unsilenced')).toBe('Unsilence')
    expect(actionLabel('approved')).toBe('Approve')
    expect(actionLabel('rejected')).toBe('Reject')
  })

  it('returns "No action" for none', () => {
    expect(actionLabel('none')).toBe('No action')
  })

  it('prefixes "Would " when dry is true, but not for none', () => {
    expect(actionLabel('suspended', true)).toBe('Would Suspend')
    expect(actionLabel('none', true)).toBe('No action')
  })
})

describe('accountStatusLabels', () => {
  it('returns an empty array for null/undefined', () => {
    expect(accountStatusLabels(null)).toEqual([])
    expect(accountStatusLabels(undefined)).toEqual([])
  })

  it('lists only the flags that are set, in a fixed order', () => {
    expect(accountStatusLabels({ suspended: true, silenced: true, disabled: false, approved: true, confirmed: true }))
      .toEqual(['Suspended', 'Silenced/Limited'])
  })

  it('reports unapproved/unconfirmed as Pending/Unconfirmed', () => {
    expect(accountStatusLabels({ suspended: false, silenced: false, disabled: false, approved: false, confirmed: false }))
      .toEqual(['Pending', 'Unconfirmed'])
  })

  it('returns an empty array for a fully clean, approved, confirmed account', () => {
    expect(accountStatusLabels({ suspended: false, silenced: false, disabled: false, approved: true, confirmed: true }))
      .toEqual([])
  })
})

describe('formatScanResultMarkdown', () => {
  it('renders a minimal entry with just a username heading', () => {
    const md = formatScanResultMarkdown({ username: 'alice', accountId: '1' })
    expect(md).toBe('**@alice**')
  })

  it('falls back to the account id when username is null', () => {
    const md = formatScanResultMarkdown({ username: null, accountId: '42' })
    expect(md).toContain('**@42**')
  })

  it('joins score, raw score, action, scanned time, and ip country on one meta line', () => {
    const md = formatScanResultMarkdown({
      username: 'alice',
      accountId: '1',
      score: 62,
      rawScore: 85,
      action: 'silenced',
      timestamp: 1_700_000_000,
      ipCountry: 'US',
    })
    const metaLine = md.split('\n')[1]
    expect(metaLine).toContain('score 62')
    expect(metaLine).toContain('raw score 85')
    expect(metaLine).toContain('action: Silence/Limit')
    expect(metaLine).toContain('ip country 🇺🇸 US (United States)')
  })

  it('omits raw score from the meta line when it equals score', () => {
    const md = formatScanResultMarkdown({ username: 'alice', accountId: '1', score: 62, rawScore: 62 })
    expect(md).not.toContain('raw score')
  })

  it('renders a Status line only when at least one status flag is set', () => {
    const clean = formatScanResultMarkdown({
      username: 'alice',
      accountId: '1',
      status: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
    })
    expect(clean).not.toContain('Status:')

    const flagged = formatScanResultMarkdown({
      username: 'alice',
      accountId: '1',
      status: { suspended: false, silenced: true, disabled: false, approved: true, confirmed: true },
    })
    expect(flagged).toContain('Status: Silenced/Limited')
  })

  it('renders extraNotes verbatim, one per line', () => {
    const md = formatScanResultMarkdown({
      username: 'spambot',
      accountId: '2',
      extraNotes: ['Source: scanner (manual run)', 'Before action: Active'],
    })
    expect(md).toContain('Source: scanner (manual run)')
    expect(md).toContain('Before action: Active')
  })

  it('renders reasons as a "Signals detected:" bullet list, and omits it when empty', () => {
    const withReasons = formatScanResultMarkdown({ username: 'spambot', accountId: '2', reasons: ['bot flag set', 'no display name'] })
    expect(withReasons).toContain('Signals detected:')
    expect(withReasons).toContain('- bot flag set')
    expect(withReasons).toContain('- no display name')

    const withoutReasons = formatScanResultMarkdown({ username: 'alice', accountId: '1', reasons: [] })
    expect(withoutReasons).not.toContain('Signals detected:')
  })

  it('redacts a raw IPv4 address embedded in a reason, keeping the rest of the sentence', () => {
    const md = formatScanResultMarkdown({
      username: 'spambot',
      accountId: '2',
      reasons: ['IP shared with another account in this scan batch (203.0.113.5) (+12)'],
    })
    expect(md).toContain('- IP shared with another account in this scan batch ([IP redacted]) (+12)')
    expect(md).not.toContain('203.0.113.5')
  })

  it('redacts a /64 IPv6 bucket embedded in a reason', () => {
    const md = formatScanResultMarkdown({
      username: 'spambot',
      accountId: '2',
      reasons: ['IP shared with 3 other accounts in this scan batch (2001:db8:85a3:8d3::/64) (+35)'],
    })
    expect(md).toContain('- IP shared with 3 other accounts in this scan batch ([IP redacted]) (+35)')
    expect(md).not.toContain('2001:db8:85a3:8d3')
  })

  it('leaves IP-less reasons alone', () => {
    const md = formatScanResultMarkdown({
      username: 'spambot',
      accountId: '2',
      reasons: ['IP is a known proxy per IPQualityScore (+15)', 'IP fraud score ≥75 per IPQualityScore (90/100) (+15)'],
    })
    expect(md).toContain('- IP is a known proxy per IPQualityScore (+15)')
    expect(md).toContain('- IP fraud score ≥75 per IPQualityScore (90/100) (+15)')
  })

  it('renders IP reputation with active flags and vendor name', () => {
    const rep: IpReputationResult = {
      vendor: 'ipqs',
      fraud_score: 90,
      proxy: true,
      vpn: false,
      tor: false,
      bot_status: true,
      recent_abuse: false,
      country_code: 'RU',
      isp: 'Evil ISP',
      domain: null,
      asn: 12345,
    }
    const md = formatScanResultMarkdown({ username: 'spambot', accountId: '2', ipReputation: rep })
    expect(md).toContain('IP reputation (IPQualityScore): fraud score 90/100, flags: bot, proxy, country 🇷🇺 RU (Russia), isp Evil ISP, AS12345')
  })

  it('reports "no active flags" for a clean IP reputation result', () => {
    const rep: IpReputationResult = {
      vendor: 'abuseipdb',
      fraud_score: 5,
      proxy: false,
      vpn: false,
      tor: false,
      bot_status: false,
      recent_abuse: false,
      country_code: null,
      isp: null,
      domain: null,
    }
    const md = formatScanResultMarkdown({ username: 'alice', accountId: '1', ipReputation: rep })
    expect(md).toContain('IP reputation (AbuseIPDB): fraud score 5/100, no active flags')
  })

  it('renders email reputation flags', () => {
    const rep: EmailReputationResult = {
      fraud_score: 80,
      disposable: true,
      honeypot: false,
      spam_trap_score: 70,
      recent_abuse: false,
      leaked: true,
      valid: true,
    }
    const md = formatScanResultMarkdown({ username: 'spambot', accountId: '2', emailReputation: rep })
    expect(md).toContain('Email reputation: fraud score 80/100, spam trap score 70/100, flags: disposable, leaked')
  })

  it('renders DNS with MX count and disposable-delegation note', () => {
    const dns: DomainDnsResult = {
      domain: 'mailinator.com',
      hasMx: true,
      delegatesToDisposable: true,
      records: [{ exchange: 'mx1.mailinator.com', priority: 10, isDisposable: true }],
      spf: 'missing',
      dmarc: 'missing',
      rdap: null,
    }
    const md = formatScanResultMarkdown({ username: 'spambot', accountId: '2', dns })
    expect(md).toContain('Email domain DNS (mailinator.com): MX (1): mx1.mailinator.com [disposable], SPF missing, DMARC missing, delegates to disposable provider')
  })

  it('lists multiple MX exchange values, semicolon-separated, without a [disposable] tag when clean', () => {
    const dns: DomainDnsResult = {
      domain: 'example.com',
      hasMx: true,
      delegatesToDisposable: false,
      records: [
        { exchange: 'mx1.example.com', priority: 10, isDisposable: false },
        { exchange: 'mx2.example.com', priority: 20, isDisposable: false },
      ],
      spf: 'strict',
      dmarc: 'strict',
      rdap: null,
    }
    const md = formatScanResultMarkdown({ username: 'alice', accountId: '1', dns })
    expect(md).toContain('MX (2): mx1.example.com; mx2.example.com')
  })

  it('leads with the lowest-priority (most preferred) MX record regardless of input order', () => {
    const dns: DomainDnsResult = {
      domain: 'example.com',
      hasMx: true,
      delegatesToDisposable: false,
      records: [
        { exchange: 'alt2.aspmx.l.google.com', priority: 10, isDisposable: false },
        { exchange: 'alt1.aspmx.l.google.com', priority: 5, isDisposable: false },
        { exchange: 'aspmx.l.google.com', priority: 1, isDisposable: false },
      ],
      spf: 'strict',
      dmarc: 'strict',
      rdap: null,
    }
    const md = formatScanResultMarkdown({ username: 'alice', accountId: '1', dns })
    expect(md).toContain('MX (3): aspmx.l.google.com; alt1.aspmx.l.google.com; alt2.aspmx.l.google.com')
  })

  it('formats a full entry with every section present, in a stable order', () => {
    const md = formatScanResultMarkdown({
      username: 'spambot',
      accountId: '2',
      score: 62,
      rawScore: 62,
      reasons: ['bot flag set'],
      ipCountry: 'RU',
      action: 'silenced',
      status: { suspended: false, silenced: true, disabled: false, approved: true, confirmed: true },
      timestamp: 1_700_000_000,
      extraNotes: ['Source: scanner (manual run)'],
      ipReputation: {
        vendor: 'ipqs', fraud_score: 90, proxy: true, vpn: false, tor: false, bot_status: true,
        recent_abuse: false, country_code: 'RU', isp: null, domain: null,
      },
      emailReputation: {
        fraud_score: 10, disposable: false, honeypot: false, spam_trap_score: 5, recent_abuse: false, leaked: false, valid: true,
      },
      dns: {
        domain: 'example.com', hasMx: true, delegatesToDisposable: false,
        records: [], spf: 'strict', dmarc: 'strict', rdap: null,
      },
    })

    const lines = md.split('\n').filter((l) => l.length > 0)
    expect(lines[0]).toBe('**@spambot**')
    expect(lines[1]).toContain('score 62')
    expect(lines[2]).toBe('Status: Silenced/Limited')
    expect(lines[3]).toBe('Source: scanner (manual run)')
    expect(lines[4]).toBe('Signals detected:')
    expect(lines[5]).toBe('- bot flag set')
    expect(lines[6]).toContain('IP reputation (IPQualityScore)')
    expect(lines[7]).toContain('Email reputation')
    expect(lines[8]).toContain('Email domain DNS (example.com)')
  })

  it('surfaces a dry-run action as a bold, emoji-flagged recommended-action line instead of the meta line', () => {
    const md = formatScanResultMarkdown({ username: 'spambot', accountId: '2', action: 'suspended', dry: true })
    expect(md).toContain('**recommended action: 🛑 Suspend**')
    expect(md).not.toContain('action: Suspend')
  })

  it('uses the matching emoji for each recommended action', () => {
    expect(formatScanResultMarkdown({ username: 'a', accountId: '1', action: 'silenced', dry: true }))
      .toContain('recommended action: ⚠️ Silence/Limit')
    expect(formatScanResultMarkdown({ username: 'a', accountId: '1', action: 'frozen', dry: true }))
      .toContain('recommended action: ❄️ Freeze')
    expect(formatScanResultMarkdown({ username: 'a', accountId: '1', action: 'suspended', dry: true }))
      .toContain('recommended action: 🛑 Suspend')
  })

  it('does not add a recommended-action line for "none", even when dry, but still reports it in the meta line', () => {
    const md = formatScanResultMarkdown({ username: 'alice', accountId: '1', action: 'none', dry: true })
    expect(md).not.toContain('recommended action')
    expect(md).toContain('action: No action')
  })

  it('does not add a recommended-action line when not dry, even with a real action', () => {
    const md = formatScanResultMarkdown({ username: 'spambot', accountId: '2', action: 'frozen' })
    expect(md).not.toContain('recommended action')
    expect(md).toContain('action: Freeze')
  })
})
