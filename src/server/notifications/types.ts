import type { AccountBeforeState, ActionThresholds, ScannerActionEntry } from '../../shared/scanner-action-types.js'

export type ScannerActionEvent = {
  kind: 'scanner_action'
  instanceId: number
  instanceUrl: string
  action: ScannerActionEntry['action']
  source: 'scanner' | 'admin'
  accountId: string
  username: string | null
  score: number | null
  rawScore: number | null
  reasons: string[] | null
  beforeState: AccountBeforeState | null
  thresholds: ActionThresholds | null
  actorUsername: string | null
}

export type NotifyEvent = ScannerActionEvent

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
