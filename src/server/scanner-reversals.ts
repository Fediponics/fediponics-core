import { getLatestScannerActionsByAccount, getLatestActionsByAccount, getAccountsActionedAfter, recordScannerAction } from './db/index.js'
import { getScannerScoringHook } from './scanner-hooks.js'
import { reversalActionToRecord, type Action } from './scanner-run-helpers.js'
import type { AdminAccount } from './scanner-types.js'

type AccountState = Pick<AdminAccount, 'suspended' | 'disabled' | 'silenced'>

// True when the state the scanner applied is no longer on the account.
export function wasReversed(prevAction: Exclude<Action, 'none'>, account: AccountState): boolean {
  return (prevAction === 'suspended' && !account.suspended) ||
    (prevAction === 'frozen' && !account.disabled) ||
    (prevAction === 'silenced' && !account.silenced)
}

// No longer suspended, silenced or frozen by anyone. Only then does what the
// scanner stored about the account go: one a moderator has since suspended
// by hand is still known bad, whichever action the scanner took.
export function isCleared(account: AccountState): boolean {
  return !account.suspended && !account.silenced && !account.disabled
}

// For accounts the scoring hook holds: logs a reversal for each whose scanner
// action Mastodon no longer shows, and retracts those now clear. Retraction
// goes by the account's state, whatever a moderator logged in between.
async function retractReversed(instanceId: string, instanceUrl: string, held: AdminAccount[]): Promise<void> {
  const prevActions = await getLatestScannerActionsByAccount(instanceId, held.map((a) => a.id))
  const lifted = held.filter((a) => {
    const prev = prevActions.get(a.id)
    return prev != null && wasReversed(prev, a)
  })
  if (lifted.length) {
    const latest = await getLatestActionsByAccount(instanceId, lifted.map((a) => a.id))
    for (const account of lifted) {
      // As in runScan: a row only while the scanner's action is still the
      // latest entry, so a reversal the scan just logged isn't logged twice.
      const reversalAction = reversalActionToRecord(prevActions.get(account.id)!, latest.get(account.id)?.action)
      if (!reversalAction) continue
      await recordScannerAction({
        instanceId, accountId: account.id, action: reversalAction,
        source: 'admin', username: account.username, score: null, notify: false,
      })
    }
  }
  const cleared = held.filter(isCleared).map((a) => a.id)
  if (cleared.length) await getScannerScoringHook()?.recordReversed?.({ instanceId, instanceUrl, accountIds: cleared })
}

// After a scan: retracts what the scoring hook still holds for listed
// accounts that are clear again, whether or not the scan scored them.
// `listedAfterId` is the newest action id from before the listing was fetched:
// an account actioned since then shows its old state, so it waits a scan.
// No request to Mastodon. Never throws.
export async function retractReversals(instanceId: string, instanceUrl: string, listed: AdminAccount[], listedAfterId: number): Promise<void> {
  const hook = getScannerScoringHook()
  if (!hook?.heldAccountIds || !hook.recordReversed || !listed.length) return
  try {
    // Only the scanner's actions are contributed, so only those accounts can be held,
    // and only one whose action has lifted needs anything done.
    const prevActions = await getLatestScannerActionsByAccount(instanceId, listed.map((a) => a.id))
    const ids = listed.filter((a) => {
      const prev = prevActions.get(a.id)
      return prev != null && (wasReversed(prev, a) || isCleared(a))
    }).map((a) => a.id)
    if (!ids.length) return
    const [held, stale] = await Promise.all([
      hook.heldAccountIds({ instanceId, instanceUrl, among: ids }).then((h) => new Set(h)),
      getAccountsActionedAfter(instanceId, listedAfterId, ids),
    ])
    const current = listed.filter((a) => held.has(a.id) && !stale.has(a.id))
    if (current.length) await retractReversed(instanceId, instanceUrl, current)
  } catch (err) {
    console.error(`[scanner:${instanceId}] reversal check failed:`, err)
  }
}
