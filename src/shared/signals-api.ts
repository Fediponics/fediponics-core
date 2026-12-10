import type { ScoredSignal } from './scanner-action-types.js'

// The shared signals API a self-hosted install calls with a Fediponics key
// (FEDIPONICS_API_KEY, see server/signals-remote-hook.ts). Request and
// response shapes live here so core's client and the hosted server can't drift.

export const SIGNALS_API_PATH = '/signals/v1'

// Header carrying the install's INSTANCE_DOMAIN; the server refuses a
// domain the key isn't locked to.
export const SIGNALS_INSTANCE_HEADER = 'X-Instance-Domain'

// The only account fields sent: what fingerprints are made from. Email, IPs
// and everything else the scanner reads stay on the install.
export interface SignalsAccount {
  id: string
  username: string
  invite_request: string | null
  account: {
    display_name: string
    note: string
    fields: { name: string; value: string }[]
  }
}

export function toSignalsAccount(a: SignalsAccount): SignalsAccount {
  return {
    id: a.id,
    username: a.username,
    invite_request: a.invite_request ?? null,
    account: {
      display_name: a.account.display_name,
      note: a.account.note,
      fields: (a.account.fields ?? []).map((f) => ({ name: f.name, value: f.value })),
    },
  }
}

// Per-account limits. Mastodon's own are lower; these only stop oversized
// junk. The server skips an account over them, and the client doesn't send one.
export const SIGNALS_ACCOUNT_LIMITS = {
  id: 64,
  username: 64,
  displayName: 200,
  note: 10_000,
  inviteRequest: 5_000,
  fields: 16,
  fieldPart: 2_000,
}

const SIGNALS_ID_RE = /^[A-Za-z0-9_-]+$/

export function isSignalsAccountId(v: unknown): v is string {
  return typeof v === 'string' && v.length <= SIGNALS_ACCOUNT_LIMITS.id && SIGNALS_ID_RE.test(v)
}

// The account in the wire shape, or null when it is malformed or over a limit.
export function parseSignalsAccount(v: unknown): SignalsAccount | null {
  if (!v || typeof v !== 'object') return null
  const a = v as Record<string, unknown>
  const profile = a.account as Record<string, unknown> | null | undefined
  const L = SIGNALS_ACCOUNT_LIMITS
  const isString = (s: unknown, max: number): s is string => typeof s === 'string' && s.length <= max
  if (!isSignalsAccountId(a.id) || !isString(a.username, L.username)) return null
  if (a.invite_request != null && !isString(a.invite_request, L.inviteRequest)) return null
  if (!profile || typeof profile !== 'object') return null
  if (!isString(profile.display_name, L.displayName) || !isString(profile.note, L.note)) return null
  const fields = profile.fields ?? []
  if (!Array.isArray(fields) || fields.length > L.fields) return null
  if (!fields.every((f) => f && isString(f.name, L.fieldPart) && isString(f.value, L.fieldPart))) return null
  return toSignalsAccount(a as unknown as SignalsAccount)
}

// Per-request limits, checked by the server and respected by the client.
export const SIGNALS_MAX_ACCOUNTS_PER_REQUEST = 50
export const SIGNALS_MAX_IDS_PER_REQUEST = 200
// Below the app's 50kb JSON body limit, leaving room for the envelope.
export const SIGNALS_MAX_REQUEST_BYTES = 40_000

export interface SignalsAccountsRequest { accounts: SignalsAccount[] }
export interface SignalsAccountIdsRequest { account_ids: string[] }

export interface SignalsContribution {
  score: number
  reasons: string[]
  signals: ScoredSignal[]
}

// Accounts absent from `contributions` matched nothing; `skipped` were
// malformed or over a limit, and weren't scored.
export interface SignalsScoreResponse { contributions: Record<string, SignalsContribution>; skipped: string[] }
export interface SignalsHeldResponse { account_ids: string[] }

// Machine-readable refusals, so core can say why signals aren't working.
export type SignalsErrorCode =
  | 'invalid_key'
  | 'domain_mismatch'
  | 'ip_not_allowed'
  | 'no_subscription'
  | 'lookup_revoked'
  | 'sharing_off'
  | 'not_approved'
  | 'daily_limit'
  | 'rate_limited'
  | 'invalid_request'

export interface SignalsErrorResponse { error: string; code: SignalsErrorCode }

// What a self-hosted install's settings page shows (GET /api/scanner/shared-signals).
export type RemoteSignalsCall = 'score' | 'actioned' | 'reversed' | 'held'

export interface RemoteSignalsStatus {
  at: number
  ok: boolean
  // The API's reason for refusing, when it gave one.
  code: SignalsErrorCode | null
  error: string | null
}

export interface RemoteSignalsState {
  // Whether FEDIPONICS_API_KEY is set; false in the hosted build.
  configured: boolean
  // How the API last answered each call, since the server started.
  calls: Partial<Record<RemoteSignalsCall, RemoteSignalsStatus>>
}
