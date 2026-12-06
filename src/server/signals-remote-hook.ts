import type { AccountScoreContribution, ScannerScoringHook } from './scanner-hooks.js'
import { setScannerScoringHook, failedScoreBatch } from './scanner-hooks.js'
import { normalizeDomain } from './instance-lock.js'
import {
  SIGNALS_API_PATH, SIGNALS_INSTANCE_HEADER, SIGNALS_MAX_ACCOUNTS_PER_REQUEST, SIGNALS_MAX_IDS_PER_REQUEST,
  SIGNALS_MAX_REQUEST_BYTES, parseSignalsAccount,
  type RemoteSignalsCall, type RemoteSignalsState, type RemoteSignalsStatus, type SignalsAccount, type SignalsErrorCode,
} from '../shared/signals-api.js'

// Shared signals for a self-hosted install: scores sign-ups against the
// Fediponics pool through its API, with the key in FEDIPONICS_API_KEY.
// Optional, like any scoring hook: without a key, or when the API is down
// or refuses, scans run as before without the cross-instance points.

const DEFAULT_API_URL = 'https://fediponics.com'
const TIMEOUT_MS = 10_000

// Refusals that will fail every call the same way until someone acts, so a
// batch stops at the first one.
const STOP_CODES: SignalsErrorCode[] = [
  'invalid_key', 'domain_mismatch', 'ip_not_allowed', 'no_subscription', 'lookup_revoked', 'sharing_off', 'not_approved', 'daily_limit',
]
// Refusals meaning this instance gets no shared signals at all, rather than
// a lookup that went missing.
const NO_SIGNALS_CODES: SignalsErrorCode[] = STOP_CODES.filter((c) => c !== 'daily_limit')

export interface RemoteSignalsOptions {
  baseUrl: string
  apiKey: string
  instanceDomain: string
  fetchImpl?: typeof fetch
}

// `unreachable`: no answer at all (network error or timeout).
type CallResult = { ok: true; body: unknown } | { ok: false; code: SignalsErrorCode | null; unreachable?: boolean }

// Splits items into requests under both the count and the byte limit. An item
// too big to send at all is dropped.
export function chunkForRequest<T>(items: T[], maxItems: number, envelope: (items: T[]) => unknown): T[][] {
  const chunks: T[][] = []
  const overhead = Buffer.byteLength(JSON.stringify(envelope([])))
  let current: T[] = []
  let bytes = overhead
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify(item))
    if (overhead + size > SIGNALS_MAX_REQUEST_BYTES) continue
    // +1 for the comma between array items.
    const added = current.length ? size + 1 : size
    if (current.length < maxItems && bytes + added <= SIGNALS_MAX_REQUEST_BYTES) {
      current.push(item)
      bytes += added
      continue
    }
    chunks.push(current)
    current = [item]
    bytes = overhead + size
  }
  if (current.length) chunks.push(current)
  return chunks
}

function parseContribution(v: unknown): AccountScoreContribution | null {
  const c = v as Partial<AccountScoreContribution> | null
  if (!c || typeof c.score !== 'number' || !Number.isFinite(c.score) || c.score <= 0) return null
  if (!Array.isArray(c.reasons) || !c.reasons.every((r) => typeof r === 'string')) return null
  if (!Array.isArray(c.signals) || !c.signals.every((s) => s && typeof s.key === 'string' && typeof s.score === 'number')) return null
  return { score: c.score, reasons: c.reasons, signals: c.signals.map((s) => ({ key: s.key, score: s.score })) }
}

