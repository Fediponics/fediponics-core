import { useState } from 'react'
import { elevationUrl } from '../../lib/api.ts'
import { switchWarning } from '../TokenPinSection.tsx'

export interface AccountOption {
  id: string
  username: string | null
  display_name: string | null
  created_at: number
  can_report: boolean
  is_you: boolean
}

export interface Account {
  token_id: string | null
  username: string | null
  // signed_out resumes at their next sign-in; unusable needs choosing again.
  chosen_state: 'none' | 'ok' | 'signed_out' | 'unusable'
  can_report: boolean
  signed_in: boolean
  is_you: boolean
  // Bot scanner's Ephemeral setting, which deletes every token at sign-out.
  all_tokens_ephemeral: boolean
  also_kept_by: string[]
  available: AccountOption[]
}

const handle = (username: string | null) => `@${username ?? 'the account'}`
const SIGNED_OUT = 'signed-out'

function listOf(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

// What sign-out does to the token, and why. The page's answer to "is a token stored, and what for?"
export function signOutFate(account: Account, ephemeral: boolean): string {
  const who = handle(account.username)
  if (!account.token_id) {
    if (account.chosen_state === 'unusable') return `${who}'s stored token can't be used, so timeline scan can't run until they sign in to Fediponics again.`
    if (account.chosen_state === 'signed_out') return `${who} is signed out, so no token is stored. Timeline scan resumes when they sign in to Fediponics again.`
    return 'No token is stored for timeline scan. Choose an account to start.'
  }
  const others = account.also_kept_by
  if (account.all_tokens_ephemeral) {
    return `Deleted when ${who} signs out: the bot scanner's token storage is Ephemeral, which deletes every token at sign-out. `
      + `Timeline scan then pauses until ${who} signs in again.`
  }
  if (ephemeral) {
    return others.length > 0
      ? `Kept when ${who} signs out, because ${listOf(others)} also ${others.length > 1 ? 'use' : 'uses'} it. Timeline scan's Ephemeral setting can't delete it while that's so.`
      : `Deleted when ${who} signs out. Timeline scan pauses until ${who} signs in again, then uses the new sign-in.`
  }
  return `Kept when ${who} signs out, so timeline scan keeps running. It's deleted when timeline scan stops using it, `
    + `if ${who} isn't signed in and nothing else uses it then.${others.length > 0 ? ` ${listOf(others)} also ${others.length > 1 ? 'use' : 'uses'} it.` : ''}`
}

// The short form of signOutFate, for the collapsed panel.
function fateSummary(account: Account, ephemeral: boolean): string {
  const deleted = account.all_tokens_ephemeral || (ephemeral && account.also_kept_by.length === 0)
  return deleted ? 'token deleted at sign-out' : 'token kept at sign-out'
}

function optionLabel(o: AccountOption): string {
  return `@${o.username ?? 'unknown'}${o.display_name ? ` (${o.display_name})` : ''}${o.is_you ? ' · you' : ''}${o.can_report ? '' : ' · can\'t report'}`
}

export default function AccountPanel({ account, ephemeral, busy, onChoose, onSetEphemeral }: {
  // username is the chosen person's, even while they're signed out.
  account: Account
  ephemeral: boolean
  busy: boolean
  onChoose: (tokenId: string | null) => void
  onSetEphemeral: (on: boolean) => void
}) {
  const who = handle(account.username)
  // Chosen, but with no usable token: signed out (resumes at their next sign-in) or unusable.
  const signedOut = !account.token_id && (account.chosen_state === 'signed_out' || account.chosen_state === 'unusable')
  const [open, setOpen] = useState(false)
  // Anything that stops or limits timeline scan keeps the panel open.
  const needsAttention = !account.token_id || !account.can_report
    || (ephemeral && !account.signed_in && !account.all_tokens_ephemeral)

  if (!open && !needsAttention) {
    return (
      <div className="border-t border-gray-100 pt-3 flex items-center gap-1.5 flex-wrap text-xs text-gray-500">
        <span>Runs as <span className="font-mono font-medium text-gray-800">{who}</span></span>
        <span aria-hidden="true">·</span>
        <span title={signOutFate(account, ephemeral)}>{fateSummary(account, ephemeral)}</span>
        <button type="button" onClick={() => setOpen(true)} className="ml-1 text-indigo-600 hover:underline">Change…</button>
      </div>
    )
  }

  return (
    <div className="border-t border-gray-100 pt-3 space-y-2.5 text-xs">
      <div className="flex items-center gap-2 flex-wrap">
        <label htmlFor="timeline-scan-account" className="font-medium text-gray-600 w-20 shrink-0">Runs as</label>
        <select id="timeline-scan-account" value={account.token_id ?? (signedOut ? SIGNED_OUT : '')} disabled={busy}
          onChange={(e) => onChoose(e.target.value === '' ? null : e.target.value)}
          className="px-2 py-1 border border-gray-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400 disabled:opacity-50">
          <option value="">{account.token_id ? 'No account (stop using this token)' : signedOut ? `No account (forget ${who})` : 'Choose an account…'}</option>
          {signedOut && <option value={SIGNED_OUT} disabled>{who} ({account.chosen_state === 'unusable' ? "token can't be used" : 'signed out'})</option>}
          {account.available.map((o) => <option key={o.id} value={o.id}>{optionLabel(o)}</option>)}
        </select>
        {open && !needsAttention && (
          <button type="button" onClick={() => setOpen(false)} className="ml-auto text-gray-500 hover:text-gray-800">Hide</button>
        )}
      </div>
      {account.token_id && !account.signed_in && account.also_kept_by.length === 0 && (
        <p className="text-amber-700 sm:pl-[5.5rem]" data-testid="releases-on-switch">{switchWarning(who)}</p>
      )}
      <p className="text-gray-500 sm:pl-[5.5rem]">
        Timeline scan uses one sign-in token, the one chosen here, never another automatically. The list shows everyone signed in to
        Fediponics for this instance. To use a dedicated account, sign in as it once and choose it here. Its blocks, mutes and language
        settings hide posts from the stream, and reports are filed in its name.
      </p>

      {account.token_id && (
        <div className="flex gap-2 sm:pl-[5.5rem]">
          {account.can_report ? (
            <p className="text-gray-600">Files reports as <span className="font-mono">{who}</span>.</p>
          ) : (
            <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-amber-800 space-y-1">
              <p>{who}'s token has no permission to file reports, so report rules and Report… fail. Review-only rules and dry runs still work.</p>
              {account.is_you
                ? <a href={elevationUrl()} className="inline-block font-medium text-amber-900 underline">Grant report permission</a>
                : <p>{who} can grant it by signing in to Fediponics and opening this page.</p>}
            </div>
          )}
        </div>
      )}

      <div className="flex items-start gap-2 flex-wrap">
        <span className="font-medium text-gray-600 w-20 shrink-0">On sign-out</span>
        <p className="text-gray-600 flex-1 min-w-[12rem]" data-testid="sign-out-fate">{signOutFate(account, ephemeral)}</p>
      </div>
      {account.token_id && ephemeral && !account.signed_in && !account.all_tokens_ephemeral && (
        <p className="sm:pl-[5.5rem] text-amber-700">{who} isn't signed in now, so timeline scan is paused.</p>
      )}
      <label className="flex items-start gap-2 sm:pl-[5.5rem] text-gray-600 cursor-pointer">
        <input type="checkbox" checked={ephemeral} disabled={busy} onChange={(e) => onSetEphemeral(e.target.checked)} className="mt-0.5" />
        <span>
          Ephemeral: delete timeline scan's token when that account signs out. Timeline scan then runs only while someone is signed in
          as it. Turning this on deletes the token now if nobody is.
        </span>
      </label>
    </div>
  )
}
