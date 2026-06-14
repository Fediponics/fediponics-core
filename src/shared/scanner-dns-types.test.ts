import { describe, it, expect } from 'vitest'
import { truncateDnsForStorage, type DomainDnsResult } from './scanner-dns-types.js'

function makeDns(overrides: Partial<DomainDnsResult> = {}): DomainDnsResult {
  return {
    domain: 'example.com',
    hasMx: true,
    delegatesToDisposable: false,
    records: [],
    spf: 'strict',
    dmarc: 'strict',
    rdap: null,
    ...overrides,
  }
}

describe('truncateDnsForStorage', () => {
  it('passes through data that is within limits unchanged', () => {
    const records = [{ exchange: 'mx.example.com', priority: 10, isDisposable: false }]
    const result = truncateDnsForStorage(makeDns({ records }))
    expect(result.records).toHaveLength(1)
    expect(result.records[0].exchange).toBe('mx.example.com')
  })

  it('caps MX records at 20', () => {
    const records = Array.from({ length: 25 }, (_, i) => ({
      exchange: `mx${i}.example.com`,
      priority: i,
      isDisposable: false,
    }))
    expect(truncateDnsForStorage(makeDns({ records })).records).toHaveLength(20)
  })

  it('caps RDAP status array at 20', () => {
    const status = Array.from({ length: 25 }, (_, i) => `status-${i}`)
    const rdap = { registration_date: null, expiration_date: null, last_changed_date: null, registrar: null, status, dnssec: false }
    expect(truncateDnsForStorage(makeDns({ rdap })).rdap!.status).toHaveLength(20)
  })

  it('preserves null rdap as null', () => {
    expect(truncateDnsForStorage(makeDns({ rdap: null })).rdap).toBeNull()
  })

  it('preserves other rdap fields when truncating status', () => {
    const rdap = { registration_date: '2020-01-01', expiration_date: '2030-01-01', last_changed_date: null, registrar: 'Example Registrar', status: ['active'], dnssec: true }
    const result = truncateDnsForStorage(makeDns({ rdap }))
    expect(result.rdap!.registrar).toBe('Example Registrar')
    expect(result.rdap!.dnssec).toBe(true)
  })

  it('does not mutate the original records array', () => {
    const records = Array.from({ length: 25 }, (_, i) => ({ exchange: `mx${i}.example.com`, priority: i, isDisposable: false }))
    const dns = makeDns({ records })
    truncateDnsForStorage(dns)
    expect(dns.records).toHaveLength(25)
  })

  it('does not mutate the original rdap status array', () => {
    const status = Array.from({ length: 25 }, (_, i) => `status-${i}`)
    const rdap = { registration_date: null, expiration_date: null, last_changed_date: null, registrar: null, status, dnssec: false }
    const dns = makeDns({ rdap })
    truncateDnsForStorage(dns)
    expect(dns.rdap!.status).toHaveLength(25)
  })
})
