import {
  countPosts, getTimelineScanConfig, latestStreamHeartbeat, timelineScanAccountDetails, timelineScanTokenReadable,
  type AccountDetails, type TimelineScanConfig,
} from '../db/timeline-scan.js'
import { getScannerEntitlementsMany } from '../entitlements-hooks.js'
import { nowUnix } from '../db/time.js'
import { HEARTBEAT_STALE_SECONDS } from './supervisor.js'
import type { StreamHealth, TimelineScanBlocker } from '../../shared/timeline-scan-status.js'

export type { StreamHealth, TimelineScanBlocker }

export interface TimelineScanStatus {
  blocker: TimelineScanBlocker | null
  plan_allows: boolean
  account: AccountDetails
}

// Why timeline scan can't run now for each instance, first reason first (null
// when it can), with what that was judged from. Read-only, no token decryption,
// and a fixed number of queries however many instances, so polled views can use it.
export function timelineScanStatuses(configs: Pick<TimelineScanConfig, 'instance_id' | 'enabled'>[]): Map<string, TimelineScanStatus> {
  const ids = configs.map((c) => c.instance_id)
  const plans = getScannerEntitlementsMany(ids)
  const accounts = timelineScanAccountDetails(ids)
  return new Map(configs.map((c) => {
    const plan_allows = plans.get(c.instance_id)?.timelineScanEnabled === true
    const account = accounts.get(c.instance_id)!
    const blocker: TimelineScanBlocker | null = !c.enabled ? 'off'
      : !plan_allows ? 'plan'
      : account.state === 'ok' ? null : account.state
    return [c.instance_id, { blocker, plan_allows, account }]
  }))
}

// What the stream is doing, judged from the database alone: the worker may be another process.
// Runnable but with no supervisor check-in since it was switched on, signed in to or last
// checked in is stale (or no_stream, if the worker is checking in for others), whatever
// status the stream last wrote: a worker that stopped cleanly writes 'stopped'.
export function streamHealth(
  config: TimelineScanConfig, status: TimelineScanStatus, workerSeenAt: number | null, now = nowUnix(),
): StreamHealth {
  if (status.blocker) return 'not_running'
  // In ephemeral mode a sign-in is what lets it start, so an older status is a previous sign-in's.
  const startedAt = Math.max(config.enabled_at ?? 0, config.ephemeral_token_mode ? status.account.signed_in_since ?? 0 : 0)
  if (now - Math.max(config.stream_heartbeat_at ?? 0, startedAt) > HEARTBEAT_STALE_SECONDS) {
    return workerSeenAt !== null && now - workerSeenAt <= HEARTBEAT_STALE_SECONDS ? 'no_stream' : 'stale'
  }
  if (config.stream_heartbeat_at === null || config.stream_heartbeat_at < startedAt) return 'starting'
  if (config.stream_status === 'error') return 'error'
  if (config.stream_status === 'connecting' || config.stream_status === 'reconnecting') return 'reconnecting'
  return config.stream_status === 'connected' ? 'connected' : 'starting'
}

// Each instance's status and stream health, for views that show whether it's running.
export function timelineScanHealths(configs: TimelineScanConfig[], now = nowUnix()): Map<string, TimelineScanStatus & { health: StreamHealth }> {
  const statuses = timelineScanStatuses(configs)
  const workerSeenAt = latestStreamHeartbeat()
  return new Map(configs.map((c) => {
    const status = statuses.get(c.instance_id)!
    return [c.instance_id, { ...status, health: streamHealth(c, status, workerSeenAt, now) }]
  }))
}

export function timelineScanBlockers(configs: Pick<TimelineScanConfig, 'instance_id' | 'enabled'>[]): Map<string, TimelineScanBlocker | null> {
  return new Map([...timelineScanStatuses(configs)].map(([id, s]) => [id, s.blocker]))
}

export function timelineScanBlocker(instanceId: string, config: TimelineScanConfig = getTimelineScanConfig(instanceId)): TimelineScanBlocker | null {
  return timelineScanBlockers([config]).get(instanceId)!
}

// Switched on, allowed by the plan, and with an account it can run
// as now, whose token decrypts. For one instance's own session, not polled lists.
export function timelineScanRunnable(instanceId: string): boolean {
  return timelineScanBlocker(instanceId) === null && timelineScanTokenReadable(instanceId)
}

// Switched on (even if blocked), or with matches still awaiting review.
export function timelineScanInUse(instanceId: string): boolean {
  return getTimelineScanConfig(instanceId).enabled || countPosts(instanceId, 'review') > 0
}
