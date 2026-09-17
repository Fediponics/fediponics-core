import type { ReactNode } from 'react'
import { tokenHasAnyWriteScope } from '../../shared/scope.ts'

// Shared by ScannerKeySection.tsx and OnboardingKeySection.tsx: both let
// an admin pin a specific account rather than "whichever token is
// latest," with the same toggle/picker UI; only labels/help copy differ.
export type TokenPinInfo = {
  current_token_id: string | null
  preferred_token_id: string | null
  username: string | null
  available: { id: string; username: string | null; display_name: string | null; created_at: number; scope: string }[]
}

function GearIcon() {
  return (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  )
}

export function TokenPinSection({
  label, tokenInfo, tokenSaving, onSetPreferred, open, onOpenChange, readOnlyNote, helpContent,
}: {
  // e.g. "Api key" (scanner) or "Sends as" (onboarding).
  label: string
  tokenInfo: TokenPinInfo
  tokenSaving: boolean
  onSetPreferred: (id: string | null) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  readOnlyNote: string
  helpContent: ReactNode
}) {
  const setOpen = onOpenChange
  if (open) {
    return (
      <div className="w-full border border-gray-200 rounded-lg px-3 py-2.5 space-y-2">
        <div className="flex items-center gap-2">
          {tokenInfo.available.length === 0 ? (
            <span className="text-xs text-amber-600">No tokens available.</span>
          ) : (
            <>
              <span className="text-xs text-gray-500 font-medium">{label}:</span>
              <select
                value={tokenInfo.preferred_token_id ?? ''}
                onChange={(e) => { onSetPreferred(e.target.value === '' ? null : e.target.value); setOpen(false) }}
                disabled={tokenSaving}
                autoFocus
                className="px-2 py-1 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
              >
                <option value="">Latest (auto)</option>
                {tokenInfo.available.map((t) => {
                  const hasWrite = tokenHasAnyWriteScope(t.scope)
                  return (
                    <option key={t.id} value={t.id} disabled={!hasWrite}>
                      @{t.username ?? `token #${t.id}`}{t.display_name ? ` (${t.display_name})` : ''}{!hasWrite ? ' (read-only)' : ''}
                    </option>
                  )
                })}
              </select>
            </>
          )}
          <button
            onClick={() => setOpen(false)}
            title="Close"
            className="ml-auto text-gray-400 hover:text-gray-600 transition-colors shrink-0"
          >
            <GearIcon />
          </button>
        </div>
        <div className="text-xs text-gray-600 space-y-1">
          {helpContent}
          <p className="text-amber-700">{readOnlyNote}</p>
        </div>
      </div>
    )
  }
  return (
    <button
      onClick={() => setOpen(true)}
      className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-gray-600 transition-colors"
    >
      <span>{label}: <span className="font-medium text-gray-600">@{tokenInfo.username ?? '—'}</span></span>
      {tokenInfo.preferred_token_id !== null && <span className="text-indigo-400">(pinned)</span>}
      <GearIcon />
    </button>
  )
}