export function createRemoteSignalsHook(opts: RemoteSignalsOptions): ScannerScoringHook & {
  status(): Partial<Record<RemoteSignalsCall, RemoteSignalsStatus>>
} {
  const fetchImpl = opts.fetchImpl ?? fetch
  const base = opts.baseUrl.replace(/\/+$/, '') + SIGNALS_API_PATH
  const statuses: Partial<Record<RemoteSignalsCall, RemoteSignalsStatus>> = {}

  const note = (call: RemoteSignalsCall, status: Omit<RemoteSignalsStatus, 'at'>) => {
    const before = statuses[call]
    // Log a change, not every refused batch.
    if (!status.ok && (before?.ok !== false || before.code !== status.code)) {
      console.warn(`[shared-signals] ${call} refused: ${status.error ?? 'no response'}`)
    }
    statuses[call] = { ...status, at: Date.now() }
  }

  async function call(path: RemoteSignalsCall, payload: unknown): Promise<CallResult> {
    try {
      const res = await fetchImpl(`${base}/${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          [SIGNALS_INSTANCE_HEADER]: opts.instanceDomain,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (res.ok) {
        const body = res.status === 204 ? null : await res.json()
        note(path, { ok: true, code: null, error: null })
        return { ok: true, body }
      }
      const err = await res.json().catch(() => null) as { error?: unknown; code?: unknown } | null
      const code = typeof err?.code === 'string' ? err.code as SignalsErrorCode : null
      note(path, { ok: false, code, error: typeof err?.error === 'string' ? err.error : `HTTP ${res.status}` })
      return { ok: false, code }
    } catch (err) {
      note(path, { ok: false, code: null, error: err instanceof Error ? err.message : String(err) })
      return { ok: false, code: null, unreachable: true }
    }
  }

  // Sends each chunk in turn, stopping at a refusal that would repeat, a
  // rate limit, or an API that didn't answer, so an outage can't stall a scan.
  // Returns false when a chunk went unanswered or was refused; only a
  // NO_SIGNALS_CODES refusal counts as answered (no signals at all, not missing ones).
  async function eachChunk<T>(
    path: RemoteSignalsCall, chunks: T[][], envelope: (items: T[]) => unknown, onBody?: (body: unknown) => void,
  ): Promise<boolean> {
    let answered = true
    for (const chunk of chunks) {
      const result = await call(path, envelope(chunk))
      if (result.ok) { onBody?.(result.body); continue }
      if (!result.code || !NO_SIGNALS_CODES.includes(result.code)) answered = false
      if (result.unreachable || result.code === 'rate_limited' || (result.code && STOP_CODES.includes(result.code))) return answered
    }
    return answered
  }

  const accountsEnvelope = (accounts: SignalsAccount[]) => ({ accounts })
  const idsEnvelope = (account_ids: string[]) => ({ account_ids })
  // An account over the server's limits would only be skipped there, so it isn't sent.
  const accountChunks = (accounts: SignalsAccount[]) => chunkForRequest(
    accounts.map(parseSignalsAccount).filter((a): a is SignalsAccount => a !== null),
    SIGNALS_MAX_ACCOUNTS_PER_REQUEST, accountsEnvelope,
  )
  const idChunks = (ids: string[]) => chunkForRequest(ids, SIGNALS_MAX_IDS_PER_REQUEST, idsEnvelope)

  return {
    async scoreBatch(ctx) {
      const out = new Map<string, AccountScoreContribution>()
      try {
        const wanted = new Set(ctx.accounts.map((a) => a.id))
        const chunks = accountChunks(ctx.accounts)
        // An account not sent (over the server's limits) may be missing signals.
        const sent = new Set(chunks.flat().map((a) => a.id))
        const unscored = new Set(ctx.accounts.map((a) => a.id).filter((id) => !sent.has(id)))
        const answered = await eachChunk('score', chunks, accountsEnvelope, (body) => {
          const parsed = body as { contributions?: Record<string, unknown>; skipped?: unknown } | null
          for (const [id, raw] of Object.entries(parsed?.contributions ?? {})) {
            const contribution = wanted.has(id) ? parseContribution(raw) : null
            if (contribution) out.set(id, contribution)
          }
          // Accounts the server didn't score may be missing signals too.
          if (Array.isArray(parsed?.skipped)) {
            for (const id of parsed.skipped) if (typeof id === 'string' && wanted.has(id)) unscored.add(id)
          }
        })
        if (!answered) return failedScoreBatch(ctx.accounts, out)
        return unscored.size ? Object.assign(out, { unscored }) : out
      } catch (err) {
        console.error('[shared-signals] scoreBatch failed:', err)
        return failedScoreBatch(ctx.accounts, out)
      }
    },

    async recordActioned(ctx) {
      try {
        await eachChunk('actioned', accountChunks(ctx.accounts), accountsEnvelope)
      } catch (err) {
        console.error('[shared-signals] recordActioned failed:', err)
      }
    },

    async recordReversed(ctx) {
      try {
        await eachChunk('reversed', idChunks(ctx.accountIds), idsEnvelope)
      } catch (err) {
        console.error('[shared-signals] recordReversed failed:', err)
      }
    },

    async heldAccountIds(ctx) {
      const held: string[] = []
      try {
        await eachChunk('held', idChunks(ctx.among), idsEnvelope, (body) => {
          const ids = (body as { account_ids?: unknown } | null)?.account_ids
          if (Array.isArray(ids)) held.push(...ids.filter((id): id is string => typeof id === 'string'))
        })
      } catch (err) {
        console.error('[shared-signals] heldAccountIds failed:', err)
      }
      return held
    },

    status: () => ({ ...statuses }),
  }
}

let registered: ReturnType<typeof createRemoteSignalsHook> | null = null

// What the settings page shows: whether a key is set, and how the API last answered.
export function getRemoteSignalsStatus(): RemoteSignalsState {
  return { configured: registered != null, calls: registered?.status() ?? {} }
}

// Registers the hook when FEDIPONICS_API_KEY is set. Self-hosted only:
// the key is locked to INSTANCE_DOMAIN, so without it nothing is registered.
export function registerRemoteSignalsHook(env: NodeJS.ProcessEnv = process.env): boolean {
  const apiKey = env.FEDIPONICS_API_KEY?.trim()
  if (!apiKey) return false
  const instanceDomain = normalizeDomain(env.INSTANCE_DOMAIN)
  if (!instanceDomain) {
    console.warn('[shared-signals] FEDIPONICS_API_KEY is set but INSTANCE_DOMAIN is not: shared signals stay off')
    return false
  }
  registered = createRemoteSignalsHook({
    baseUrl: env.FEDIPONICS_API_URL?.trim() || DEFAULT_API_URL,
    apiKey,
    instanceDomain,
  })
  setScannerScoringHook(registered)
  return true
}
