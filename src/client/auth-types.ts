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
}

export interface AuthStatus {
  authenticated: boolean
  instance_url?: string
  username?: string
  scope?: string
  app_role?: 'owner' | 'admin' | 'user'
  instance_color?: string | null
  entitlements?: ClientEntitlements
}
