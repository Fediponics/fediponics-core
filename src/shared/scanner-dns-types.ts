export interface MxRecord {
  exchange: string
  priority: number
  isDisposable: boolean
}

export interface DomainRdapData {
  registration_date: string | null
  expiration_date: string | null
  last_changed_date: string | null
  registrar: string | null
  status: string[]
  dnssec: boolean
}

export interface DomainDnsResult {
  // The email domain these results were collected for. Self-contained so a
  // persisted dns_data row can be rendered without joining back to the email
  // (action log and review log don't carry the email address).
  domain: string
  hasMx: boolean
  delegatesToDisposable: boolean
  records: MxRecord[]
  spf: 'missing' | 'permissive' | 'strict'
  dmarc: 'missing' | 'none' | 'weak' | 'strict'
  rdap: DomainRdapData | null
}

// MX records and RDAP status both come from external sources; cap them before
// persisting so a misbehaving server can't bloat a single row arbitrarily.
const MAX_MX_RECORDS = 20
const MAX_RDAP_STATUS = 20

export function truncateDnsForStorage(dns: DomainDnsResult): DomainDnsResult {
  return {
    ...dns,
    records: dns.records.slice(0, MAX_MX_RECORDS),
    rdap: dns.rdap ? { ...dns.rdap, status: dns.rdap.status.slice(0, MAX_RDAP_STATUS) } : null,
  }
}
