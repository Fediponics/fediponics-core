import { useEffect, useState } from 'react'
import { loadWarningPresets, onWarningPresetsChanged, presetLabel, type WarningPreset } from '../lib/warningPresets.ts'
import { fillWarningVariables, unfilledVariables, type WarningContext } from '../lib/warningVariables.ts'

interface Props {
  text: string
  onTextChange: (text: string) => void
  sendEmail: boolean
  onSendEmailChange: (send: boolean) => void
  // Mastodon only notifies local accounts. Off means no email and no in-app notice.
  isLocal: boolean
  required: boolean
  // For loading presets and linking to their page; neither happens without it.
  instanceHost: string | null
  // Values for the presets' {variables}.
  context: WarningContext
}

// Preset picker, custom warning text and email toggle, mirroring Mastodon's
// account action form. Picking a preset fills the text, which stays editable.
export default function WarningFields({ text, onTextChange, sendEmail, onSendEmailChange, isLocal, required, instanceHost, context }: Props) {
  const [presets, setPresets] = useState<WarningPreset[]>([])
  const unfilled = unfilledVariables(text)

  useEffect(() => {
    if (!instanceHost) return
    let live = true
    const load = () => { loadWarningPresets(instanceHost).then(list => { if (live) setPresets(list) }) }
    load()
    // Including edits made in another tab via "Manage presets".
    const unsubscribe = onWarningPresetsChanged(load)
    return () => { live = false; unsubscribe() }
  }, [instanceHost])

  return (
    <div className="space-y-3 border-t border-gray-100 pt-4">
      {presets.length > 0 && (
        <label className="block">
          <span className="block text-xs font-semibold text-gray-600 mb-1">Warning preset</span>
          <select
            value=""
            onChange={(e) => {
              const preset = presets.find(p => String(p.id) === e.target.value)
              if (preset) onTextChange(fillWarningVariables(preset.text, context))
            }}
            className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="">Choose a preset to fill in the warning…</option>
            {presets.map(p => <option key={p.id} value={p.id}>{presetLabel(p)}</option>)}
          </select>
        </label>
      )}

      <div>
        <label className="block">
          <span className="block text-xs font-semibold text-gray-600 mb-1">
            Custom warning{required ? '' : ' (optional)'}
          </span>
          <textarea
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
            rows={4}
            placeholder="Explain to the user why action is being taken…"
            className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 resize-y focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </label>
        {unfilled.length > 0 && (
          <p className="text-xs text-amber-700 mt-1">
            Not filled in here: {unfilled.map(n => `{${n}}`).join(', ')}. Edit the text before sending.
          </p>
        )}
        <p className="text-xs text-gray-500 mt-1">
          Kept on the strike, and sent to the user if they're notified.
          {instanceHost && (
            <> <a href={`/${instanceHost}/warning_presets`} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">Manage presets ↗</a></>
          )}
        </p>
      </div>

      {isLocal && (
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={sendEmail} onChange={(e) => onSendEmailChange(e.target.checked)} />
          Notify the user (email and Mastodon notification)
        </label>
      )}
    </div>
  )
}
