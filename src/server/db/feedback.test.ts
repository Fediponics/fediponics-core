import { describe, expect, it } from 'vitest'
import type { DryRunEntry } from '../scanner-types.js'

process.env.DB_PATH = ':memory:'

async function loadFeedback() {
  const { vi } = await import('vitest')
  vi.resetModules()
  return import('./feedback.js')
}

const baseEntry: DryRunEntry = {
  account_id: 'acct-1',
  username: 'alice',
  email: 'alice@example.com',
  score: 80,
  raw_score: 80,
  reasons: ['suspicious_email'],
  predicted_action: 'silenced',
  account_status: { suspended: false, silenced: false, disabled: false, approved: true, confirmed: true },
  created_at: '2025-01-01T00:00:00Z',
  domain: 'example.com',
  ip: '1.2.3.4',
  ip_country_code: 'US',
  ips: [{ ip: '1.2.3.4', used_at: '2025-01-01T00:00:00Z' }],
  invite_request: 'because reasons',
  display_name: 'Alice Real Name',
  bio: '<p>some bio</p>',
  avatar: 'https://example.com/a.png',
  header: 'https://example.com/h.png',
  bot: false,
  profile_fields: [{ name: 'website', value: 'https://example.com', verified_at: null }],
  followers_count: 5,
  following_count: 10,
  statuses_count: 3,
  last_status_at: null,
  dns: {
    domain: 'example.com',
    hasMx: true,
    delegatesToDisposable: false,
    records: [{ exchange: 'mx.example.com', priority: 10, isDisposable: false }],
    spf: 'strict',
    dmarc: 'strict',
    rdap: {
      registration_date: '2020-01-01T00:00:00Z',
      expiration_date: null,
      last_changed_date: null,
      registrar: 'Some Registrar',
      status: ['ok'],
      dnssec: true,
    },
  },
  ip_reputation: {
    vendor: 'ipqs', fraud_score: 90, proxy: true, vpn: false, tor: false,
    bot_status: true, recent_abuse: true, country_code: 'US', isp: 'Example ISP', domain: null,
  },
  email_reputation: {
    fraud_score: 85, disposable: true, honeypot: false, spam_trap_score: 10,
    recent_abuse: false, leaked: true, valid: true,
  },
}

describe('redactDryRunEntryForStorage', () => {
  it('clears email/ip/free-text fields', async () => {
    const { redactDryRunEntryForStorage } = await loadFeedback()
    const out = redactDryRunEntryForStorage(baseEntry)
    expect(out.email).toBe('')
    expect(out.ip).toBeNull()
    expect(out.ips).toEqual([])
    expect(out.bio).toBe('')
    expect(out.display_name).toBe('')
    expect(out.invite_request).toBeNull()
    expect(out.profile_fields).toEqual([])
    expect(out.avatar).toBe('')
    expect(out.header).toBe('')
  })

  // The decision was: keep reasons/score/domain/country (tuning-relevant)
  // but DROP the structured dns object so feedback rows don't carry it.
  it('drops the structured dns object', async () => {
    const { redactDryRunEntryForStorage } = await loadFeedback()
    expect(redactDryRunEntryForStorage(baseEntry).dns).toBeNull()
  })

  // ip_reputation/email_reputation are derived vendor scores/flags (fraud
  // score, proxy/vpn/disposable flags, country, ISP), not the raw address,
  // so they're tuning-relevant signals kept alongside reasons/score/domain.
  it('preserves the structured vendor reputation objects', async () => {
    const { redactDryRunEntryForStorage } = await loadFeedback()
    const out = redactDryRunEntryForStorage(baseEntry)
    expect(out.ip_reputation).toEqual(baseEntry.ip_reputation)
    expect(out.email_reputation).toEqual(baseEntry.email_reputation)
  })

  it('preserves reasons, score, domain, country, username (tuning-relevant)', async () => {
    const { redactDryRunEntryForStorage } = await loadFeedback()
    const out = redactDryRunEntryForStorage(baseEntry)
    expect(out.reasons).toEqual(['suspicious_email'])
    expect(out.score).toBe(80)
    expect(out.raw_score).toBe(80)
    expect(out.domain).toBe('example.com')
    expect(out.ip_country_code).toBe('US')
    expect(out.username).toBe('alice')
    expect(out.account_id).toBe('acct-1')
  })

  it('is idempotent — applying twice yields the same shape', async () => {
    const { redactDryRunEntryForStorage } = await loadFeedback()
    const once = redactDryRunEntryForStorage(baseEntry)
    const twice = redactDryRunEntryForStorage(once)
    expect(twice).toEqual(once)
  })
})
