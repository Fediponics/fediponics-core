import type { RuleStats, ScanScope, TimelineScanRule } from '../../../shared/timeline-scan-rules.ts'

export interface Config {
  enabled: boolean
  ephemeral_token_mode: boolean
  // Its own Ephemeral toggle was on when it was replaced by the instance setting.
  storage_notice: boolean
  stream_status: string | null
  stream_error: string | null
  stream_updated_at: number | null
  posts_seen: number
  posts_seen_since: number | null
  scope: ScanScope
  report_limit: number
  report_limit_until: number | null
  report_limit_by: string | null
}

export type Rule = TimelineScanRule & RuleStats & { updated_at: number }
export type View = 'review' | 'setup'
export type Filter = 'review' | 'reported' | 'dismissed' | 'all'
export type TestMode = 'timeline' | 'search'

export interface TestResult { mode: TestMode; checked: number; matched: number; note: string | null }

export const SECONDARY_BUTTON = 'px-3 py-1.5 text-sm border border-gray-200 rounded hover:bg-gray-50 disabled:opacity-50'
