import { useState } from 'react'
import { apiFetch } from '../lib/api.ts'
import { TimezoneSelect } from './scanner/TimezoneSelect.tsx'
import { DEFAULT_MAX_POSTS_PER_HOUR } from '../../shared/onboarding-limits.ts'
import type { OnboardingTokenInfo } from './OnboardingKeySection.tsx'

const HOURS = Array.from({ length: 24 }, (_, h) => h)
const fmtHour = (h: number) => `${String(h).padStart(2, '0')}:00`

// Quiet hours (hold sends during a window) + a rolling-hour posts cap. Reads
// the current values off the shared config response and POSTs to
// /api/onboarding/send-controls, then hands the fresh config back to the parent.
export function OnboardingSendControls({ config, onSaved }: {
  config: OnboardingTokenInfo
  onSaved: (updated: OnboardingTokenInfo & { enabled: boolean }) => void
}) {
  const [open, setOpen] = useState(false)
  const [quietEnabled, setQuietEnabled] = useState(config.quiet_hours_start !== null && config.quiet_hours_end !== null)
  const [start, setStart] = useState(config.quiet_hours_start ?? 22)
  const [end, setEnd] = useState(config.quiet_hours_end ?? 7)
  // Default to the admin's browser timezone when none is stored, so enabling a quiet
  // window without opening the picker doesn't silently fall back to UTC on the server.
  const [tz, setTz] = useState(config.quiet_hours_tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? '')
  // NULL (never set) shows the effective default; an explicit 0 stays 0 (unlimited).
  const [maxPerHour, setMaxPerHour] = useState(config.max_posts_per_hour ?? DEFAULT_MAX_POSTS_PER_HOUR)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const sameHour = quietEnabled && start === end

  const save = async () => {
    if (sameHour) { setError('Quiet hours start and end cannot be the same.'); return }
    setSaving(true)
    setError(null)
    setSaved(false)
    const res = await apiFetch('/api/onboarding/send-controls', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quiet_hours_start: quietEnabled ? start : null,
        quiet_hours_end: quietEnabled ? end : null,
        quiet_hours_tz: quietEnabled ? (tz || null) : null,
        // Send the raw value: 0 is an explicit "unlimited", not "use default".
        max_posts_per_hour: maxPerHour,
      }),
    })
    if (res.ok) {
      onSaved(await res.json() as OnboardingTokenInfo & { enabled: boolean })
      setSaved(true)
    } else {
      const body = await res.json().catch(() => ({})) as { error?: string }
      setError(body.error ?? res.statusText)
    }
    setSaving(false)
  }

  // One-line summary of the *saved* config, shown while collapsed. An unset cap
  // (null) falls back to the effective default; an explicit 0 is unlimited.
  const effectiveCap = config.max_posts_per_hour ?? DEFAULT_MAX_POSTS_PER_HOUR
  const summaryParts: string[] = []
  if (config.quiet_hours_start !== null && config.quiet_hours_end !== null) {
    summaryParts.push(`Quiet ${fmtHour(config.quiet_hours_start)}–${fmtHour(config.quiet_hours_end)}`)
  }
  summaryParts.push(effectiveCap > 0 ? `≤ ${effectiveCap}/hr` : 'no rate limit')
  const summary = summaryParts.join(' · ')

  // Collapsed: a small inline button that takes almost no room. Expands to the
  // full panel on click.
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={false}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
      >
        <span>⚙ Send controls</span>
        <span className="text-gray-400">· {summary}</span>
      </button>
    )
  }

  return (
    <div className="bg-white border border-gray-200 rounded-xl">
      <button
        type="button"
        onClick={() => setOpen(false)}
        className="w-full flex items-center justify-between gap-2 px-4 py-2.5 text-left"
        aria-expanded={true}
      >
        <span className="text-sm font-semibold text-gray-900">Send controls</span>
        <span className="text-gray-400 text-xs">▲</span>
      </button>

      <div className="px-4 pb-4 space-y-4 border-t border-gray-100 pt-4">
      {/* Quiet hours group */}
      <fieldset className="rounded-lg border border-gray-200 p-3">
        <label className="flex items-center gap-2 text-sm font-medium text-gray-800">
          <input type="checkbox" checked={quietEnabled} onChange={e => { setQuietEnabled(e.target.checked); setSaved(false) }} />
          Hold sends during quiet hours
        </label>
        <p className="mt-1 text-xs text-gray-500">Posts wait until the window ends, so a welcome never lands in the middle of the night.</p>

        {quietEnabled && (
          <div className="mt-3 space-y-2 border-t border-gray-100 pt-3">
            <div className="flex flex-wrap items-center gap-2 text-sm text-gray-700">
              <span>From</span>
              <select value={start} onChange={e => { setStart(Number(e.target.value)); setSaved(false) }} className="border border-gray-200 rounded px-2 py-1 text-sm">
                {HOURS.map(h => <option key={h} value={h}>{fmtHour(h)}</option>)}
              </select>
              <span>to</span>
              <select value={end} onChange={e => { setEnd(Number(e.target.value)); setSaved(false) }} className="border border-gray-200 rounded px-2 py-1 text-sm">
                {HOURS.map(h => <option key={h} value={h}>{fmtHour(h)}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-gray-700">Time zone</span>
              <TimezoneSelect value={tz} onChange={v => { setTz(v); setSaved(false) }} />
            </div>
            {sameHour && <p className="text-xs text-red-600">Start and end cannot be the same hour.</p>}
          </div>
        )}
      </fieldset>

      {/* Pacing group */}
      <fieldset className="rounded-lg border border-gray-200 p-3">
        <label htmlFor="ob-max-per-hour" className="text-sm font-medium text-gray-800">Rate limit</label>
        <p className="mt-1 mb-2 text-xs text-gray-500">Cap how many onboarding posts go out per hour, so a signup spike never looks like a burst of spam.</p>
        <div className="flex items-center gap-2 text-sm text-gray-700">
          <span>Max</span>
          <input
            id="ob-max-per-hour" type="number" min={0} value={maxPerHour}
            onChange={e => { setMaxPerHour(Math.max(0, Math.floor(Number(e.target.value) || 0))); setSaved(false) }}
            className="w-24 border border-gray-200 rounded px-2 py-1 text-sm"
          />
          <span>posts per hour</span>
          <span className="text-xs text-gray-400">(0 = unlimited)</span>
        </div>
      </fieldset>

      {error && <p className="text-xs text-red-600">{error}</p>}

      <div className="flex items-center gap-3">
        <button
          onClick={save}
          disabled={saving || sameHour}
          className="px-3 py-1.5 text-sm rounded-lg bg-gray-900 text-white hover:bg-gray-800 disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save send controls'}
        </button>
        {saved && <span className="text-xs text-green-600">Saved</span>}
      </div>
      </div>
    </div>
  )
}
