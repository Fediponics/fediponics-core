import type { DomainDnsResult, DomainRdapData } from '../../../shared/scanner-dns-types.ts'
import { formatDate as formatDateIntl } from '../../lib/formatDate.ts'
import { CollapsiblePanel } from './CollapsiblePanel.tsx'

function policyColor(policy: string): string {
  if (policy === 'missing' || policy === 'permissive' || policy === 'none') return 'text-red-600'
  if (policy === 'weak') return 'text-yellow-600'
  return 'text-green-700'
}

function ageFromDate(iso: string | null): { days: number; label: string } | null {
  if (!iso) return null
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return null
  const days = Math.floor((Date.now() - t) / 86_400_000)
  if (days < 0) return { days, label: 'future' }
  if (days < 1) return { days, label: 'today' }
  if (days < 30) return { days, label: `${days}d` }
  if (days < 365) return { days, label: `${Math.floor(days / 30)}mo` }
  return { days, label: `${(days / 365).toFixed(1)}y` }
}

function ageColor(days: number): string {
  // Negative days = registration date in the future, almost always clock skew
  // or a bogus RDAP response. Don't flag it red ("just registered") — neutralize.
  if (days < 0) return 'text-gray-500'
  if (days < 30) return 'text-red-600'
  if (days < 180) return 'text-orange-600'
  if (days < 365) return 'text-yellow-700'
  return 'text-gray-700'
}

function formatDate(iso: string | null): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return iso
  return formatDateIntl(new Date(t))
}

// Age is derived from the RDAP registration date. Many ccTLDs (e.g. .co) aren't
// in the IANA RDAP bootstrap, so rdap.org 404s and we get no data at all; other
// registries respond but omit a registration event. Distinguish the two so a
// missing age reads as "not published" rather than "broken".
function rdapUnavailableReason(rdap: DomainRdapData | null | undefined): string {
  return rdap
    ? 'RDAP returned no registration date for this domain'
    : 'No RDAP registration data is published for this domain’s TLD'
}

function AgeSummary({ rdap }: { rdap: DomainRdapData | null | undefined }) {
  const age = ageFromDate(rdap?.registration_date ?? null)
  if (age) return <> · age <span className={ageColor(age.days)}>{age.label}</span></>
  return <> · <span className="text-gray-400" title={rdapUnavailableReason(rdap)}>age n/a</span></>
}

function RegisteredValue({ rdap }: { rdap: DomainRdapData }) {
  const age = ageFromDate(rdap.registration_date)
  if (!age) {
    return <span className="text-gray-500 italic" title={rdapUnavailableReason(rdap)}>n/a</span>
  }
  return (
    <span>
      {formatDate(rdap.registration_date)}
      <span className={`ml-2 ${ageColor(age.days)}`}>({age.label} ago)</span>
    </span>
  )
}

export function DnsDetailsPanel({ dns, compact }: { dns: DomainDnsResult | null; compact?: boolean }) {
  if (!dns) return null

  return (
    <CollapsiblePanel
      title={`DNS for ${dns.domain}`}
      compact={compact}
      bodyClassName="space-y-2"
      summary={<>
        MX {dns.hasMx ? `(${dns.records.length})` : '—'} · SPF {dns.spf} · DMARC {dns.dmarc}
        <AgeSummary rdap={dns.rdap} />
      </>}
    >
      <div>
        <p className="text-gray-400 mb-1">MX records</p>
        {dns.records.length === 0 ? (
          <p className="text-gray-500 italic">No MX records (cannot receive email)</p>
        ) : (
          <ul className="space-y-0.5 font-mono">
            {dns.records.map((r, i) => (
              <li key={i} className="flex items-baseline gap-2">
                <span className="text-gray-400 w-8 text-right">{r.priority}</span>
                <span className={r.isDisposable ? 'text-red-700' : 'text-gray-800'}>{r.exchange}</span>
                {r.isDisposable && <span className="text-red-600 text-[10px] uppercase tracking-wide">disposable</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4">
        <span><span className="text-gray-400">SPF</span> <span className={policyColor(dns.spf)}>{dns.spf}</span></span>
        <span><span className="text-gray-400">DMARC</span> <span className={policyColor(dns.dmarc)}>{dns.dmarc}</span></span>
        {dns.rdap && <span><span className="text-gray-400">DNSSEC</span> <span className={dns.rdap.dnssec ? 'text-green-700' : 'text-gray-500'}>{dns.rdap.dnssec ? 'enabled' : 'disabled'}</span></span>}
      </div>
      {!dns.rdap ? (
        <div>
          <p className="text-gray-400 mb-1">Registration</p>
          <p className="text-gray-500 italic">{rdapUnavailableReason(dns.rdap)}</p>
        </div>
      ) : (
        <div>
          <p className="text-gray-400 mb-1">Registration</p>
          <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <span className="text-gray-400">registered</span>
            <RegisteredValue rdap={dns.rdap} />
            {dns.rdap.expiration_date && (<>
              <span className="text-gray-400">expires</span>
              <span>{formatDate(dns.rdap.expiration_date)}</span>
            </>)}
            {dns.rdap.last_changed_date && (<>
              <span className="text-gray-400">last changed</span>
              <span>{formatDate(dns.rdap.last_changed_date)}</span>
            </>)}
            {dns.rdap.registrar && (<>
              <span className="text-gray-400">registrar</span>
              <span>{dns.rdap.registrar}</span>
            </>)}
            {dns.rdap.status.length > 0 && (<>
              <span className="text-gray-400">status</span>
              <span className="font-mono text-[11px]">{dns.rdap.status.join(', ')}</span>
            </>)}
          </div>
        </div>
      )}
    </CollapsiblePanel>
  )
}
