import { useEffect, useState } from 'react'
import { ALIAS_PROVIDER_GROUPS } from '../../../shared/alias-providers.ts'
import { SignalRow } from './ScoringPrimitives.tsx'

function AliasProvidersModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [onClose])

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-xl w-full max-w-xl max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 pt-6 pb-4 border-b border-gray-100">
          <h2 className="text-lg font-semibold text-gray-900">Covered alias services</h2>
        </div>

        <div className="px-6 py-4 space-y-5 text-sm text-gray-700">
          <p>
            These services generate private forwarding addresses tied to a real account (Apple ID, Firefox account, etc.).
            Unlike public shared inboxes (mailinator, yopmail), they don't expose the user's inbox to anyone else — so they score lower.
          </p>
          <div className="space-y-3">
            {ALIAS_PROVIDER_GROUPS.map((group) => (
              <div key={group.name}>
                <p className="font-medium text-gray-800 mb-1">{group.name}</p>
                <div className="space-y-1">
                  {group.domains.map((d) => (
                    <div key={d} className="font-mono text-xs bg-gray-50 border border-gray-100 rounded-md px-3 py-1.5">{d}</div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-500">
            Parent-domain matching is used, so premium subdomains (e.g. <span className="font-mono">mask@custom.mozmail.com</span>) are also covered.
          </p>
        </div>

        <div className="px-6 py-4 border-t border-gray-100 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 font-medium"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

export function AliasSignalRow({ label, desc, enabled, score, onToggle, onScore, filterText }: {
  label: string; desc: string
  enabled: boolean; score: number; onToggle: () => void; onScore: (v: number) => void
  filterText?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <SignalRow label={label} desc={desc} enabled={enabled} score={score} onToggle={onToggle} onScore={onScore} filterText={filterText} />
      <div className="pl-[46px] pr-3 pb-2 -mt-1">
        <button
          onClick={() => setOpen(true)}
          className="text-xs text-indigo-600 hover:text-indigo-800 hover:underline text-left"
        >
          Which services are covered?
        </button>
      </div>
      {open && <AliasProvidersModal onClose={() => setOpen(false)} />}
    </div>
  )
}
