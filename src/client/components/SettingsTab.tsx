import { useState, FormEvent, useEffect, useRef } from 'react'
import { apiFetch, redirectToElevation } from '../lib/api.ts'
import { LinkedInstance } from '../auth-types.ts'
import { INSTANCE_COLOR_PALETTE, resolveInstanceColor } from '../lib/instanceColors.ts'
import { tokenHasAnyWriteScope } from '../../shared/scope.ts'

interface SettingsTabProps {
  appRole: string
  currentInstanceUrl: string
  linkedInstances: LinkedInstance[]
  scope: string
  onLogout: () => void
  onSwitch: (inst: LinkedInstance) => void
  onColorChange: (tokenId: number, color: string | null) => void
}

export default function SettingsTab({ appRole, currentInstanceUrl, linkedInstances, scope, onLogout, onSwitch, onColorChange }: SettingsTabProps) {
  const hasWrite = tokenHasAnyWriteScope(scope)
  const isAdmin = appRole === 'owner' || appRole === 'admin'
  const [newInstanceUrl, setNewInstanceUrl] = useState('')
  const [demoMode, setDemoMode] = useState(() => {
    try { return localStorage.getItem('demoMode') === '1' } catch { return false }
  })
  const [openPicker, setOpenPicker] = useState<number | null>(null)
  const colorGenerationRef = useRef<Record<number, number>>({})

  useEffect(() => {
    if (openPicker === null) return
    const onDocClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-color-picker-root]')) setOpenPicker(null)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [openPicker])

  const handleSetColor = async (inst: LinkedInstance, color: string | null) => {
    const previous = inst.color
    const gen = (colorGenerationRef.current[inst.token_id] ?? 0) + 1
    colorGenerationRef.current[inst.token_id] = gen
    onColorChange(inst.token_id, color)
    setOpenPicker(null)
    try {
      const res = await apiFetch(`/auth/credentials/token/${inst.token_id}/color`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ color }),
      })
      if (!res.ok) throw new Error(`PATCH color failed: ${res.status}`)
    } catch {
      if (colorGenerationRef.current[inst.token_id] === gen) onColorChange(inst.token_id, previous)
    }
  }

  const handleToggleDemoMode = () => {
    const next = !demoMode
    setDemoMode(next)
    try { localStorage.setItem('demoMode', next ? '1' : '0') } catch { /* ignore */ }
  }

  const handleAddInstance = (e: FormEvent) => {
    e.preventDefault()
    const url = newInstanceUrl.trim()
    if (!url) return
    window.location.href = `/auth/login?instance=${encodeURIComponent(url)}`
  }

  const handleDeleteMyData = async (inst: LinkedInstance) => {
    const host = new URL(inst.instance_url).hostname
    if (!confirm(`Remove your access to ${host}? Your token and sessions for this instance will be deleted.`)) return

    const isActive = inst.instance_url === currentInstanceUrl
    const otherInstance = isActive ? linkedInstances.find(i => i.instance_url !== currentInstanceUrl) : null

    if (isActive && otherInstance) {
      await apiFetch('/auth/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token_id: otherInstance.token_id }),
      })
    }

    const res = await apiFetch(`/auth/credentials/token/${inst.token_id}`, { method: 'DELETE' })
    const data = await res.json()
    if (data.logged_out) onLogout()
    else onLogout()
  }

  const handleElevate = () => redirectToElevation()

  const handleDowngrade = async () => {
    if (!confirm(
      `Switch back to read-only access?\n\n` +
      `Your current token will be deleted from this app and revoked at your Mastodon instance. ` +
      `You'll need to sign in again to grant read-only access. ` +
      `Welcome posts and auto-actions will stop working until you re-elevate.`
    )) return
    const res = await apiFetch('/auth/downgrade', { method: 'POST' })
    if (!res.ok) return
    // revoked=false: local cleanup succeeded but Mastodon's revoke call
    // didn't — without a fresh consent prompt, signing back in may silently
    // re-grant write access. Warn the user before logging them out.
    const body = await res.json().catch(() => ({})) as { revoked?: boolean }
    if (body.revoked === false) {
      alert(
        `Your token was removed from this app, but your Mastodon instance couldn't be contacted to revoke it.\n\n` +
        `If you sign back in, Mastodon may silently re-issue write access under your prior grant. ` +
        `Open your Mastodon "Authorized apps" settings and revoke this app manually to be sure.`
      )
    }
    onLogout()
  }

  const handleDeleteInstanceData = async (inst: LinkedInstance) => {
    const host = new URL(inst.instance_url).hostname
    if (!confirm(`Delete ALL data for ${host}? This removes all users, sessions, bot scanner config, blocked users, and the OAuth registration. Everyone from this instance will be signed out.`)) return
    const res = await apiFetch(`/auth/credentials/instance/${inst.token_id}`, { method: 'DELETE' })
    const data = await res.json()
    if (data.logged_out) onLogout()
    else onLogout()
  }

  return (
    <div className="max-w-2xl space-y-6">
      <h2 className="text-xl font-semibold text-gray-900">Settings</h2>

      <div className="bg-white rounded-xl border border-gray-200 divide-y divide-gray-100">
        <div className="p-6">
          <h3 className="font-medium text-gray-900 mb-1">Connected instances</h3>
          <div className="text-sm text-gray-500 mb-1">
            <p><strong className="text-gray-700">Delete my data</strong> — removes your access token and sessions for that instance. Other users are not affected.</p>
            {isAdmin && <p className="mt-1"><strong className="text-gray-700">Delete instance</strong> — permanently removes all data for that instance: all users, sessions, bot scanner config, blocked users, and the OAuth registration.</p>}
          </div>
          <div className="space-y-2 mt-4">
            {linkedInstances.length === 0 ? (
              <p className="text-sm text-gray-400">No linked instances.</p>
            ) : (
              linkedInstances.map(inst => {
                const host = new URL(inst.instance_url).hostname
                const isActive = inst.instance_url === currentInstanceUrl
                const color = resolveInstanceColor(inst.instance_url, inst.color)
                const isCustom = inst.color !== null
                const pickerOpen = openPicker === inst.token_id
                return (
                  <div key={inst.token_id} className="flex items-center justify-between gap-3 py-2 px-3 rounded-lg bg-gray-50">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="relative flex-shrink-0" data-color-picker-root>
                        <button
                          type="button"
                          onClick={() => setOpenPicker(pickerOpen ? null : inst.token_id)}
                          aria-label={`Change color for ${host}`}
                          className="w-5 h-5 rounded-full border border-gray-300 shadow-sm hover:ring-2 hover:ring-offset-1 hover:ring-gray-300 transition"
                          style={{ backgroundColor: color }}
                        />
                        {pickerOpen && (
                          <div className="absolute z-10 top-full left-0 mt-2 p-3 bg-white rounded-lg border border-gray-200 shadow-lg w-48">
                            <div className="flex flex-wrap gap-2">
                              {INSTANCE_COLOR_PALETTE.map(swatch => (
                                <button
                                  key={swatch}
                                  type="button"
                                  onClick={() => handleSetColor(inst, swatch)}
                                  aria-label={swatch}
                                  className={`w-6 h-6 rounded-full border ${color.toLowerCase() === swatch ? 'border-gray-900 ring-2 ring-inset ring-white' : 'border-gray-300'}`}
                                  style={{ backgroundColor: swatch }}
                                />
                              ))}
                            </div>
                            {isCustom && (
                              <button
                                type="button"
                                onClick={() => handleSetColor(inst, null)}
                                className="mt-2 w-full text-xs text-gray-600 border border-gray-200 rounded px-2 py-1 hover:bg-gray-50"
                              >
                                Reset to default
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900 truncate">{host}</p>
                        {inst.username && <p className="text-xs text-gray-400">@{inst.username}</p>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      {isActive ? (
                        <span className="text-xs text-indigo-600 font-medium px-2 py-1 bg-indigo-50 rounded">Active</span>
                      ) : (
                        <button
                          onClick={() => onSwitch(inst)}
                          className="text-xs text-gray-600 border border-gray-200 rounded px-2 py-1 hover:bg-white transition-colors"
                        >
                          Switch
                        </button>
                      )}
                      <button
                        onClick={() => handleDeleteMyData(inst)}
                        className="text-xs text-red-500 border border-red-200 rounded px-2 py-1 hover:bg-red-50 transition-colors"
                      >
                        Delete my data
                      </button>
                      {isAdmin && (
                        <button
                          onClick={() => handleDeleteInstanceData(inst)}
                          className="text-xs text-red-700 border border-red-300 rounded px-2 py-1 hover:bg-red-50 transition-colors"
                        >
                          Delete instance
                        </button>
                      )}
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>

      </div>

      <div className="bg-white rounded-xl border border-gray-200 divide-y divide-gray-100">
        <div className="p-6">
          <h3 className="font-medium text-gray-900 mb-1">Add instance</h3>
          <p className="text-sm text-gray-500 mb-4">Connect an additional Mastodon instance to your account.</p>
          <form onSubmit={handleAddInstance} className="flex gap-2">
            <input
              type="text"
              placeholder="instance.social"
              value={newInstanceUrl}
              onChange={e => setNewInstanceUrl(e.target.value)}
              className="flex-1 text-sm border border-gray-200 rounded-lg px-3 py-2 focus:outline-none focus:border-indigo-400"
            />
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 transition-colors"
            >
              Connect
            </button>
          </form>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200">
        <div className="p-6">
          <h3 className="font-medium text-gray-900 mb-1">Mastodon permissions</h3>
          <p className="text-sm text-gray-500 mb-3">
            This app asks for the minimum permissions it needs. Write access is only required to
            post welcome statuses, take auto-actions on accounts, or perform manual moderator
            actions (suspend, silence, disable). You can grant or revoke it at any time.
          </p>
          <div className="text-sm mb-4">
            <span className="text-gray-500">Current access: </span>
            {hasWrite ? (
              <span className="font-medium text-amber-700">Read + write</span>
            ) : (
              <span className="font-medium text-green-700">Read-only</span>
            )}
          </div>
          {hasWrite ? (
            <button
              onClick={handleDowngrade}
              className="px-4 py-2 text-sm font-medium text-indigo-600 border border-indigo-300 rounded-lg hover:bg-indigo-50 transition-colors"
            >
              Switch to read-only
            </button>
          ) : (
            <button
              onClick={handleElevate}
              className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 transition-colors"
            >
              Grant write access
            </button>
          )}
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200">
        <div className="p-6">
          <h3 className="font-medium text-gray-900 mb-1">Privacy</h3>
          <p className="text-sm text-gray-500 mb-4">
            Blur email addresses in your browser throughout the app.
            Useful for demos, video conferencing, or working in public places.
          </p>
          <button
            onClick={handleToggleDemoMode}
            className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${demoMode ? 'text-white bg-indigo-600 hover:bg-indigo-700' : 'text-indigo-600 border border-indigo-300 hover:bg-indigo-50'}`}
          >
            {demoMode ? 'Blur email mode: ON' : 'Blur email mode: OFF'}
          </button>
        </div>
      </div>

    </div>
  )
}
