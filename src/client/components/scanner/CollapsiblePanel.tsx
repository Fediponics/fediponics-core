import { useState } from 'react'

// Shared collapsible-row chrome (chevron button + summary line + expandable
// body) used by the scan-result detail panels — DNS, IP reputation, email
// reputation — so their expand/collapse behavior and styling can't drift.
export function CollapsiblePanel({ title, summary, compact, defaultOpen = false, bodyClassName, onOpen, children }: {
  title: React.ReactNode
  summary: React.ReactNode
  compact?: boolean
  defaultOpen?: boolean
  bodyClassName?: string
  // Fired each time the panel transitions from collapsed to expanded. Lets callers
  // lazily load detail (e.g. an account's IP history) only once the user opens the panel.
  onOpen?: () => void
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  const wrapperClass = compact
    ? 'border border-gray-200 rounded-md bg-white'
    : 'border-t border-gray-100 bg-gray-50'

  return (
    <div className={wrapperClass}>
      <button
        type="button"
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); if (!open) onOpen?.(); setOpen((o) => !o) }}
        className={`w-full flex items-center gap-1.5 ${compact ? 'px-3 py-1.5' : 'px-4 py-2'} text-xs font-semibold text-gray-600 hover:bg-gray-50`}
      >
        <svg
          className={`w-3.5 h-3.5 text-gray-400 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
        <span className="text-left">
          {title}
          <span className="font-normal text-gray-400 ml-2">{summary}</span>
        </span>
      </button>
      {open && (
        <div className={`${compact ? 'px-3 pb-2' : 'px-4 pb-3'} text-xs text-gray-700 ${bodyClassName ?? ''}`}>
          {children}
        </div>
      )}
    </div>
  )
}
