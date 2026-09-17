import db from './client.js'
import { safeJsonParse, isStringArray } from './json-helpers.js'
import { isValidOnboardingCondition, type ConditionMatch, type OnboardingCondition } from '../../shared/onboarding-conditions.js'
import { nowUnix } from './time.js'
import { escapeLikePattern } from './like-utils.js'

export type PostVisibility = 'public' | 'unlisted' | 'private' | 'direct'
// A 'quote' post is a normal status that also embeds a reference to an
// existing status via Mastodon's native quote feature — NOT a boost/reblog.
export type PostType = 'status' | 'quote'

export interface OnboardingPost {
  id: number
  instance_id: string
  enabled: boolean
  is_draft: boolean
  post_type: PostType
  template: string
  visibility: PostVisibility
  delay_minutes: number
  quote_status_url: string | null
  has_media: boolean
  media_mime: string | null
  media_alt_text: string | null
  condition_match: ConditionMatch
  conditions: OnboardingCondition[]
  // A hard scope, not an AND/OR-able condition: null sends to any
  // language, else a lowercased locale code the account must exactly match.
  target_locale: string | null
  // Locale codes this post should NOT send to — lets a fallback post
  // (target_locale: null) skip languages with their own dedicated post.
  excluded_locales: string[]
  created_at: number
  updated_at: number
}

// Metadata columns only — media_data (BLOB) is excluded so listing/editing
// posts never pulls image bytes into memory. Use getOnboardingPostMedia()
// when the actual bytes are needed.
const POST_COLUMNS = `
  id, instance_id, enabled, is_draft, post_type, template, visibility, delay_minutes,
  quote_status_url, (media_data IS NOT NULL) AS has_media, media_mime, media_alt_text,
  condition_match, conditions, target_locale, excluded_locales, created_at, updated_at
`

const isOnboardingConditionArray = (v: unknown): v is OnboardingCondition[] =>
  Array.isArray(v) && v.every(isValidOnboardingCondition)

function rowToOnboardingPost(row: Record<string, unknown>): OnboardingPost {
  return {
    id: row.id as number,
    instance_id: row.instance_id as string,
    enabled: Boolean(row.enabled),
    is_draft: Boolean(row.is_draft),
    post_type: row.post_type as PostType,
    template: row.template as string,
    visibility: row.visibility as PostVisibility,
    delay_minutes: row.delay_minutes as number,
    quote_status_url: row.quote_status_url as string | null,
    has_media: Boolean(row.has_media),
    media_mime: row.media_mime as string | null,
    media_alt_text: row.media_alt_text as string | null,
    condition_match: (row.condition_match as ConditionMatch | null) ?? 'all',
    conditions: safeJsonParse(row.conditions, isOnboardingConditionArray, 'conditions') ?? [],
    target_locale: row.target_locale as string | null,
    excluded_locales: safeJsonParse(row.excluded_locales, isStringArray, 'excluded_locales') ?? [],
    created_at: row.created_at as number,
    updated_at: row.updated_at as number,
  }
}

// Display order for the settings UI: delay is the sequence, so there's no
// separate manual ordering — soonest-firing post first.
export function getOnboardingPosts(instanceId: string): OnboardingPost[] {
  return (db.prepare(
    `SELECT ${POST_COLUMNS} FROM onboarding_posts WHERE instance_id = ? ORDER BY delay_minutes, id`
  ).all(instanceId) as Record<string, unknown>[]).map(rowToOnboardingPost)
}

export function getOnboardingPost(id: number, instanceId: string): OnboardingPost | null {
  const row = db.prepare(
    `SELECT ${POST_COLUMNS} FROM onboarding_posts WHERE id = ? AND instance_id = ?`
  ).get(id, instanceId) as Record<string, unknown> | undefined
  return row ? rowToOnboardingPost(row) : null
}

// Drafts are excluded here regardless of `enabled` — a draft is never a
// candidate to send, even if its enabled flag happens to be true.
export function getEnabledOnboardingPosts(instanceId: string): OnboardingPost[] {
  return (db.prepare(
    `SELECT ${POST_COLUMNS} FROM onboarding_posts WHERE instance_id = ? AND enabled = 1 AND is_draft = 0 ORDER BY delay_minutes, id`
  ).all(instanceId) as Record<string, unknown>[]).map(rowToOnboardingPost)
}

