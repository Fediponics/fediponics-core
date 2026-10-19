// The oldest account a scan will look at, in days. The settings form offers
// 1 to 7; a stored value above this reads as this.
export const MAX_ACCOUNT_AGE_DAYS_LIMIT = 7

export const SCANNER_CONFIG_DEFAULTS = {
  enabled: false,
  interval_minutes: 5,
  interval_enabled: true,
  silence_threshold: 70,
  silence_enabled: true,
  freeze_threshold: 90,
  freeze_enabled: true,
  suspend_threshold: 95,
  suspend_enabled: false,
  max_account_age_days: 7,
  ephemeral_token_mode: false,
} as const

export type ScannerConfigDefaults = typeof SCANNER_CONFIG_DEFAULTS
export type ScannerConfigDefaultKey = keyof ScannerConfigDefaults
