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

// Records and retracts the accounts in `current` whose scanner action is gone.
async function retractReversed(instanceId: string, instanceUrl: string, current: Map<string, AdminAccount>): Promise<void> {
  if (!current.size) return
  const prevActions = await getLatestScannerActionsByAccount(instanceId, [...current.keys()])
  const reversed = [...current].filter(([id, account]) => {
    const prev = prevActions.get(id)
    return prev != null && wasReversed(prev, account)
  })
  if (!reversed.length) return
  const latest = await getLatestActionsByAccount(instanceId, reversed.map(([id]) => id))
  // As in runScan: only where the scanner's action is still the latest entry.
  const recorded: string[] = []
  for (const [id, account] of reversed) {
    const reversalAction = reversalActionToRecord(prevActions.get(id)!, latest.get(id)?.action)
    if (!reversalAction) continue
    await recordScannerAction({
      instanceId, accountId: id, action: reversalAction,
      source: 'admin', username: account.username, score: null, notify: false,
    })
    recorded.push(id)
  }
  if (recorded.length) await getScannerScoringHook()?.recordReversed?.({ instanceId, instanceUrl, accountIds: recorded })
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