export function createOnboardingPost(instanceId: string, fields: {
  template: string; visibility: PostVisibility; delayMinutes: number; enabled: boolean
  postType?: PostType; quoteStatusUrl?: string | null; isDraft?: boolean
  conditionMatch?: ConditionMatch; conditions?: OnboardingCondition[]
  targetLocale?: string | null; excludedLocales?: string[]
}): OnboardingPost {
  const result = db.prepare(
    `INSERT INTO onboarding_posts
      (instance_id, enabled, is_draft, post_type, template, visibility, delay_minutes, quote_status_url, condition_match, conditions, target_locale, excluded_locales)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    instanceId, fields.enabled ? 1 : 0, fields.isDraft ? 1 : 0, fields.postType ?? 'status',
    fields.template, fields.visibility, fields.delayMinutes, fields.quoteStatusUrl ?? null,
    fields.conditionMatch ?? 'all', JSON.stringify(fields.conditions ?? []), fields.targetLocale ?? null,
    JSON.stringify(fields.excludedLocales ?? []),
  )
  return getOnboardingPost(result.lastInsertRowid as number, instanceId)!
}

// Column name + bind-value serialization live together per field, so
// adding a new patchable field only means one new entry here — not two
// separately maintained lookups that can drift out of sync (e.g. a new
// JSON-array field added to the column-name map but not the serialize
// step, which would pass a raw object to better-sqlite3's bind and throw
// at runtime).
const PATCH_FIELD_DESCRIPTORS = {
  template: { column: 'template', serialize: (v: unknown) => v },
  visibility: { column: 'visibility', serialize: (v: unknown) => v },
  delayMinutes: { column: 'delay_minutes', serialize: (v: unknown) => v },
  enabled: { column: 'enabled', serialize: (v: unknown) => (v ? 1 : 0) },
  postType: { column: 'post_type', serialize: (v: unknown) => v },
  quoteStatusUrl: { column: 'quote_status_url', serialize: (v: unknown) => v },
  isDraft: { column: 'is_draft', serialize: (v: unknown) => (v ? 1 : 0) },
  conditionMatch: { column: 'condition_match', serialize: (v: unknown) => v },
  conditions: { column: 'conditions', serialize: (v: unknown) => JSON.stringify(v) },
  targetLocale: { column: 'target_locale', serialize: (v: unknown) => v },
  excludedLocales: { column: 'excluded_locales', serialize: (v: unknown) => JSON.stringify(v) },
} satisfies Record<string, { column: string; serialize: (v: unknown) => unknown }>

export function updateOnboardingPost(id: number, instanceId: string, patch: Partial<{
  template: string; visibility: PostVisibility; delayMinutes: number; enabled: boolean
  postType: PostType; quoteStatusUrl: string | null; isDraft: boolean
  conditionMatch: ConditionMatch; conditions: OnboardingCondition[]
  targetLocale: string | null; excludedLocales: string[]
}>): OnboardingPost | null {
  const entries = (Object.entries(patch) as [keyof typeof PATCH_FIELD_DESCRIPTORS, unknown][])
    .filter(([, v]) => v !== undefined)
  if (entries.length === 0) return getOnboardingPost(id, instanceId)
  const fields = entries.map(([k]) => `${PATCH_FIELD_DESCRIPTORS[k].column} = ?`).join(', ')
  const values = entries.map(([k, v]) => PATCH_FIELD_DESCRIPTORS[k].serialize(v))
  const result = db.prepare(
    `UPDATE onboarding_posts SET ${fields}, updated_at = ? WHERE id = ? AND instance_id = ?`
  ).run(...values, nowUnix(), id, instanceId)
  if (result.changes === 0) return null
  return getOnboardingPost(id, instanceId)
}

export function deleteOnboardingPost(id: number, instanceId: string): boolean {
  const result = db.prepare('DELETE FROM onboarding_posts WHERE id = ? AND instance_id = ?').run(id, instanceId)
  return result.changes > 0
}

// Sets (or replaces) the image attached to a status-type post. altText may be
// null/empty — Mastodon accepts a media attachment with no description, but
// the client nudges admins to fill it in for accessibility.
export function setOnboardingPostMedia(id: number, instanceId: string, media: {
  data: Buffer; mime: string; altText: string | null
}): boolean {
  const result = db.prepare(
    'UPDATE onboarding_posts SET media_data = ?, media_mime = ?, media_alt_text = ?, updated_at = ? WHERE id = ? AND instance_id = ?'
  ).run(media.data, media.mime, media.altText, nowUnix(), id, instanceId)
  return result.changes > 0
}

// Updates only the alt text of an already-attached image (no re-upload).
// Returns false if the post has no image to describe.
export function updateOnboardingPostMediaAltText(id: number, instanceId: string, altText: string | null): boolean {
  const result = db.prepare(
    'UPDATE onboarding_posts SET media_alt_text = ?, updated_at = ? WHERE id = ? AND instance_id = ? AND media_data IS NOT NULL'
  ).run(altText, nowUnix(), id, instanceId)
  return result.changes > 0
}

export function clearOnboardingPostMedia(id: number, instanceId: string): boolean {
  const result = db.prepare(
    'UPDATE onboarding_posts SET media_data = NULL, media_mime = NULL, media_alt_text = NULL, updated_at = ? WHERE id = ? AND instance_id = ?'
  ).run(nowUnix(), id, instanceId)
  return result.changes > 0
}

// The only place media_data (the BLOB) is read — used by the /media serving
// route and by the onboarding tick right before uploading to Mastodon.
export function getOnboardingPostMedia(id: number, instanceId: string): { data: Buffer; mime: string } | null {
  const row = db.prepare(
    'SELECT media_data, media_mime FROM onboarding_posts WHERE id = ? AND instance_id = ? AND media_data IS NOT NULL'
  ).get(id, instanceId) as { media_data: Buffer; media_mime: string } | undefined
  return row ? { data: row.media_data, mime: row.media_mime } : null
}

// Instances with the master onboarding toggle on AND at least one enabled
// post, plus the longest delay among them — the onboarding tick uses
// maxDelayMinutes to size how far back it needs to look when fetching that
// instance's recent admin accounts.
export function getInstancesWithEnabledOnboardingPosts(): Array<{ instanceId: string; maxDelayMinutes: number }> {
  const rows = db.prepare(`
    SELECT op.instance_id AS instanceId, MAX(op.delay_minutes) AS maxDelayMinutes
    FROM onboarding_posts op
    WHERE op.enabled = 1 AND op.is_draft = 0
      AND EXISTS (SELECT 1 FROM onboarding_config oc WHERE oc.instance_id = op.instance_id AND oc.enabled = 1)
    GROUP BY op.instance_id
  `).all() as Array<{ instanceId: string; maxDelayMinutes: number }>
  return rows
}

// Atomically claim a (post, account) send slot: row id if the INSERT
// succeeded (first caller wins), null if it already exists, so concurrent
// ticks can't double-send. snapshot captures the post's config as it was
// at send time so history stays accurate if the post is later edited.
export function claimOnboardingSend(
  postId: number, instanceId: string, accountId: string, username: string | null,
  snapshot: {
    delayMinutes: number; conditionMatch: ConditionMatch; conditions: OnboardingCondition[]
    targetLocale: string | null; excludedLocales: string[]
  }
): number | null {
  const result = db.prepare(
    `INSERT INTO onboarding_post_sends
      (onboarding_post_id, instance_id, account_id, account_username, delay_minutes, condition_match, conditions, target_locale, excluded_locales)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (onboarding_post_id, account_id) DO NOTHING`
  ).run(
    postId, instanceId, accountId, username,
    snapshot.delayMinutes, snapshot.conditionMatch, JSON.stringify(snapshot.conditions),
    snapshot.targetLocale, JSON.stringify(snapshot.excludedLocales),
  )
  return result.changes > 0 ? (result.lastInsertRowid as number) : null
}

// postedAt is the status's real created_at — an Idempotency-Key dedupe
// hit returns the original status, so "now" would misrepresent when it
// landed. statusUrl is stored as-is rather than reconstructed later,
// since the sending account or instance URL could change.
export function setOnboardingSendStatusId(id: number, statusId: string, postedAt: number, statusUrl: string | null): void {
  db.prepare('UPDATE onboarding_post_sends SET status_id = ?, posted_at = ?, status_url = ? WHERE id = ?').run(statusId, postedAt, statusUrl, id)
}

export function deleteOnboardingSend(id: number): void {
  db.prepare('DELETE FROM onboarding_post_sends WHERE id = ?').run(id)
}

// Stale-claim sweep: rows with no status_id after the timeout window are
// orphaned (crash or ambiguous failure) — delete so retry isn't blocked.
export function deleteStaleClaimedOnboardingSends(cutoffUnixSeconds: number): void {
  db.prepare('DELETE FROM onboarding_post_sends WHERE status_id IS NULL AND created_at < ?').run(cutoffUnixSeconds)
}

export function deleteOldOnboardingSends(cutoffUnixSeconds: number): void {
  db.prepare('DELETE FROM onboarding_post_sends WHERE created_at < ?').run(cutoffUnixSeconds)
}

// Clears an account's send records for manual "re-send" (force). Without
// this, UNIQUE(post, account) would skip anything already sent.
export function deleteOnboardingSendsForAccount(instanceId: string, accountId: string): number {
  const result = db.prepare(
    'DELETE FROM onboarding_post_sends WHERE instance_id = ? AND account_id = ?'
  ).run(instanceId, accountId)
  return result.changes
}

// Counts posts that went out since a cutoff, for the rolling-hour pacing
// cap. Uses created_at, not posted_at, so a row awaiting confirmation
// isn't miscounted.
export function countOnboardingSendsSince(instanceId: string, sinceUnixSeconds: number): number {
  const { count } = db.prepare(
    'SELECT COUNT(*) as count FROM onboarding_post_sends WHERE instance_id = ? AND status_id IS NOT NULL AND created_at >= ?'
  ).get(instanceId, sinceUnixSeconds) as { count: number }
  return count
}

export interface OnboardingSendHistoryEntry {
  id: number
  onboarding_post_id: number
  account_id: string
  account_username: string | null
  status_id: string
  posted_at: number
  created_at: number
  // The actual Mastodon permalink, letting the admin open exactly what
  // was posted rather than the post's current (possibly edited) template.
  status_url: string | null
  // A snapshot of the post's config as it was at send time (see
  // claimOnboardingSend) — what actually governed this send, not today's config.
  delay_minutes: number | null
  condition_match: ConditionMatch | null
  conditions: OnboardingCondition[]
  target_locale: string | null
  excluded_locales: string[]
}

function rowToSendHistoryEntry(row: Record<string, unknown>): OnboardingSendHistoryEntry {
  return {
    id: row.id as number,
    onboarding_post_id: row.onboarding_post_id as number,
    account_id: row.account_id as string,
    account_username: row.account_username as string | null,
    status_id: row.status_id as string,
    posted_at: row.posted_at as number,
    created_at: row.created_at as number,
    status_url: row.status_url as string | null,
    delay_minutes: row.delay_minutes as number | null,
    condition_match: row.condition_match as ConditionMatch | null,
    conditions: safeJsonParse(row.conditions, isOnboardingConditionArray, 'conditions') ?? [],
    target_locale: row.target_locale as string | null,
    excluded_locales: safeJsonParse(row.excluded_locales, isStringArray, 'excluded_locales') ?? [],
  }
}

// Only rows that actually went out (status_id set) — a claimed-but-unsent
// row is either about to succeed or will be swept as orphaned, not
// meaningful history yet.
//
// usernameFilter is a case-insensitive substring match against
// account_username, falling back to account_id, mirroring the client's
// own display fallback.
export function getOnboardingSendHistory(
  instanceId: string,
  limit: number,
  offset: number,
  usernameFilter?: string
): { entries: OnboardingSendHistoryEntry[]; total: number } {
  const filter = usernameFilter?.trim()
  // account_id only comes into play when there's no username to search
  // against at all — a row *with* a username must match on that alone, or
  // "71" would also match e.g. account_id "4711" regardless of username.
  //
  // LOWER() on both sides rather than relying on SQLite's default
  // case-insensitive LIKE — that default doesn't hold on Postgres, whose
  // LIKE is case-sensitive (see DATABASE_PORTABILITY_PLAN.md). LOWER(?)
  // rather than pre-lowering in JS: SQLite's LOWER() is ASCII-only while
  // JS's toLowerCase() is Unicode-aware, so applying the same LOWER() to
  // both sides keeps them consistent (see like-utils.ts).
  const filterClause = filter
    ? "AND ((account_username IS NOT NULL AND LOWER(account_username) LIKE LOWER(?) ESCAPE '\\') OR (account_username IS NULL AND LOWER(account_id) LIKE LOWER(?) ESCAPE '\\'))"
    : ''
  const likePattern = filter ? `%${escapeLikePattern(filter)}%` : ''
  const filterParams = filter ? [likePattern, likePattern] : []

  const { count } = db.prepare(
    `SELECT COUNT(*) as count FROM onboarding_post_sends WHERE instance_id = ? AND status_id IS NOT NULL ${filterClause}`
  ).get(instanceId, ...filterParams) as { count: number }

  const rows = db.prepare(`
    SELECT id, onboarding_post_id, account_id, account_username, status_id, posted_at, created_at,
           status_url, delay_minutes, condition_match, conditions, target_locale, excluded_locales
    FROM onboarding_post_sends
    WHERE instance_id = ? AND status_id IS NOT NULL ${filterClause}
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(instanceId, ...filterParams, limit, offset) as Record<string, unknown>[]

  return { entries: rows.map(rowToSendHistoryEntry), total: count }
}
