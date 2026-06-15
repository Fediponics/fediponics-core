import { useEffect, useState } from 'react'
import { useParams, Link } from 'react-router-dom'

interface DiffItem {
  key: string
  label: string
  value: boolean | number
  default_value: boolean | number
  words?: string[]
  targets?: { displayName: boolean; bio: boolean; posts: boolean }
}

interface DiffSection {
  label: string
  items: DiffItem[]
}

interface PublicScannerProfile {
  instance_url: string
  scanner_enabled: boolean
  sections: DiffSection[]
}

function formatValue(value: boolean | number): string {
  if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled'
  return String(value)
}

function ValueBadge({ value }: { value: boolean | number }) {
  if (typeof value === 'boolean') {
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${
        value ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'
      }`}>
        {value ? 'Enabled' : 'Disabled'}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-700">
      {value}
    </span>
  )
}

export default function ScannerPublicProfile() {
  const { hostname } = useParams<{ hostname: string }>()
  const [profile, setProfile] = useState<PublicScannerProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [unauthorized, setUnauthorized] = useState(false)

  useEffect(() => {
    if (!hostname) return
    fetch(`/public/scanner/${hostname}`)
      .then(async (res) => {
        if (res.status === 401) { setUnauthorized(true); return }
        if (res.status === 404) { setNotFound(true); return }
        if (!res.ok) { setNotFound(true); return }
        setProfile(await res.json() as PublicScannerProfile)
      })
      .catch(() => setNotFound(true))
      .finally(() => setLoading(false))
  }, [hostname])

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-gray-400 text-sm">Loading…</div>
      </div>
    )
  }

  if (unauthorized) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center space-y-3">
          <p className="text-gray-500 text-sm">Sign in to view scanner profiles.</p>
          <Link to="/signin" className="text-xs text-indigo-600 hover:text-indigo-800">Sign in →</Link>
        </div>
      </div>
    )
  }

  if (notFound || !profile) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center space-y-3">
          <p className="text-gray-500 text-sm">No public scanner profile for <strong>{hostname}</strong>.</p>
          <Link to="/" className="text-xs text-indigo-600 hover:text-indigo-800">← Home</Link>
        </div>
      </div>
    )
  }

  const instanceHostname = (() => {
    try { return new URL(profile.instance_url).hostname } catch { return hostname ?? '' }
  })()

  return (
    <div className="min-h-screen relative p-4 py-8" style={{ backgroundColor: '#e0e7ff' }}>
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ backgroundImage: "url('/plant-background.png')", backgroundRepeat: 'repeat', backgroundSize: '10%', opacity: 0.3 }}
      />
      <div className="max-w-2xl mx-auto relative space-y-4">

        {/* Header */}
        <div className="bg-white rounded-2xl shadow-sm p-6 text-center">
          <div className="text-4xl mb-2">🛡️</div>
          <h1 className="text-xl font-bold text-gray-900">{instanceHostname}</h1>
          <p className="text-sm text-gray-500 mt-1">Bot scanner transparency report</p>
          <div className="mt-3 flex items-center justify-center gap-2">
            <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${
              profile.scanner_enabled
                ? 'bg-green-100 text-green-700 ring-1 ring-green-200'
                : 'bg-gray-100 text-gray-500 ring-1 ring-gray-200'
            }`}>
              <span className={`inline-flex rounded-full h-2 w-2 ${profile.scanner_enabled ? 'bg-green-500' : 'bg-gray-400'}`} />
              {profile.scanner_enabled ? 'Scanner active' : 'Scanner stopped'}
            </span>
          </div>
        </div>

        {/* Diff sections */}
        {profile.sections.length === 0 ? (
          <div className="bg-white rounded-xl shadow-sm p-5 text-center text-sm text-gray-500">
            All scanner settings are at their defaults.
          </div>
        ) : (
          profile.sections.map((section) => (
            <div key={section.label} className="bg-white rounded-xl shadow-sm overflow-hidden">
              <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-100">
                <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{section.label}</span>
              </div>
              <ul className="divide-y divide-gray-50">
                {section.items.map((item) => (
                  <li key={item.key} className="px-4 py-3 space-y-2">
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-sm text-gray-700">{item.label}</span>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <span className="text-xs text-gray-400 line-through">{formatValue(item.default_value)}</span>
                        <span className="text-gray-300">→</span>
                        <ValueBadge value={item.value} />
                      </div>
                    </div>
                    {item.targets && (
                      <div className="flex gap-1.5">
                        {([['displayName', 'Name'], ['bio', 'Bio'], ['posts', 'Posts']] as const).map(([k, label]) => (
                          <span key={k} className={`text-xs px-1.5 py-0.5 rounded font-medium ${item.targets![k] ? 'bg-indigo-50 text-indigo-600' : 'bg-gray-50 text-gray-400'}`}>
                            {label}
                          </span>
                        ))}
                      </div>
                    )}
                    {item.words && item.words.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {item.words.map((w) => (
                          <span key={w} className="text-xs bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded font-mono">{w}</span>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}

        <p className="text-center text-xs text-gray-400 pb-2">
          Powered by{' '}
          <Link to="/about" className="text-indigo-400 hover:text-indigo-600">Fediponics</Link>
        </p>
      </div>
    </div>
  )
}
