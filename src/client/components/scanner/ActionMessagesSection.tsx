import { useState } from 'react'
import { DEFAULT_ACTION_MESSAGES, ACTION_MESSAGE_MAX_LENGTH } from '../../../shared/scanner-defaults.ts'
import type { ScannerFormHandle } from './useScannerFormState.ts'

// Collapsible editor for the messages Mastodon shows a user when the scanner acts on their account.
export function ActionMessagesSection({ form }: { form: ScannerFormHandle }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="pt-3 border-t border-gray-100">
      <button
        onClick={() => setOpen(o => !o)}
        className="text-xs font-medium text-gray-600 hover:text-gray-800 flex items-center gap-1"
      >
        <span>{open ? '▾' : '▸'}</span>
        <span>Action messages</span>
        <span className="font-normal text-gray-400">(shown to the user in Mastodon when their account is actioned)</span>
      </button>
      {open && (
        <div className="mt-2">
          <p className="text-xs text-gray-500 mb-2">
            Edit the text to customize. Supports
            {' '}<code className="px-1 py-0.5 rounded bg-gray-100 text-gray-700">{'{{username}}'}</code> — the local username.
          </p>
          <div className="space-y-3">
            {([
              ['silence', 'Silence/limit', form.silenceActionMessage, form.setSilenceActionMessage, form.silenceEnabled, DEFAULT_ACTION_MESSAGES.silenced],
              ['freeze', 'Freeze (disable)', form.freezeActionMessage, form.setFreezeActionMessage, form.freezeEnabled, DEFAULT_ACTION_MESSAGES.frozen],
              ['suspend', 'Suspend', form.suspendActionMessage, form.setSuspendActionMessage, form.suspendEnabled, DEFAULT_ACTION_MESSAGES.suspended],
            ] as const).map(([key, label, value, setValue, enabled, defaultMsg]) => (
              <div key={key}>
                <div className="flex items-baseline justify-between mb-1">
                  <label className={`text-xs font-medium ${enabled ? 'text-gray-700' : 'text-gray-400'}`}>{label}</label>
                  <div className="flex items-center gap-2">
                    {value.trim() !== defaultMsg && value.trim() !== '' && (
                      <button
                        type="button"
                        onClick={() => setValue(defaultMsg)}
                        className="text-xs text-indigo-500 hover:text-indigo-700"
                      >
                        Reset to default
                      </button>
                    )}
                    <span className="text-xs text-gray-400">{value.length}/{ACTION_MESSAGE_MAX_LENGTH}</span>
                  </div>
                </div>
                <textarea
                  value={value}
                  onChange={(e) => setValue(e.target.value.slice(0, ACTION_MESSAGE_MAX_LENGTH))}
                  rows={2}
                  className="w-full text-sm px-3 py-2 border border-gray-200 rounded-lg focus:border-indigo-300 focus:ring-1 focus:ring-indigo-200 outline-none resize-y font-mono"
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
