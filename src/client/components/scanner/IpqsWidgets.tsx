import { useEffect, useId, useRef, useState } from 'react'
import type { FraudBand, CountryEntry } from '../../../shared/scanner-defaults.ts'
import { COUNTRY_SCORE_MIN } from '../../../shared/scanner-defaults.ts'
import { countryFlag } from '../../../shared/countryFlag.ts'
import { useCommittedNumberInput } from '../../lib/useCommittedNumberInput.ts'
import { RemoveRowButton, Highlight } from './ScoringPrimitives.tsx'
import { sectionMatchesFilter } from './scoringFilter.ts'

export function IpqsToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      onClick={onToggle}
      className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 ${on ? 'bg-indigo-500' : 'bg-gray-200'}`}
    >
      <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
    </button>
  )
}

export function IpqsScoreInput({ value, onChange, min = 1, max = 100 }: { value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  const { text, handleChange, handleFocus, handleBlur } = useCommittedNumberInput(value, onChange)

  return (
    <input
      type="number" min={min} max={max} value={text}
      onChange={handleChange}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className="w-14 px-2 py-1 border border-gray-200 rounded-lg text-sm text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
    />
  )
}

export function IpqsRow({ label, desc, enabled, onToggle, score, onScore, filterText, signalKey }: {
  label: string; desc: string; enabled: boolean; onToggle: () => void; score: number; onScore: (v: number) => void
  filterText?: string
  // Scored-signal key, exposed as data-signal-key so links can target the row.
  signalKey?: string
}) {
  return (
    <div data-signal-key={signalKey} className="px-3 py-2 flex items-start gap-2.5">
      <IpqsToggle on={enabled} onToggle={onToggle} />
      <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-4">
        <div>
          <span className={`text-sm font-medium ${enabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={label} filter={filterText} /></span>
          <span className="text-xs text-gray-400 ml-2"><Highlight text={desc} filter={filterText} /></span>
        </div>
        {enabled && (
          <div className="flex items-center gap-2 shrink-0">
            <label className="text-xs text-gray-500">Score</label>
            <IpqsScoreInput value={score} onChange={onScore} />
          </div>
        )}
      </div>
    </div>
  )
}

