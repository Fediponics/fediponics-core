import { getTimelineScanConfig, hasTimelineScanAccess, timelineScanAccountStates, timelineScanTokenReadable, type TimelineScanConfig } from '../db/timeline-scan.js'
import { getScannerEntitlementsMany } from '../entitlements-hooks.js'
import type { TimelineScanBlocker } from '../../shared/timeline-scan-status.js'

export type { TimelineScanBlocker }

// Why timeline scan can't run now for each instance, first reason first; null
// when it can. Read-only, no token decryption, and a fixed number of queries
// however many instances, so polled views listing many can use it.
export function timelineScanBlockers(configs: Pick<TimelineScanConfig, 'instance_id' | 'enabled'>[]): Map<string, TimelineScanBlocker | null> {
  const result = new Map<string, TimelineScanBlocker | null>()
  const candidates = configs.filter((c) => {
    if (!c.enabled) result.set(c.instance_id, 'off')
    else if (!hasTimelineScanAccess(c.instance_id)) result.set(c.instance_id, 'no_access')
    else return true
    return false
  })
  const ids = candidates.map((c) => c.instance_id)
  const plans = getScannerEntitlementsMany(ids)
  const accounts = timelineScanAccountStates(ids.filter((id) => plans.get(id)?.timelineScanEnabled))
  for (const id of ids) {
    if (!plans.get(id)?.timelineScanEnabled) { result.set(id, 'plan'); continue }
    const account = accounts.get(id)!
    result.set(id, account === 'ok' ? null : account)
  }
  return result
}

export function timelineScanBlocker(instanceId: string, config: TimelineScanConfig = getTimelineScanConfig(instanceId)): TimelineScanBlocker | null {
  return timelineScanBlockers([config]).get(instanceId)!
}

// Switched on, with access, allowed by the plan, and with an account it can run
// as now, whose token decrypts. For one instance's own session, not polled lists.
export function timelineScanRunnable(instanceId: string): boolean {
  return timelineScanBlocker(instanceId) === null && timelineScanTokenReadable(instanceId)
}
