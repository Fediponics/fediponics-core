// Why timeline scan can't run for an instance (see timelineScanBlockers in server/timeline-scan/runnable.ts).
export type TimelineScanBlocker = 'off' | 'no_access' | 'plan' | 'no_account' | 'token_gone' | 'not_signed_in'