export function IpqsGroup({ label, note, children, filterText, signals }: {
  label: string; note?: string; children: React.ReactNode
  filterText?: string
  signals?: Array<{ label: string; desc?: string }>
}) {
  const [userOpen, setOpen] = useState(false)
  const open = userOpen || sectionMatchesFilter(label, signals ?? [], filterText ?? '')
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!userOpen)}
        className="w-full flex items-center gap-1.5 text-left py-1 group"
      >
        <svg
          className={`w-3.5 h-3.5 text-gray-400 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide group-hover:text-gray-700 transition-colors"><Highlight text={label} filter={filterText} /></span>
      </button>
      {open && (
        <div className="pl-2 border-l-2 border-gray-100 space-y-2 pb-1">
          {note && <p className="text-xs text-gray-600 italic px-1">{note}</p>}
          {children}
        </div>
      )}
    </div>
  )
}

export function IpqsSection({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-center gap-1.5 py-1 px-1">
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{title}</span>
        <span className="text-xs text-gray-500 font-normal normal-case tracking-normal">{count}</span>
      </div>
      <div className="border border-gray-100 rounded-lg divide-y divide-gray-100">
        {children}
      </div>
    </div>
  )
}

const COUNTRIES: readonly { code: string; name: string }[] = [
  { code: 'AF', name: 'Afghanistan' }, { code: 'AX', name: 'Åland Islands' }, { code: 'AL', name: 'Albania' },
  { code: 'DZ', name: 'Algeria' }, { code: 'AD', name: 'Andorra' }, { code: 'AO', name: 'Angola' },
  { code: 'AG', name: 'Antigua and Barbuda' }, { code: 'AR', name: 'Argentina' }, { code: 'AM', name: 'Armenia' },
  { code: 'AU', name: 'Australia' }, { code: 'AT', name: 'Austria' }, { code: 'AZ', name: 'Azerbaijan' },
  { code: 'BS', name: 'Bahamas' }, { code: 'BH', name: 'Bahrain' }, { code: 'BD', name: 'Bangladesh' },
  { code: 'BB', name: 'Barbados' }, { code: 'BY', name: 'Belarus' }, { code: 'BE', name: 'Belgium' },
  { code: 'BZ', name: 'Belize' }, { code: 'BJ', name: 'Benin' }, { code: 'BT', name: 'Bhutan' },
  { code: 'BO', name: 'Bolivia' }, { code: 'BA', name: 'Bosnia and Herzegovina' }, { code: 'BW', name: 'Botswana' },
  { code: 'BR', name: 'Brazil' }, { code: 'BN', name: 'Brunei' }, { code: 'BG', name: 'Bulgaria' },
  { code: 'BF', name: 'Burkina Faso' }, { code: 'BI', name: 'Burundi' }, { code: 'CV', name: 'Cabo Verde' },
  { code: 'KH', name: 'Cambodia' }, { code: 'CM', name: 'Cameroon' }, { code: 'CA', name: 'Canada' },
  { code: 'CF', name: 'Central African Republic' }, { code: 'TD', name: 'Chad' }, { code: 'CL', name: 'Chile' },
  { code: 'CN', name: 'China' }, { code: 'CO', name: 'Colombia' }, { code: 'KM', name: 'Comoros' },
  { code: 'CG', name: 'Congo' }, { code: 'CD', name: 'Congo (DRC)' }, { code: 'CR', name: 'Costa Rica' },
  { code: 'CI', name: "Côte d'Ivoire" }, { code: 'HR', name: 'Croatia' }, { code: 'CU', name: 'Cuba' },
  { code: 'CY', name: 'Cyprus' }, { code: 'CZ', name: 'Czech Republic' }, { code: 'DK', name: 'Denmark' },
  { code: 'DJ', name: 'Djibouti' }, { code: 'DM', name: 'Dominica' }, { code: 'DO', name: 'Dominican Republic' },
  { code: 'EC', name: 'Ecuador' }, { code: 'EG', name: 'Egypt' }, { code: 'SV', name: 'El Salvador' },
  { code: 'GQ', name: 'Equatorial Guinea' }, { code: 'ER', name: 'Eritrea' }, { code: 'EE', name: 'Estonia' },
  { code: 'SZ', name: 'Eswatini' }, { code: 'ET', name: 'Ethiopia' }, { code: 'FJ', name: 'Fiji' },
  { code: 'FI', name: 'Finland' }, { code: 'FR', name: 'France' }, { code: 'GA', name: 'Gabon' },
  { code: 'GM', name: 'Gambia' }, { code: 'GE', name: 'Georgia' }, { code: 'DE', name: 'Germany' },
  { code: 'GH', name: 'Ghana' }, { code: 'GR', name: 'Greece' }, { code: 'GD', name: 'Grenada' },
  { code: 'GT', name: 'Guatemala' }, { code: 'GN', name: 'Guinea' }, { code: 'GW', name: 'Guinea-Bissau' },
  { code: 'GY', name: 'Guyana' }, { code: 'HT', name: 'Haiti' }, { code: 'HN', name: 'Honduras' },
  { code: 'HK', name: 'Hong Kong' }, { code: 'HU', name: 'Hungary' }, { code: 'IS', name: 'Iceland' },
  { code: 'IN', name: 'India' }, { code: 'ID', name: 'Indonesia' }, { code: 'IR', name: 'Iran' },
  { code: 'IQ', name: 'Iraq' }, { code: 'IE', name: 'Ireland' }, { code: 'IL', name: 'Israel' },
  { code: 'IT', name: 'Italy' }, { code: 'JM', name: 'Jamaica' }, { code: 'JP', name: 'Japan' },
  { code: 'JO', name: 'Jordan' }, { code: 'KZ', name: 'Kazakhstan' }, { code: 'KE', name: 'Kenya' },
  { code: 'KI', name: 'Kiribati' }, { code: 'KP', name: 'North Korea' }, { code: 'KR', name: 'South Korea' },
  { code: 'KW', name: 'Kuwait' }, { code: 'KG', name: 'Kyrgyzstan' }, { code: 'LA', name: 'Laos' },
  { code: 'LV', name: 'Latvia' }, { code: 'LB', name: 'Lebanon' }, { code: 'LS', name: 'Lesotho' },
  { code: 'LR', name: 'Liberia' }, { code: 'LY', name: 'Libya' }, { code: 'LI', name: 'Liechtenstein' },
  { code: 'LT', name: 'Lithuania' }, { code: 'LU', name: 'Luxembourg' }, { code: 'MG', name: 'Madagascar' },
  { code: 'MW', name: 'Malawi' }, { code: 'MY', name: 'Malaysia' }, { code: 'MV', name: 'Maldives' },
  { code: 'ML', name: 'Mali' }, { code: 'MT', name: 'Malta' }, { code: 'MH', name: 'Marshall Islands' },
  { code: 'MR', name: 'Mauritania' }, { code: 'MU', name: 'Mauritius' }, { code: 'MX', name: 'Mexico' },
  { code: 'FM', name: 'Micronesia' }, { code: 'MD', name: 'Moldova' }, { code: 'MC', name: 'Monaco' },
  { code: 'MN', name: 'Mongolia' }, { code: 'ME', name: 'Montenegro' }, { code: 'MA', name: 'Morocco' },
  { code: 'MZ', name: 'Mozambique' }, { code: 'MM', name: 'Myanmar' }, { code: 'NA', name: 'Namibia' },
  { code: 'NR', name: 'Nauru' }, { code: 'NP', name: 'Nepal' }, { code: 'NL', name: 'Netherlands' },
  { code: 'NZ', name: 'New Zealand' }, { code: 'NI', name: 'Nicaragua' }, { code: 'NE', name: 'Niger' },
  { code: 'NG', name: 'Nigeria' }, { code: 'MK', name: 'North Macedonia' }, { code: 'NO', name: 'Norway' },
  { code: 'OM', name: 'Oman' }, { code: 'PK', name: 'Pakistan' }, { code: 'PW', name: 'Palau' },
  { code: 'PS', name: 'Palestine' }, { code: 'PA', name: 'Panama' }, { code: 'PG', name: 'Papua New Guinea' },
  { code: 'PY', name: 'Paraguay' }, { code: 'PE', name: 'Peru' }, { code: 'PH', name: 'Philippines' },
  { code: 'PL', name: 'Poland' }, { code: 'PT', name: 'Portugal' }, { code: 'QA', name: 'Qatar' },
  { code: 'RO', name: 'Romania' }, { code: 'RU', name: 'Russia' }, { code: 'RW', name: 'Rwanda' },
  { code: 'KN', name: 'Saint Kitts and Nevis' }, { code: 'LC', name: 'Saint Lucia' },
  { code: 'VC', name: 'Saint Vincent and the Grenadines' }, { code: 'WS', name: 'Samoa' },
  { code: 'SM', name: 'San Marino' }, { code: 'ST', name: 'São Tomé and Príncipe' },
  { code: 'SA', name: 'Saudi Arabia' }, { code: 'SN', name: 'Senegal' }, { code: 'RS', name: 'Serbia' },
  { code: 'SC', name: 'Seychelles' }, { code: 'SL', name: 'Sierra Leone' }, { code: 'SG', name: 'Singapore' },
  { code: 'SK', name: 'Slovakia' }, { code: 'SI', name: 'Slovenia' }, { code: 'SB', name: 'Solomon Islands' },
  { code: 'SO', name: 'Somalia' }, { code: 'ZA', name: 'South Africa' }, { code: 'SS', name: 'South Sudan' },
  { code: 'ES', name: 'Spain' }, { code: 'LK', name: 'Sri Lanka' }, { code: 'SD', name: 'Sudan' },
  { code: 'SR', name: 'Suriname' }, { code: 'SE', name: 'Sweden' }, { code: 'CH', name: 'Switzerland' },
  { code: 'SY', name: 'Syria' }, { code: 'TW', name: 'Taiwan' }, { code: 'TJ', name: 'Tajikistan' },
  { code: 'TZ', name: 'Tanzania' }, { code: 'TH', name: 'Thailand' }, { code: 'TL', name: 'Timor-Leste' },
  { code: 'TG', name: 'Togo' }, { code: 'TO', name: 'Tonga' }, { code: 'TT', name: 'Trinidad and Tobago' },
  { code: 'TN', name: 'Tunisia' }, { code: 'TR', name: 'Turkey' }, { code: 'TM', name: 'Turkmenistan' },
  { code: 'TV', name: 'Tuvalu' }, { code: 'UG', name: 'Uganda' }, { code: 'UA', name: 'Ukraine' },
  { code: 'AE', name: 'United Arab Emirates' }, { code: 'GB', name: 'United Kingdom' },
  { code: 'US', name: 'United States' }, { code: 'UY', name: 'Uruguay' }, { code: 'UZ', name: 'Uzbekistan' },
  { code: 'VU', name: 'Vanuatu' }, { code: 'VE', name: 'Venezuela' }, { code: 'VN', name: 'Vietnam' },
  { code: 'YE', name: 'Yemen' }, { code: 'ZM', name: 'Zambia' }, { code: 'ZW', name: 'Zimbabwe' },
]

function countryDisplayValue(code: string): string {
  const c = COUNTRIES.find((c) => c.code === code)
  return c ? `${c.name} (${code})` : code
}

function CountryRow({ entry, onEntryChange, onRemove, datalistId }: {
  entry: CountryEntry
  onEntryChange: (entry: CountryEntry) => void
  onRemove: () => void
  datalistId: string
}) {
  const [text, setText] = useState(() => entry.code ? countryDisplayValue(entry.code) : '')
  const syncedCode = useRef(entry.code)

  useEffect(() => {
    if (entry.code === syncedCode.current) return
    syncedCode.current = entry.code
    setText(entry.code ? countryDisplayValue(entry.code) : '')
  }, [entry.code])

  function handleTextChange(e: React.ChangeEvent<HTMLInputElement>) {
    const val = e.target.value
    setText(val)
    const match = val.match(/\(([A-Z]{2})\)$/)
    if (match && COUNTRIES.some((c) => c.code === match[1])) {
      onEntryChange({ ...entry, code: match[1] })
    } else if (val === '') {
      onEntryChange({ ...entry, code: '' })
    }
  }

  function handleBlur() {
    setText(entry.code ? countryDisplayValue(entry.code) : '')
  }

  return (
    <div className="flex items-center gap-2">
      <span className="text-base w-6 text-center">{countryFlag(entry.code) || '🏳'}</span>
      <input
        list={datalistId}
        value={text}
        onChange={handleTextChange}
        onBlur={handleBlur}
        placeholder="Search country…"
        className="w-48 px-2 py-1 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
      />
      <span className="text-xs text-gray-400">score</span>
      <IpqsScoreInput value={entry.score} onChange={(v) => onEntryChange({ ...entry, score: v })} min={COUNTRY_SCORE_MIN} />
      <RemoveRowButton onClick={onRemove} />
    </div>
  )
}

export function CountryTable({ label, desc, enabled, onToggle, entries, onChange, defaultScore, onDefaultScoreChange, filterText, signalKey }: {
  label: string; desc: string; enabled: boolean; onToggle: () => void
  filterText?: string
  signalKey?: string
  entries: CountryEntry[]; onChange: (entries: CountryEntry[]) => void
  defaultScore: number | null; onDefaultScoreChange: (score: number | null) => void
}) {
  const datalistId = useId()
  return (
    <div data-signal-key={signalKey} className="px-3 py-2 space-y-1.5">
      <datalist id={datalistId}>
        {COUNTRIES.map((c) => (
          <option key={c.code} value={`${c.name} (${c.code})`} />
        ))}
      </datalist>
      <div className="flex items-center gap-2.5">
        <IpqsToggle on={enabled} onToggle={onToggle} />
        <div>
          <span className={`text-sm font-medium ${enabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={label} filter={filterText} /></span>
          <span className="text-xs text-gray-400 ml-2"><Highlight text={desc} filter={filterText} /></span>
        </div>
      </div>
      {enabled && (
        <div className="pl-10 space-y-1">
          <div className="flex items-center gap-2 pb-1">
            <IpqsToggle on={defaultScore !== null} onToggle={() => onDefaultScoreChange(defaultScore !== null ? null : 20)} />
            <span className="text-xs text-gray-500">Default score for all other countries</span>
            {defaultScore !== null && (
              <IpqsScoreInput value={defaultScore} onChange={onDefaultScoreChange} min={COUNTRY_SCORE_MIN} />
            )}
          </div>
          {entries
            .map((entry, i) => ({ entry, i }))
            .sort((a, b) => {
              const an = a.entry.code ? countryDisplayValue(a.entry.code) : null
              const bn = b.entry.code ? countryDisplayValue(b.entry.code) : null
              if (an === null || bn === null) return an === bn ? 0 : an === null ? 1 : -1
              return an.localeCompare(bn)
            })
            .map(({ entry, i }) => (
              <CountryRow
                key={entry.code || `blank-${i}`}
                entry={entry}
                datalistId={datalistId}
                onEntryChange={(updated) => { const next = [...entries]; next[i] = updated; onChange(next) }}
                onRemove={() => onChange(entries.filter((_, j) => j !== i))}
              />
            ))}
          <button
            onClick={() => onChange([...entries, { code: '', score: 20 }])}
            className="text-xs text-indigo-500 hover:text-indigo-700 pt-0.5"
          >+ Add country</button>
        </div>
      )}
    </div>
  )
}

