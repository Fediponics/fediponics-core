import { getLatestScannerActionsByAccount, getLatestActionsByAccount, recordScannerAction } from './db/index.js'
import { getScannerScoringHook } from './scanner-hooks.js'
import { reversalActionToRecord, type Action } from './scanner-run-helpers.js'
import type { AdminAccount } from './scanner-types.js'

// True when the state the scanner applied is no longer on the account.
export function wasReversed(
  prevAction: Exclude<Action, 'none'>, account: Pick<AdminAccount, 'suspended' | 'disabled' | 'silenced'>,
): boolean {
  return (prevAction === 'suspended' && !account.suspended) ||
    (prevAction === 'frozen' && !account.disabled) ||
    (prevAction === 'silenced' && !account.silenced)
}

type AccountState = Pick<AdminAccount, 'suspended' | 'disabled' | 'silenced'>

// The scanner's action on each account whose current state (as Mastodon
// reports it) no longer shows that action. Judged from the state, not from
// what else was logged since. Shared with the moderation proxy.
export async function liftedScannerActions(
  instanceId: string, current: Map<string, AccountState>,
): Promise<Map<string, Exclude<Action, 'none'>>> {
  const lifted = new Map<string, Exclude<Action, 'none'>>()
  if (!current.size) return lifted
  const prevActions = await getLatestScannerActionsByAccount(instanceId, [...current.keys()])
  for (const [id, account] of current) {
    const prev = prevActions.get(id)
    if (prev != null && wasReversed(prev, account)) lifted.set(id, prev)
  }
  return lifted
}

// No longer suspended, silenced or frozen by anyone. Only then does what the
// scanner stored about the account go: one a moderator has since suspended
// by hand is still known bad, whichever action the scanner took.
export function isCleared(account: AccountState): boolean {
  return !account.suspended && !account.silenced && !account.disabled
}

// Records and retracts the accounts in `current` whose scanner action is gone.
async function retractReversed(instanceId: string, instanceUrl: string, current: Map<string, AdminAccount>): Promise<void> {
  const lifted = await liftedScannerActions(instanceId, current)
  if (!lifted.size) return
  const latest = await getLatestActionsByAccount(instanceId, [...lifted.keys()])
  for (const [id, prev] of lifted) {
    // As in runScan: a reversal row only where the scanner's action is still
    // the latest entry, so it isn't written twice.
    const reversalAction = reversalActionToRecord(prev, latest.get(id)?.action)
    if (!reversalAction) continue
    await recordScannerAction({
      instanceId, accountId: id, action: reversalAction,
      source: 'admin', username: current.get(id)!.username, score: null, notify: false,
    })
  }
  // Retracted whatever was logged in between: the account's state is what counts.
  const cleared = [...lifted.keys()].filter(id => isCleared(current.get(id)!))
  if (cleared.length) await getScannerScoringHook()?.recordReversed?.({ instanceId, instanceUrl, accountIds: cleared })
}

// The scan only notices an action reversed in Mastodon's own interface while
// the account is in its window. This covers the accounts it fetched but did
// not scan (too old, or suspended) that the scoring hook still holds
// something for. No request to Mastodon. Never throws.
export async function retractListedReversals(
  instanceId: string, instanceUrl: string, listed: AdminAccount[], scannedIds: Set<string>,
): Promise<void> {
  const hook = getScannerScoringHook()
  const unscanned = listed.filter((a) => !scannedIds.has(a.id))
  if (!hook?.heldAccountIds || !hook.recordReversed || !unscanned.length) return
  try {
    const held = new Set(await hook.heldAccountIds({ instanceId, instanceUrl, among: unscanned.map((a) => a.id) }))
    await retractReversed(instanceId, instanceUrl, new Map(unscanned.filter((a) => held.has(a.id)).map((a) => [a.id, a])))
  } catch (err) {
    console.error(`[scanner:${instanceId}] reversal check failed:`, err)
  }
}
