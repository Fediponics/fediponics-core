export interface AccountBeforeState {
  suspended: boolean
  silenced: boolean
  disabled: boolean
  approved: boolean
  confirmed: boolean
}

export interface ActionThresholds {
  silence: number
  freeze: number
  suspend: number
  // Present on scanner rejects / approves only.
  reject?: number
  approve?: number
}

// A single scoring signal that fired, machine-readable. `key` is the
// stable config id from scanner-signal-configs, persisted alongside
// scan_reasons so stats can group without parsing free text. `score` and
// `detail` aren't read by any consumer yet — scaffolding for planned
// drill-downs; drop them if those don't land.
export interface ScoredSignal {
  key: string
  score: number
  detail?: string
}

export type ScannerAction =
  | 'silenced'
  | 'frozen'
  | 'suspended'
  | 'sensitized'
  | 'unsilenced'
  | 'unsuspended'
  | 'unfrozen'
  | 'approved'
  | 'rejected'

// What kicked off the scan run that produced a source:'scanner' action:
// null for source:'admin' entries and for pre-existing rows recorded before
// this field was tracked.
export type ScannerActionTrigger = 'interval' | 'webhook' | 'manual' | 'api'

// Shared between the action log UI badges and the notification-message
// renderer so the two surfaces describe the same trigger the same way.
export const SCANNER_ACTION_TRIGGER_LABEL: Record<ScannerActionTrigger, string> = {
  interval: 'interval',
  webhook: 'webhook',
  manual: 'manual run',
  api: 'API',
}

import type { DomainDnsResult } from './scanner-dns-types.js'
import type { IpReputationResult, EmailReputationResult } from './scanner-reputation-types.js'

export interface ScannerActionEntry {
  id: number
  instance_id: string
  instance_url: string
  account_id: string
  action: ScannerAction
  source: 'scanner' | 'admin'
  trigger: ScannerActionTrigger | null
  username: string | null
  score: number | null
  raw_score: number | null
  scan_ip_country: string | null
  scan_reasons: string[] | null
  scan_signals: ScoredSignal[] | null
  before_state: AccountBeforeState | null
  action_thresholds: ActionThresholds | null
  actor_username: string | null
  actioned_at: number
  dns_data: DomainDnsResult | null
  ip_reputation_data: IpReputationResult | null
  email_reputation_data: EmailReputationResult | null
}
