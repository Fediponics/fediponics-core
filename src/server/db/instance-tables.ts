// Tables holding rows for one instance, keyed by `instance_id`. One list so
// "delete instance" and "export instance" can't drift apart.

// Deleted first, in this order: onboarding_post_sends references onboarding_posts.
export const INSTANCE_FEATURE_TABLES = [
  'onboarding_post_sends', 'onboarding_posts', 'onboarding_signup_queue', 'onboarding_config',
  'scanner_actions', 'scanner_action_monthly_totals', 'account_scan_results', 'scanner_run_stats', 'scanner_daily_stats',
  'notification_channels', 'account_warning_presets',
] as const

// Everything above, plus the tables instance deletion removes at its own
// point in the sequence.
export const INSTANCE_DATA_TABLES = [...INSTANCE_FEATURE_TABLES, 'bot_scanner_config', 'webhook_deliveries'] as const
