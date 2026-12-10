import { useCallback, useEffect, useState } from 'react'
import { apiFetch, parseApiError } from '../../lib/api.ts'
import { formatDateTime } from '../../lib/formatDate.ts'

interface SignedInBrowser {
  id: string
  current: boolean
  signed_in_at: number
  last_used_at: number
  instances: string[]
}

const host = (url: string) => { try { return new URL(url).hostname } catch { return url } }
const when = (unix: number) => formatDateTime(new Date(unix * 1000))
const UNREACHABLE = 'Could not reach the server. Please try again.'

// Where this account is signed in, one row per browser. Sign out here ends
// only this browser; the list can end any other, or all of them at once.
export default function SignedInDevices({ onLogout }: { onLogout: () => void }) {
  const [browsers, setBrowsers] = useState<SignedInBrowser[] | null>(null)
  const [ephemeral, setEphemeral] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/auth/browsers')
      if (!res.ok) { setError(await parseApiError(res)); return }
      const body = await res.json() as { browsers: SignedInBrowser[]; ephemeral_instances?: string[] }
      setBrowsers(body.browsers)
      setEphemeral(body.ephemeral_instances ?? [])
    } catch {
      setError(UNREACHABLE)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const signOutOther = async (id: string) => {
    setBusy(id)
    setError('')
    try {
      const res = await apiFetch(`/auth/browsers/${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (!res.ok) setError(await parseApiError(res))
      await load()
    } catch {
      setError(UNREACHABLE)
    } finally {
      setBusy(null)
    }
  }

  const signOutEverywhere = async () => {
    if (!confirm('Sign out everywhere?\n\nEvery device signed in to this account, this one included, will have to sign in again.')) return
    setBusy('everywhere')
    setError('')
    try {
      const res = await apiFetch('/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ everywhere: true }),
      })
      if (!res.ok) { setError(await parseApiError(res)); return }
      onLogout()
    } catch {
      setError(UNREACHABLE)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200">
      <div className="p-6">
        <h3 className="font-medium text-gray-900 mb-1">Where you're signed in</h3>
        <p className="text-sm text-gray-500 mb-4">
          Each browser or device you have signed in on.{' '}
          Signing out on one leaves the others signed in
          {ephemeral.length > 0
            ? `, except on ${ephemeral.map(host).join(', ')}: token storage there is Ephemeral, so signing out on this device deletes the token and signs out every device there.`
            : '.'}
        </p>
        {error && <p role="alert" className="text-sm text-red-600 mb-3">{error}</p>}
        {browsers == null ? (
          !error && <p className="text-sm text-gray-400">Loading…</p>
        ) : (
          <ul className="divide-y divide-gray-100 mb-4">
            {browsers.map(b => (
              <li key={b.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900">
                    {b.current ? 'This device' : 'Another device'}
                    <span className="font-normal text-gray-500"> · {b.instances.map(host).join(', ')}</span>
                  </p>
                  <p className="text-xs text-gray-500">
                    Signed in {when(b.signed_in_at)} · last active {when(b.last_used_at)}
                  </p>
                </div>
                {!b.current && (
                  <button
                    onClick={() => signOutOther(b.id)}
                    disabled={busy != null}
                    className="px-3 py-1.5 text-sm text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors"
                  >
                    {busy === b.id ? 'Signing out…' : 'Sign out'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <button
          onClick={signOutEverywhere}
          disabled={busy != null}
          className="px-4 py-2 text-sm font-medium text-red-600 border border-red-300 rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors"
        >
          Sign out everywhere
        </button>
      </div>
    </div>
  )
}
