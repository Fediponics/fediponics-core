import db from './client.js'

export interface WelcomePost {
  id: number
  instance_id: number
  account_id: string
  account_username: string | null
  status_id: string | null
  posted_at: number | null
  replies_checked_at: number | null
  too_fast_reply: boolean
  too_fast_fav: boolean
  too_fast_boost: boolean
}

function rowToWelcomePost(row: Record<string, unknown>): WelcomePost {
  return {
    id: row.id as number,
    instance_id: row.instance_id as number,
    account_id: row.account_id as string,
    account_username: row.account_username as string | null,
    status_id: row.status_id as string | null,
    posted_at: row.posted_at as number | null,
    replies_checked_at: row.replies_checked_at as number | null,
    too_fast_reply: Boolean(row.too_fast_reply),
    too_fast_fav: Boolean(row.too_fast_fav),
    too_fast_boost: Boolean(row.too_fast_boost),
  }
}

// Atomically claim a slot for an account. Returns the row id if the INSERT
// succeeded (first caller wins), or null if a row already exists.
export function claimWelcomePost(instanceId: number, accountId: string, username: string | null): number | null {
  const result = db.prepare(
    'INSERT OR IGNORE INTO welcome_posts (instance_id, account_id, account_username) VALUES (?, ?, ?)'
  ).run(instanceId, accountId, username)
  return result.changes > 0 ? (result.lastInsertRowid as number) : null
}

export function setWelcomePostStatusId(id: number, statusId: string): void {
  db.prepare('UPDATE welcome_posts SET status_id = ?, posted_at = unixepoch() WHERE id = ?').run(statusId, id)
}

// Rows with a posted status that are still worth checking: posted recently
// enough that an interaction could plausibly be "too fast", and at least one
// flag is still unset. 24h covers the max 3600s threshold with headroom.
const ACTIVE_WELCOME_WHERE =
  'status_id IS NOT NULL AND posted_at > unixepoch() - 86400 ' +
  'AND (too_fast_reply = 0 OR too_fast_fav = 0 OR too_fast_boost = 0)'

export function getWelcomePostsToCheck(instanceId: number): WelcomePost[] {
  return (db.prepare(
    `SELECT * FROM welcome_posts WHERE instance_id = ? AND ${ACTIVE_WELCOME_WHERE}`
  ).all(instanceId) as Record<string, unknown>[]).map(rowToWelcomePost)
}

export function countActiveWelcomePosts(instanceId: number): number {
  const row = db.prepare(
    `SELECT COUNT(*) AS c FROM welcome_posts WHERE instance_id = ? AND ${ACTIVE_WELCOME_WHERE}`
  ).get(instanceId) as { c: number }
  return row.c
}

// Keyed by account_id for O(1) lookup during the scoring loop.
export function getWelcomePostsForAccounts(instanceId: number, accountIds: string[]): Map<string, WelcomePost> {
  if (accountIds.length === 0) return new Map()
  const placeholders = accountIds.map(() => '?').join(',')
  const rows = db.prepare(
    `SELECT * FROM welcome_posts WHERE instance_id = ? AND account_id IN (${placeholders})`
  ).all(instanceId, ...accountIds) as Record<string, unknown>[]
  return new Map(rows.map((r) => [r.account_id as string, rowToWelcomePost(r)]))
}

export function updateWelcomePostCheck(
  id: number,
  updates: {
    too_fast_reply?: boolean
    too_fast_fav?: boolean
    too_fast_boost?: boolean
  }
): void {
  const fields = ['replies_checked_at = unixepoch()']
  const values: unknown[] = []
  for (const col of ['too_fast_reply', 'too_fast_fav', 'too_fast_boost'] as const) {
    if (col in updates) { fields.push(`${col} = ?`); values.push(updates[col] ? 1 : 0) }
  }
  db.prepare(`UPDATE welcome_posts SET ${fields.join(', ')} WHERE id = ?`).run(...values, id)
}

export function deleteWelcomePostByAccount(instanceId: number, accountId: string): void {
  db.prepare('DELETE FROM welcome_posts WHERE instance_id = ? AND account_id = ?').run(instanceId, accountId)
}

export function deleteOldWelcomePosts(instanceId: number, cutoffUnixSeconds: number): void {
  db.prepare(
    'DELETE FROM welcome_posts WHERE instance_id = ? AND created_at < ?'
  ).run(instanceId, cutoffUnixSeconds)
}

// Sweeps rows that were claimed but never got a status_id — these are
// either crashes between claim and setWelcomePostStatusId, or ambiguous
// post failures (timeout / 5xx) where the POST may have actually landed.
// Deleting unblocks future greetings for that account; the tradeoff is a
// rare duplicate welcome if the POST really did succeed.
export function deleteStaleClaimedWelcomePosts(instanceId: number, cutoffUnixSeconds: number): void {
  db.prepare(
    'DELETE FROM welcome_posts WHERE instance_id = ? AND status_id IS NULL AND created_at < ?'
  ).run(instanceId, cutoffUnixSeconds)
}
