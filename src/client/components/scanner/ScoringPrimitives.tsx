import { useState } from 'react'
import type { SignalCheck } from '../../../shared/scanner-signal-configs.ts'
import { useCommittedNumberInput } from '../../lib/useCommittedNumberInput.ts'
import { highlightParts, sectionMatchesFilter } from './scoringFilter.ts'

export function Highlight({ text, filter }: { text: string; filter?: string }) {
  const parts = highlightParts(text, filter ?? '')
  if (parts.length === 1 && !parts[0].highlighted) return <>{text}</>
  return <>{parts.map((p, i) =>
    p.highlighted
      ? <mark key={i} className="bg-yellow-200 text-inherit rounded-sm">{p.text}</mark>
      : p.text
  )}</>
}

export function Toggle({ on, onToggle, size = 'md', disabled = false, title, 'aria-label': ariaLabel }: { on: boolean; onToggle: () => void; size?: 'sm' | 'md'; disabled?: boolean; title?: string; 'aria-label'?: string }) {
  // `title` is on the wrapping span, not the button itself: Firefox doesn't
  // fire hover events on disabled form controls at all, so a title on a
  // disabled <button> silently never shows there — wrapping sidesteps that
  // cross-browser quirk. The span (not the button) carries the layout
  // classes that used to live on the button, so it still sits correctly in
  // a flex row.
  if (size === 'sm') {
    return (
      <span title={title} className="inline-flex shrink-0">
        <button
          onClick={onToggle}
          disabled={disabled}
          aria-label={ariaLabel}
          className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${on ? 'bg-indigo-400' : 'bg-gray-200'} disabled:opacity-50 disabled:cursor-not-allowed`}
        >
          <span className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
        </button>
      </span>
    )
  }
  return (
    <span title={title} className="inline-flex shrink-0 mt-1">
      <button
        onClick={onToggle}
        disabled={disabled}
        aria-label={ariaLabel}
        className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors ${on ? 'bg-indigo-500' : 'bg-gray-200'} disabled:opacity-50 disabled:cursor-not-allowed`}
      >
        <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
      </button>
    </span>
  )
}

export function ScoreInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const { text, handleChange, handleFocus, handleBlur } = useCommittedNumberInput(value, onChange)

  return (
    <input
      type="number"
      min={1}
      max={100}
      value={text}
      onChange={handleChange}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className="w-16 px-2 py-1 border border-gray-200 rounded-lg text-sm text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
    />
  )
}

// The "✕" remove-row control shared by every editable tier/band/entry list
// (fraud bands, country entries, unconfirmed-email periods): a plain button
// with no confirmation, since these lists are edited freely before saving.
export function RemoveRowButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-xs text-gray-300 hover:text-red-400 px-1"
    >✕</button>
  )
}

function renderDesc(desc: string, score: number): string {
  return desc.replace(/×(\d+\.?\d*)/g, (_, m) => `+${Math.round(score * parseFloat(m))}`)
}

export function SignalRow({ label, desc, enabled, score, onToggle, onScore, link, filterText, subtract }: {
  label: string; desc: string
  enabled: boolean; onToggle: () => void
  score: number; onScore: (v: number) => void
  link?: { href: string; label: string }
  filterText?: string
  subtract?: boolean
}) {
  const displayDesc = renderDesc(desc, score)
  return (
    <div className="px-3 py-2.5 flex items-start gap-2.5">
      <Toggle on={enabled} onToggle={onToggle} />
      <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4 sm:min-h-[30px]">
        <div>
          <span className={`text-sm font-medium ${enabled ? 'text-gray-800' : 'text-gray-400'}`}>
            <Highlight text={label} filter={filterText} />
          </span>
          <span className="text-xs text-gray-400 ml-2">
            <Highlight text={displayDesc} filter={filterText} />
            {link && <>{' '}<a href={link.href} target="_blank" rel="noopener noreferrer" className="underline hover:text-gray-600">{link.label}</a></>}
          </span>
        </div>
        {enabled && (
          subtract ? (
            <div className="flex items-center gap-1.5 shrink-0 bg-green-50 border border-green-200 rounded-lg pl-2 pr-1 py-1">
              <label className="text-xs font-medium text-green-700 whitespace-nowrap">− Subtracts</label>
              <ScoreInput value={score} onChange={onScore} />
            </div>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              <label className="text-xs text-gray-500">Score</label>
              <ScoreInput value={score} onChange={onScore} />
            </div>
          )
        )}
      </div>
    </div>
  )
}

export function signalAccessor<T extends object>(cfg: T, set: (v: T) => void) {
  return (field: keyof T) => {
    const check = cfg[field] as SignalCheck
    return {
      enabled: check.enabled,
      score: check.score,
      onToggle: () => set({ ...cfg, [field as string]: { ...check, enabled: !check.enabled } }),
      onScore: (v: number) => set({ ...cfg, [field as string]: { ...check, score: v } }),
    }
  }
}

export function CollapsibleSection({ title, count, children, filterText, signals }: {
  title: string; count: number; children: React.ReactNode
  filterText?: string
  signals?: Array<{ label: string; desc?: string }>
}) {
  const [open, setOpen] = useState(false)
  const hasMatch = sectionMatchesFilter(title, signals ?? [], filterText ?? '')
  const isOpen = hasMatch || open
  return (
    <div className="pt-3 border-t border-gray-100">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-1.5 text-left mb-2 group"
      >
        <svg
          className={`w-3.5 h-3.5 text-gray-400 shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide group-hover:text-gray-700 transition-colors">
          <Highlight text={title} filter={filterText} />
        </span>
        <span className="text-xs text-gray-300 font-normal normal-case tracking-normal">{count}</span>
      </button>
      {isOpen && (
        <div className="border border-gray-100 rounded-lg divide-y divide-gray-100">
          {children}
        </div>
      )}
    </div>
  )
}
