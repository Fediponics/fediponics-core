import type { ReactNode } from 'react'
import { Toggle } from './ScoringPrimitives.tsx'
import { LockableSection } from './LockableSection.tsx'

interface Props {
  useCustom: boolean
  setUseCustom: (v: boolean) => void
  text: string
  setText: (v: string) => void
  defaultList: readonly string[]
  // e.g. 'TLDs', 'domains', 'providers': used in "Default list (N <unitLabel>)".
  unitLabel: string
  defaultPrefix?: string // e.g. 'Default list' vs 'Default allowlist'.
  customLabel: string // e.g. 'Custom TLD list', 'Custom domain list'.
  placeholder: string
  rows: number
  extraNote?: ReactNode // Extra copy after the label.
  // Separator "Reset to default" uses to re-serialize defaultList; matches
  // formFromConfig's join (scannerForm.ts) so the text reads the same as on load.
  // Default ' ' (space); VPS host keywords use ', '.
  joinSeparator?: string
  // True when the plan lacks custom-list access; locks this toggle+textarea only.
  locked?: boolean
  // Extra content under the same `locked` flag (e.g. IpSignalsSection's ASN
  // blocklist), rendered inside the same LockableSection so both share one
  // lock note. Never wrap a separate LockableSection around this component.
  lockedWith?: ReactNode
}

// Shared toggle/"Reset to default"/textarea control for every "default list
// or override it" signal (TLDs, domains, providers).
export function CustomListOverride(p: Props) {
  const reset = () => { p.setUseCustom(false); p.setText(p.defaultList.join(p.joinSeparator ?? ' ')) }
  return (
    <LockableSection locked={p.locked}>
      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <Toggle
            size="sm"
            on={p.useCustom}
            onToggle={() => { if (!p.useCustom) p.setUseCustom(true); else reset() }}
          />
          <span className="text-xs text-gray-500">
            {p.useCustom ? p.customLabel : `${p.defaultPrefix ?? 'Default list'} (${p.defaultList.length} ${p.unitLabel})`}
            {p.extraNote}
          </span>
          {p.useCustom && (
            <button onClick={reset} className="text-xs text-indigo-500 hover:text-indigo-700">
              Reset to default
            </button>
          )}
        </div>
        {p.useCustom && (
          <textarea
            value={p.text}
            onChange={(e) => p.setText(e.target.value)}
            rows={p.rows}
            placeholder={p.placeholder}
            spellCheck={false}
            className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
          />
        )}
        {p.lockedWith}
      </div>
    </LockableSection>
  )
}