export function FraudBandTable({ label, desc, enabled, onToggle, bands, onChange, filterText, signalKey }: {
  label: string; desc: string; enabled: boolean; onToggle: () => void
  filterText?: string
  signalKey?: string
  bands: FraudBand[]; onChange: (bands: FraudBand[]) => void
}) {
  return (
    <div data-signal-key={signalKey} className="px-3 py-2 space-y-1.5">
      <div className="flex items-center gap-2.5">
        <IpqsToggle on={enabled} onToggle={onToggle} />
        <div>
          <span className={`text-sm font-medium ${enabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={label} filter={filterText} /></span>
          <span className="text-xs text-gray-400 ml-2"><Highlight text={desc} filter={filterText} /></span>
        </div>
      </div>
      {enabled && (
        <div className="pl-10 space-y-1">
          {bands.map((band, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="text-xs text-gray-400 w-4">≥</span>
              <IpqsScoreInput
                value={band.threshold}
                onChange={(v) => { const next = [...bands]; next[i] = { ...next[i], threshold: v }; onChange(next) }}
                min={0}
              />
              <span className="text-xs text-gray-400">score</span>
              <IpqsScoreInput value={band.score} onChange={(v) => { const next = [...bands]; next[i] = { ...next[i], score: v }; onChange(next) }} />
              <RemoveRowButton onClick={() => onChange(bands.filter((_, j) => j !== i))} />
            </div>
          ))}
          <button
            onClick={() => onChange([...bands, { threshold: 0, score: 0 }])}
            className="text-xs text-indigo-500 hover:text-indigo-700 pt-0.5"
          >+ Add band</button>
        </div>
      )}
    </div>
  )
}
