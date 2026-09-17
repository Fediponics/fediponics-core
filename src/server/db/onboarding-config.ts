import { dbClient } from './client.js'
import { resolvePreferredOrLatestToken } from './tokens.js'
import type { Token } from './sessions.js'

export interface OnboardingConfig {
  enabled: boolean
  preferred_token_id: string | null
  // NULL = "never reconciled", treated as stale regardless of webhook
  // status, so a fresh instance backfills the queue on its first tick.
  last_reconciled_at: number | null
  // Set on a write-scope send failure; cleared on the next non-failing
  // attempt. NULL = no active warning.
  last_send_warning: string | null
  // Set when a tick is deferred/throttled on low API budget; kept
  // separate from last_send_warning so a budget blip can't clobber a
  // standing scope warning.
  last_budget_warning: string | null
  // Quiet-hours window (0..23) in quiet_hours_tz (NULL = UTC). Both NULL =
  // disabled. Wraps midnight when start > end.
  quiet_hours_start: number | null
  quiet_hours_end: number | null
  quiet_hours_tz: string | null
  // NULL = DEFAULT_MAX_POSTS_PER_HOUR; 0 = unlimited; positive = admin cap.
  max_posts_per_hour: number | null
}

// Every setter below needs a row to UPDATE, but callers never explicitly
// create one — the row is implicitly created on first touch of any field.
async function ensureOnboardingConfigRow(instanceId: string): Promise<void> {
  await dbClient.run('INSERT INTO onboarding_config (instance_id) VALUES (?) ON CONFLICT (instance_id) DO NOTHING', [instanceId])
}

// No row yet = feature never touched — defaults to off, no pinned token.
export async function getOnboardingConfig(instanceId: string): Promise<OnboardingConfig> {
  const row = await dbClient.get<{
    enabled: number; preferred_token_id: string | null; last_reconciled_at: number | null
    last_send_warning: string | null; last_budget_warning: string | null
    quiet_hours_start: number | null; quiet_hours_end: number | null; quiet_hours_tz: string | null
    max_posts_per_hour: number | null
  }>(
    `SELECT enabled, preferred_token_id, last_reconciled_at, last_send_warning, last_budget_warning,
            quiet_hours_start, quiet_hours_end, quiet_hours_tz, max_posts_per_hour
       FROM onboarding_config WHERE instance_id = ?`, [instanceId]
  )
  return {
    enabled: Boolean(row?.enabled),
    preferred_token_id: row?.preferred_token_id ?? null,
    last_reconciled_at: row?.last_reconciled_at ?? null,
    last_send_warning: row?.last_send_warning ?? null,
    last_budget_warning: row?.last_budget_warning ?? null,
    quiet_hours_start: row?.quiet_hours_start ?? null,
    quiet_hours_end: row?.quiet_hours_end ?? null,
    quiet_hours_tz: row?.quiet_hours_tz ?? null,
    max_posts_per_hour: row?.max_posts_per_hour ?? null,
  }
}

export async function setOnboardingEnabled(instanceId: string, enabled: boolean): Promise<void> {
  await ensureOnboardingConfigRow(instanceId)
  await dbClient.run('UPDATE onboarding_config SET enabled = ? WHERE instance_id = ?', [enabled ? 1 : 0, instanceId])
}

export async function setOnboardingPreferredToken(instanceId: string, tokenId: string | null): Promise<void> {
  await ensureOnboardingConfigRow(instanceId)
  await dbClient.run('UPDATE onboarding_config SET preferred_token_id = ? WHERE instance_id = ?', [tokenId, instanceId])
}

export async function setOnboardingLastReconciledAt(instanceId: string, at: number): Promise<void> {
  await ensureOnboardingConfigRow(instanceId)
  await dbClient.run('UPDATE onboarding_config SET last_reconciled_at = ? WHERE instance_id = ?', [at, instanceId])
}

export async function setOnboardingLastSendWarning(instanceId: string, warning: string | null): Promise<void> {
  await ensureOnboardingConfigRow(instanceId)
  await dbClient.run('UPDATE onboarding_config SET last_send_warning = ? WHERE instance_id = ?', [warning, instanceId])
}

export async function setOnboardingBudgetWarning(instanceId: string, warning: string | null): Promise<void> {
  await ensureOnboardingConfigRow(instanceId)
  await dbClient.run('UPDATE onboarding_config SET last_budget_warning = ? WHERE instance_id = ?', [warning, instanceId])
}

export async function setOnboardingSendControls(instanceId: string, controls: {
  quietHoursStart: number | null; quietHoursEnd: number | null
  quietHoursTz: string | null; maxPostsPerHour: number | null
}): Promise<void> {
  await ensureOnboardingConfigRow(instanceId)
  await dbClient.run(
    `UPDATE onboarding_config SET quiet_hours_start = ?, quiet_hours_end = ?, quiet_hours_tz = ?, max_posts_per_hour = ?
       WHERE instance_id = ?`,
    [controls.quietHoursStart, controls.quietHoursEnd, controls.quietHoursTz, controls.maxPostsPerHour, instanceId]
  )
}

// Resolves onboarding's effective token: pinned if it still exists, else
// the most recent. Reads the pin from onboarding_config, independent of
// the bot scanner's; the lookup/decrypt is shared via
// resolvePreferredOrLatestToken.
export async function getOnboardingToken(instanceId: string): Promise<Token | null> {
  const { preferred_token_id: preferredId } = await getOnboardingConfig(instanceId)
  return resolvePreferredOrLatestToken(instanceId, preferredId)
}
