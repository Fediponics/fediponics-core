// SaaS-only plan entitlements for the current instance (see
// src/saas/shared/entitlements.ts). Undefined on self-hosted, where
// everything is always allowed — treat a missing/undefined field as "on."
export interface ClientEntitlements {
  onboarding: boolean
  reports: boolean
  webhookScanning: boolean
  scanIntervalFloorMinutes: number
  customLists: boolean
  scannerStats: boolean
  notifications: boolean
  timelineScan: boolean
}

export interface AuthStatus {
  authenticated: boolean
  // This browser had a session that has since ended.
  signed_out?: boolean
  instance_url?: string
  username?: string
  scope?: string
  app_role?: 'owner' | 'admin' | 'user'
  instance_color?: string | null
  entitlements?: ClientEntitlements
  // SaaS-only: false when the instance's org has no active subscription.
  // Undefined on self-hosted — treat as active.
  subscription_active?: boolean
  // SaaS-only: unix seconds of the instance's first activation; null if not activated.
  instance_activated_at?: number | null
  // Switched on with an account it can run as now: the tab's green dot.
  timeline_scan_active?: boolean
  // Switched on (even if blocked), or with matches awaiting review: the tab's badge.
  timeline_scan_in_use?: boolean
}
