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
}

export type ScannerAction =
  | 'silenced'
  | 'frozen'
  | 'suspended'
  | 'sensitized'
  | 'unsilenced'
  | 'unsuspended'
  | 'approved'
  | 'rejected'

import type { DomainDnsResult } from './scanner-dns-types.js'

export interface ScannerActionEntry {
  id: number
  instance_id: number
  instance_url: string
  account_id: string
  action: ScannerAction
  source: 'scanner' | 'admin'
  username: string | null
  score: number | null
  raw_score: number | null
  scan_ip_country: string | null
  scan_reasons: string[] | null
  before_state: AccountBeforeState | null
  action_thresholds: ActionThresholds | null
  actor_username: string | null
  actioned_at: number
  dns_data: DomainDnsResult | null
}
