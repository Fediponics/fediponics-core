import { useState } from 'react'
import type { DomainDnsResult } from '../../../shared/scanner-dns-types.ts'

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
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function DnsDetailsPanel({ dns, compact }: { dns: DomainDnsResult | null; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!dns) return null

  const wrapperClass = compact
    ? 'border border-gray-200 rounded-md bg-white'
    : 'border-t border-gray-100 bg-gray-50'

  return (
    <div className={wrapperClass}>
      <button
        type="button"
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(o => !o) }}
        className={`w-full flex items-center gap-1.5 ${compact ? 'px-3 py-1.5' : 'px-4 py-2'} text-xs font-semibold text-gray-600 hover:bg-gray-50`}
      >
        <svg
          className={`w-3.5 h-3.5 text-gray-400 flex-shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
        <span className="text-left">
          DNS for {dns.domain}
          <span className="font-normal text-gray-400 ml-2">
            MX {dns.hasMx ? `(${dns.records.length})` : '—'} · SPF {dns.spf} · DMARC {dns.dmarc}
            {(() => {
              const age = ageFromDate(dns.rdap?.registration_date ?? null)
              return age ? <> · age <span className={ageColor(age.days)}>{age.label}</span></> : null
            })()}
          </span>
        </span>
      </button>
      {open && (
        <div className={`${compact ? 'px-3 pb-2' : 'px-4 pb-3'} text-xs text-gray-700 space-y-2`}>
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
          {dns.rdap && (
            <div>
              <p className="text-gray-400 mb-1">Registration</p>
              <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                <span className="text-gray-400">registered</span>
                <span>
                  {formatDate(dns.rdap.registration_date)}
                  {(() => {
                    const age = ageFromDate(dns.rdap.registration_date)
                    return age ? <span className={`ml-2 ${ageColor(age.days)}`}>({age.label} ago)</span> : null
                  })()}
                </span>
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
        </div>
      )}
    </div>
  )
}
