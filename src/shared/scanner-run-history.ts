import type { ScannerActionTrigger } from './scanner-action-types.js'

// In-memory only: lost on restart, never written to the database.
export const RECENT_RUNS_LIMIT = 20

export interface RecentScanRun {
  at: string
  // 'recent' = the scheduled/listing scan; 'handles' = named accounts (webhooks).
  kind: 'recent' | 'handles'
  trigger: ScannerActionTrigger | null
  ok: boolean
  checked: number
  actioned: number
  error: string | null
}
