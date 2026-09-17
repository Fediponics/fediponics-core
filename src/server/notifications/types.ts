import type { AccountBeforeState, ActionThresholds, ScannerActionEntry, ScannerActionTrigger } from '../../shared/scanner-action-types.js'

export type ScannerActionEvent = {
  kind: 'scanner_action'
  instanceId: string
  instanceUrl: string
  action: ScannerActionEntry['action']
  source: 'scanner' | 'admin'
  trigger: ScannerActionTrigger | null
  accountId: string
  username: string | null
  score: number | null
  rawScore: number | null
  reasons: string[] | null
  beforeState: AccountBeforeState | null
  thresholds: ActionThresholds | null
  actorUsername: string | null
}

// Fired directly off the Mastodon account.created webhook, independent of
// whatever the scanner later decides — lets a channel subscribe to "every
// new signup" without also getting every scanner action.
export type AccountRegisteredEvent = {
  kind: 'account_registered'
  instanceId: string
  instanceUrl: string
  accountId: string
  username: string | null
}

// Fired when IFTAS sync can't reach this instance's Mastodon admin API
// (revoked token, instance down, DNS failure). Without this, a broken
// subscription is invisible to the admin, since the UI still shows
// "enabled" and the review queue just silently stops growing. Deduped via
// shouldNotifyIftasSyncError so a persistent outage sends one notification
// a day, not one per tick.
export type IftasSyncErrorEvent = {
  kind: 'iftas_sync_error'
  instanceId: string
  instanceUrl: string
  listId: string
  message: string
}

export type NotifyEvent = ScannerActionEvent | AccountRegisteredEvent | IftasSyncErrorEvent

// The set of event kinds a notification channel can be subscribed to.
export type NotifyEventKind = NotifyEvent['kind']
export const NOTIFY_EVENT_KINDS: NotifyEventKind[] = ['scanner_action', 'account_registered', 'iftas_sync_error']

// Common per-event rendering inputs shared across providers.
export interface RenderedMessage {
  title: string
  summary: string
  reasons: string[]
  scoreLine: string | null
  thresholdLine: string | null
  beforeStateLine: string | null
  sourceLine: string
  link: string | null
  color: 'red' | 'orange' | 'yellow' | 'blue' | 'gray'
}
