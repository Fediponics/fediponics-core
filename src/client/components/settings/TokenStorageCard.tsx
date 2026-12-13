import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../../lib/api.ts'
import { BOT_SCANNER_API_DOCS_PATH } from '../BotScannerApiDocs.tsx'

interface TokenStorage { ephemeral: boolean; can_change: boolean; orphan_token_count: number }

// The instance's token storage. One setting for every tool, so it lives
// here; each tool's page shows what it means for that tool (TokenStorageNote).
export default function TokenStorageCard() {
  const [storage, setStorage] = useState<TokenStorage | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await apiFetch('/api/token-storage')
    if (res.ok) setStorage(await res.json())
  }, [])
  useEffect(() => { void load() }, [load])

  // Runs a request with the card locked, and always unlocks it, even offline.
  const busy = async (fail: string, request: () => Promise<void>) => {
    setSaving(true)
    setError(null)
    try { await request() } catch { setError(fail) } finally {
      setConfirming(false)
      setSaving(false)
    }
  }

  const save = (ephemeral: boolean) => busy('Could not change token storage.', async () => {
    const res = await apiFetch('/api/token-storage', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ephemeral }), silent: true,
    })
    const body = await res.json().catch(() => ({})) as TokenStorage & { error?: string }
    if (res.ok) setStorage(body)
    else setError(body.error ?? 'Could not change token storage.')
  })

  // The same action as the bot scanner page's banner; the count only shows in Ephemeral mode.
  const clearOrphans = () => busy('Could not remove the stored tokens.', async () => {
    const res = await apiFetch('/api/scanner/clear-orphan-tokens', { method: 'POST', silent: true })
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string }
      setError(body.error ?? 'Could not remove the stored tokens.')
    }
    await load()
  })

  if (!storage) return null
  const locked = !storage.can_change || saving
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3" data-testid="token-storage-card">
      <div>
        <h3 className="font-semibold text-gray-900">Token storage</h3>
        <p className="text-xs text-gray-500 mt-0.5">
          Whether this app keeps a Mastodon token after someone signs out. It applies to every tool on this instance.
        </p>
      </div>

      <div className="border border-gray-100 rounded-lg divide-y divide-gray-100">
        <label className={`flex items-start gap-2.5 px-3 py-2.5 ${locked ? '' : 'cursor-pointer'} ${!storage.ephemeral ? 'bg-indigo-50' : ''}`}>
          <input type="radio" name="token-storage" className="mt-1 h-4 w-4 text-indigo-600 focus:ring-indigo-500"
            checked={!storage.ephemeral && !confirming} disabled={locked}
            onChange={() => { if (confirming) setConfirming(false); else void save(false) }} />
          <div className="flex-1 min-w-0 text-xs text-gray-600 space-y-1">
            <p className="text-sm font-medium text-gray-800">Stored token (default)</p>
            <p>A tool&apos;s chosen account keeps its token after signing out, so the tools run unattended:</p>
            <ul className="list-disc list-inside space-y-0.5">
              <li>Bot scanner: scheduled, webhook and manual scans.</li>
              <li>Timeline scan: watches the stream all the time.</li>
              <li>Welcome posts: sent automatically when due.</li>
            </ul>
          </div>
        </label>
        <label className={`flex items-start gap-2.5 px-3 py-2.5 ${locked ? '' : 'cursor-pointer'} ${storage.ephemeral ? 'bg-indigo-50' : ''}`}>
          <input type="radio" name="token-storage" className="mt-1 h-4 w-4 text-indigo-600 focus:ring-indigo-500"
            checked={storage.ephemeral || confirming} disabled={locked} onChange={() => setConfirming(true)} />
          <div className="flex-1 min-w-0 text-xs text-gray-600 space-y-1">
            <p className="text-sm font-medium text-gray-800">Ephemeral (API only)</p>
            <p>
              Signing out always deletes the token, and signs out other devices using it, so nothing runs unattended.
              Admins trigger tools through the <Link to={BOT_SCANNER_API_DOCS_PATH} className="text-indigo-600 hover:underline">API</Link> with their own token:
            </p>
            <ul className="list-disc list-inside space-y-0.5">
              <li>Bot scanner: manual and API scans only.</li>
              <li>Timeline scan: runs only while its account is signed in.</li>
              <li>Welcome posts: sent when the API is called, from the caller&apos;s account.</li>
            </ul>
          </div>
        </label>
      </div>

      {confirming && !storage.ephemeral && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800 space-y-2" role="alert">
          <p>
            Switching to Ephemeral turns off the bot scanner&apos;s scheduled and webhook scans and automatic welcome posts,
            and signs out every token nobody is signed in with, except yours. Each tool keeps its chosen account and
            uses it again once that person signs in.
          </p>
          <div className="flex gap-2">
            <button onClick={() => void save(true)} disabled={saving}
              className="px-3 py-1 bg-amber-600 text-white rounded hover:bg-amber-700 disabled:opacity-50">Switch to Ephemeral</button>
            <button onClick={() => setConfirming(false)} disabled={saving}
              className="px-3 py-1 border border-amber-300 rounded hover:bg-amber-100 disabled:opacity-50">Cancel</button>
          </div>
        </div>
      )}
      {storage.orphan_token_count > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800 flex items-center gap-3 flex-wrap"
          data-testid="orphan-tokens">
          <p className="flex-1 min-w-[12rem]">
            {storage.orphan_token_count} stored {storage.orphan_token_count === 1 ? 'token is' : 'tokens are'} left from
            sign-ins that ended without signing out. In Ephemeral mode nothing needs {storage.orphan_token_count === 1 ? 'it' : 'them'}.
          </p>
          <button onClick={() => void clearOrphans()} disabled={locked}
            className="px-3 py-1 border border-amber-300 rounded hover:bg-amber-100 disabled:opacity-50">Remove stored tokens</button>
        </div>
      )}
      {!storage.can_change && <p className="text-xs text-gray-500">Only an administrator of this instance can change this.</p>}
      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
    </div>
  )
}
