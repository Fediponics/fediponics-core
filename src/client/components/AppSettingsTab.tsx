import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api.ts'
import { isAdminOrOwner as checkAdminOrOwner } from '../lib/appRole.ts'
import { CORE_SIGNUP_MODES } from '../../shared/signup-modes.ts'

const SIGNUP_MODE_LABELS: Record<string, string> = {
  open: 'Open',
  closed: 'Closed',
}

const SIGNUP_MODE_DESCRIPTIONS: Record<string, string> = {
  open: 'Anyone with a staff role on a Mastodon instance can sign in.',
  closed: 'No new users can sign in.',
}

export default function AppSettingsTab({
  myAppRole,
  extraSignupModes = [],
  extraSignupModeLabels = {},
  extraSignupModeDescriptions = {},
}: {
  myAppRole: 'owner' | 'admin' | 'user'
  extraSignupModes?: string[]
  extraSignupModeLabels?: Record<string, string>
  extraSignupModeDescriptions?: Record<string, string>
}) {
  const signupModes = [...CORE_SIGNUP_MODES, ...extraSignupModes]
  const signupModeLabels = { ...SIGNUP_MODE_LABELS, ...extraSignupModeLabels }
  const signupModeDescriptions = { ...SIGNUP_MODE_DESCRIPTIONS, ...extraSignupModeDescriptions }
  const [signupMode, setSignupModeState] = useState<string>('open')
  const [botScannerDisabled, setBotScannerDisabled] = useState(false)
  const [botScannerMessage, setBotScannerMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [scannerSaving, setScannerSaving] = useState(false)
  const isAdminOrOwner = checkAdminOrOwner(myAppRole)
  const [scannerOpen, setScannerOpen] = useState(false)

  useEffect(() => {
    fetch('/api/app/settings')
      .then(r => r.ok ? r.json() : r.text().then(t => Promise.reject(t)))
      .then((d: { signup_mode: string; bot_scanner_disabled: boolean; bot_scanner_disabled_message: string }) => {
        setSignupModeState(d.signup_mode)
        setBotScannerDisabled(d.bot_scanner_disabled)
        setBotScannerMessage(d.bot_scanner_disabled_message)
        setLoading(false)
      })
      .catch(err => { setError(String(err)); setLoading(false) })
  }, [])

  const changeSignupMode = async (mode: string) => {
    setSaving(true)
    try {
      const res = await apiFetch('/api/app/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signup_mode: mode }),
      })
      if (!res.ok) throw new Error(await res.text())
      setSignupModeState(mode)
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to update settings')
    } finally {
      setSaving(false)
    }
  }

  const saveScannerNotice = async (disabled: boolean, message: string): Promise<boolean> => {
    setScannerSaving(true)
    try {
      const res = await apiFetch('/api/app/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bot_scanner_disabled: disabled, bot_scanner_disabled_message: message }),
      })
      if (!res.ok) throw new Error(await res.text())
      return true
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to update scanner settings')
      return false
    } finally {
      setScannerSaving(false)
    }
  }

  const toggleScannerDisabled = async () => {
    const previous = botScannerDisabled
    const next = !previous
    setBotScannerDisabled(next)
    const ok = await saveScannerNotice(next, botScannerMessage)
    if (!ok) setBotScannerDisabled(previous)
  }

  if (loading) return <div className="text-sm text-gray-500">Loading…</div>
  if (error) return <div className="text-sm text-red-500">{error}</div>

  return (
    <div className="max-w-2xl space-y-6">
      <h2 className="text-xl font-bold text-gray-900">App Settings</h2>

      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100">
          <p className="text-sm font-semibold text-gray-800">Signup Mode</p>
          <p className="text-xs text-gray-500 mt-0.5">Controls who can sign in to this app.</p>
        </div>
        <div className="px-5 py-4">
          <div className="flex items-center gap-2 flex-wrap mb-3">
            {signupModes.map((m) => (
              <button
                key={m}
                onClick={() => changeSignupMode(m)}
                disabled={!isAdminOrOwner || saving}
                className={`px-3 py-1.5 text-sm rounded-lg border transition-colors disabled:opacity-50 ${
                  signupMode === m
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white text-gray-700 border-gray-300 hover:border-indigo-400'
                }`}
              >
                {signupModeLabels[m]}
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-500">{signupModeDescriptions[signupMode]}</p>
        </div>
      </div>

      <div className={`bg-white border rounded-xl overflow-hidden ${botScannerDisabled ? 'border-amber-200' : 'border-gray-200'}`}>
        <button
          type="button"
          onClick={() => setScannerOpen(!scannerOpen)}
          className="w-full flex items-center justify-between px-5 py-4 text-left hover:bg-gray-50 transition-colors"
        >
          <div>
            <p className="text-sm font-semibold text-gray-800">Bot Scanner</p>
            {!scannerOpen && (
              <p className="text-xs mt-0.5">
                {botScannerDisabled
                  ? <span className="text-amber-600 font-medium">Disabled — notice is active</span>
                  : <span className="text-gray-500">Running normally</span>}
              </p>
            )}
          </div>
          <svg
            className={`w-4 h-4 text-gray-400 shrink-0 transition-transform ${scannerOpen ? 'rotate-180' : ''}`}
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        {scannerOpen && (
          <div className="px-5 pb-5 space-y-4 border-t border-gray-100">
            <div className="flex items-center justify-between pt-4">
              <div>
                <p className="text-sm font-medium text-gray-800">Disable all bot scanners</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {botScannerDisabled ? 'Bot scanners are currently disabled for all accounts.' : 'Bot scanners run normally for all accounts.'}
                </p>
              </div>
              <button
                onClick={toggleScannerDisabled}
                disabled={!isAdminOrOwner || scannerSaving}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                  botScannerDisabled ? 'bg-amber-500' : 'bg-gray-200'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                    botScannerDisabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="space-y-2 pt-4 border-t border-gray-100">
              <label className="text-xs font-semibold text-gray-600">
                Notice message {botScannerDisabled ? 'shown to users' : '(shown when disabled)'}
              </label>
              <textarea
                value={botScannerMessage}
                onChange={(e) => setBotScannerMessage(e.target.value)}
                disabled={!isAdminOrOwner || scannerSaving}
                maxLength={500}
                rows={3}
                placeholder="e.g. Bot scanning is temporarily disabled for maintenance. It will resume shortly."
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-50 resize-none"
              />
              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-400">{botScannerMessage.length}/500</span>
                <button
                  onClick={() => saveScannerNotice(botScannerDisabled, botScannerMessage)}
                  disabled={!isAdminOrOwner || scannerSaving}
                  className="px-3 py-1.5 text-sm rounded-lg bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50 transition-colors"
                >
                  {scannerSaving ? 'Saving…' : 'Save message'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
