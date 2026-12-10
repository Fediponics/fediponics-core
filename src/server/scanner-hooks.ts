import type { AdminAccount } from './scanner-types.js'

// Generic extension seam for the scanner's per-account scoring. Some
// deployments (the SaaS build) want to layer on signals needing state
// core has no business knowing about, e.g. cross-tenant fingerprint
// lookups. Rather than baking that in, a deployment registers a hook at
// boot and the scan loop merges its contributions. Self-hosted/OSS
// registers nothing.

export interface AccountScoreContribution {
  score: number
  reasons: string[]
  // Structured form of `reasons`. Required so a hook can't silently
  // contribute score+reasons while vanishing from the signal stats.
  signals: import('../shared/scanner-action-types.js').ScoredSignal[]
}

export interface ScannerScoreBatchContext {
  // instanceId is the local DB id (per-instance hook config); instanceUrl
  // is the Mastodon base URL (attributing cross-instance state).
  instanceId: string
  instanceUrl: string
  // The accounts being scored in this run.
  accounts: AdminAccount[]
}

// `unscored`: accounts whose lookup failed or was skipped, so a missing
// contribution isn't read as "nothing known".
export type ScoreBatchResult = Map<string, AccountScoreContribution> & { unscored?: Set<string> }

// A lookup that errored: every account in the batch counts as unscored.
export function failedScoreBatch(
  accounts: { id: string }[], partial = new Map<string, AccountScoreContribution>(),
): ScoreBatchResult {
  return Object.assign(partial, { unscored: new Set(accounts.map((a) => a.id)) })
}

export interface ScannerActionedContext {
  instanceId: string
  instanceUrl: string
  // Accounts actioned this run whose own score crossed a threshold without
  // the hook's contribution, so a hook never confirms its own evidence.
  accounts: AdminAccount[]
}

export interface ScannerReversedContext {
  instanceId: string
  instanceUrl: string
  // Accounts whose action an admin reversed (unsuspended, unsilenced, unfrozen).
  accountIds: string[]
}

export interface ScannerScoringHook {
  // Called once per scan batch, before actions are decided. Read-only,
  // keyed by AdminAccount.id; absent accounts contribute nothing.
  // Implementations should swallow their own errors — a failing hook must
  // never break a scan — and return failedScoreBatch(ctx.accounts) so approvals hold off.
  scoreBatch(ctx: ScannerScoreBatchContext): Promise<ScoreBatchResult>

  // Called once after a non-dry scan has applied its actions, with the accounts
  // that were actioned. Lets a hook persist outcomes (e.g. add their fingerprints
  // to a cross-instance pool of known-bad accounts). Optional; must not throw.
  recordActioned?(ctx: ScannerActionedContext): Promise<void>

  // Called when an admin reverses an action, so a hook can retract what
  // recordActioned persisted for those accounts. Optional; must not throw.
  recordReversed?(ctx: ScannerReversedContext): Promise<void>

  // Which of `among` recordActioned still holds something for. Lets the scan
  // check accounts that have left its window for a reversal. Optional.
  heldAccountIds?(ctx: { instanceId: string; instanceUrl: string; among: string[] }): Promise<string[]>
}

let hook: ScannerScoringHook | null = null

export function setScannerScoringHook(h: ScannerScoringHook | null): void {
  hook = h
}

export function getScannerScoringHook(): ScannerScoringHook | null {
  return hook
}
