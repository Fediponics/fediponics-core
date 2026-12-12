import type { ReactNode } from 'react'
import { tokenHasAnyWriteScope } from '../../shared/scope.ts'

// Shared by ScannerKeySection.tsx and OnboardingKeySection.tsx: both choose
// the account the feature runs as, with the same toggle/picker UI; only
// labels/help copy differ.
export type TokenPinInfo = {
  current_token_id: string | null
  preferred_token_id: string | null
  // The chosen person's, even while they're signed out.
  chosen_username: string | null
  // signed_out resumes at their next sign-in; unusable needs choosing again.
  chosen_state: 'none' | 'ok' | 'signed_out' | 'unusable'
  username: string | null
  available: { id: string; username: string | null; display_name: string | null; created_at: number; scope: string }[]
  // Choosing another account (or none) would sign the current one out.
  releases_on_switch: boolean
}

function GearIcon() {
  return (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  )
}

const SIGNED_OUT = 'signed-out'

// Chosen, but with no usable token: the tool is paused until that person
// signs in again (signed_out), or until another account is chosen.
const isSignedOut = (tokenInfo: TokenPinInfo) => tokenInfo.chosen_state === 'signed_out' || tokenInfo.chosen_state === 'unusable'
const chosenHandle = (tokenInfo: TokenPinInfo) => `@${tokenInfo.chosen_username ?? 'the chosen account'}`
const problemLabel = (tokenInfo: TokenPinInfo) => tokenInfo.chosen_state === 'unusable' ? "token can't be used" : 'signed out'

function accountLabel(tokenInfo: TokenPinInfo): string {
  if (tokenInfo.current_token_id !== null) return `@${tokenInfo.username ?? `token #${tokenInfo.current_token_id}`}`
  return isSignedOut(tokenInfo) ? `${chosenHandle(tokenInfo)} · ${problemLabel(tokenInfo)}` : 'none chosen'
}

// Shared with the timeline scanner's AccountPanel.
export function switchWarning(who: string): string {
  return `Switching away signs ${who} out: nobody is signed in with it and nothing else uses it, so its token is deleted. `
    + `To choose it again, sign in to Fediponics as ${who}.`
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
                value={tokenInfo.current_token_id ?? (isSignedOut(tokenInfo) ? SIGNED_OUT : '')}
                onChange={(e) => { onSetPreferred(e.target.value === '' ? null : e.target.value); setOpen(false) }}
                disabled={tokenSaving}
                autoFocus
                className="px-2 py-1 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
              >
                <option value="">None (switches it off)</option>
                {isSignedOut(tokenInfo) && <option value={SIGNED_OUT} disabled>{chosenHandle(tokenInfo)} ({problemLabel(tokenInfo)})</option>}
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
          {isSignedOut(tokenInfo) && (
            <p className="text-amber-700" data-testid="paused-signed-out">
              {tokenInfo.chosen_state === 'unusable'
                ? `${chosenHandle(tokenInfo)}'s stored token can't be used, so this can't run until they sign in to Fediponics again, or you choose another account.`
                : `${chosenHandle(tokenInfo)} is signed out, so this can't run until they sign in to Fediponics again, or you choose another account.`}
            </p>
          )}
          {tokenInfo.releases_on_switch && tokenInfo.current_token_id !== null && (
            <p className="text-amber-700" data-testid="releases-on-switch">{switchWarning(accountLabel(tokenInfo))}</p>
          )}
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
      <span>{label}: <span className="font-medium text-gray-600">{accountLabel(tokenInfo)}</span></span>
      <GearIcon />
    </button>
  )
}
