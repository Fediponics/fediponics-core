import db from './client.js'
import { encrypt, decrypt } from '../encryption.js'

export const SENSITIVE_INSTANCE_KEYS = new Set(['ipqs_api_key'])

export interface Instance {
  id: number
  instance_url: string
  client_id: string | null
  client_secret: string | null
  oauth_state: string | null
  registered_scope: string | null
}

export interface InstanceListItem {
  instance_id: number
  instance_url: string
  created_at: number
  user_count: number
  scanner_enabled: boolean
  active_users: number | null
}

export interface InstanceDetail {
  instance_id: number
  instance_url: string
  created_at: number
  notes: string | null
  active_users: number | null
  active_users_updated_at: number | null
  has_credentials: boolean
  users: {
    token_id: number
    username: string | null
    display_name: string | null
    mastodon_role: string | null
    app_user_id: number | null
    app_role: string | null
    created_at: number | null
  }[]
}

export interface InstanceStats {
  total_instances: number
  scanner_instances: number
  total_active_users: number
  scanner_active_users: number
}

export function getInstanceStats(): InstanceStats {
  return db.prepare(`
    SELECT
      COUNT(DISTINCT i.id) AS total_instances,
      COUNT(DISTINCT CASE WHEN s.enabled = 1 THEN i.id END) AS scanner_instances,
      COALESCE(SUM(i.active_users), 0) AS total_active_users,
      COALESCE(SUM(CASE WHEN s.enabled = 1 THEN i.active_users END), 0) AS scanner_active_users
    FROM instances i
    LEFT JOIN bot_scanner_config s ON s.instance_id = i.id
  `).get() as InstanceStats
}

export function listInstances(opts: { search?: string; limit?: number; offset?: number; sort?: 'active_users' | 'scanner' } = {}): { instances: InstanceListItem[]; total: number } {
  const { search, limit = 50, offset = 0, sort } = opts
  const where = search ? 'WHERE i.instance_url LIKE ?' : ''
  const searchParam = search ? [`%${search}%`] : []
  const orderBy = sort === 'active_users'
    ? 'ORDER BY (i.active_users IS NULL), i.active_users DESC, i.created_at DESC'
    : sort === 'scanner'
    ? 'ORDER BY COALESCE(s.enabled, 0) DESC, i.created_at DESC'
    : 'ORDER BY i.created_at DESC'
  const { c: total } = db.prepare(`SELECT COUNT(*) as c FROM instances i ${where}`).get(...searchParam) as { c: number }
  const rows = db.prepare(`
    SELECT i.id AS instance_id, i.instance_url, i.created_at,
           COUNT(t.id) AS user_count,
           COALESCE(s.enabled, 0) AS scanner_enabled,
           i.active_users
    FROM instances i
    LEFT JOIN tokens t ON t.instance_id = i.id
    LEFT JOIN bot_scanner_config s ON s.instance_id = i.id
    ${where}
    GROUP BY i.id
    ${orderBy}
    LIMIT ? OFFSET ?
  `).all(...searchParam, limit, offset) as (Omit<InstanceListItem, 'scanner_enabled'> & { scanner_enabled: number })[]
  const instances: InstanceListItem[] = rows.map(r => ({ ...r, scanner_enabled: r.scanner_enabled === 1 }))
  return { instances, total }
}

export function getInstanceDetail(instanceId: number): InstanceDetail | null {
  const inst = db.prepare('SELECT id, instance_url, created_at, notes, active_users, active_users_updated_at, client_id FROM instances WHERE id = ?')
    .get(instanceId) as {
      id: number; instance_url: string; created_at: number; notes: string | null
      active_users: number | null; active_users_updated_at: number | null; client_id: string | null
    } | undefined
  if (!inst) return null
  const users = db.prepare(`
    SELECT t.id AS token_id, t.username, t.display_name, t.role AS mastodon_role,
           t.app_user_id, t.created_at, aur.role AS app_role
    FROM tokens t
    LEFT JOIN app_user_roles aur ON aur.app_user_id = t.app_user_id
    WHERE t.instance_id = ?
    ORDER BY t.username
  `).all(instanceId) as InstanceDetail['users']
  return {
    instance_id: inst.id, instance_url: inst.instance_url, created_at: inst.created_at,
    notes: inst.notes, active_users: inst.active_users, active_users_updated_at: inst.active_users_updated_at,
    has_credentials: !!inst.client_id, users,
  }
}

export function getInstanceById(instanceId: number): Instance | null {
  const row = db
    .prepare('SELECT * FROM instances WHERE id = ?')
    .get(instanceId) as Record<string, unknown> | undefined
  if (!row) return null
  return {
    id: row.id as number,
    instance_url: row.instance_url as string,
    client_id: row.client_id as string,
    client_secret: decrypt(row.client_secret as string),
    oauth_state: row.oauth_state as string | null,
    registered_scope: row.registered_scope as string | null,
  }
}

export function getInstanceByUrl(instanceUrl: string): Instance | null {
  const row = db
    .prepare('SELECT * FROM instances WHERE instance_url = ?')
    .get(instanceUrl) as Record<string, unknown> | undefined
  if (!row) return null
  const rawSecret = row.client_secret as string | null
  return {
    id: row.id as number,
    instance_url: row.instance_url as string,
    client_id: row.client_id as string | null,
    client_secret: rawSecret != null ? decrypt(rawSecret) : null,
    oauth_state: row.oauth_state as string | null,
    registered_scope: row.registered_scope as string | null,
  }
}

export function getInstanceIdByHostname(hostname: string): { id: number; instance_url: string } | null {
  return db
    .prepare('SELECT id, instance_url FROM instances WHERE instance_url = ?')
    .get(`https://${hostname.toLowerCase()}`) as { id: number; instance_url: string } | undefined ?? null
}

export function insertInstance(instanceUrl: string, clientId: string, clientSecret: string, scope: string): Instance {
  db.prepare('INSERT INTO instances (instance_url, client_id, client_secret, registered_scope) VALUES (?, ?, ?, ?)')
    .run(instanceUrl, clientId, encrypt(clientSecret), scope)
  return getInstanceByUrl(instanceUrl)!
}

export function updateInstanceCredentials(instanceId: number, clientId: string, clientSecret: string, scope: string): void {
  db.prepare('UPDATE instances SET client_id = ?, client_secret = ?, registered_scope = ? WHERE id = ?')
    .run(clientId, encrypt(clientSecret), scope, instanceId)
}

export function clearInstanceCredentials(instanceId: number): boolean {
  const result = db.prepare("UPDATE instances SET client_id = '', client_secret = '' WHERE id = ?").run(instanceId)
  return result.changes > 0
}

export function setInstanceNotes(instanceId: number, notes: string): boolean {
  const result = db.prepare('UPDATE instances SET notes = ? WHERE id = ?').run(notes, instanceId)
  return result.changes > 0
}

export function setInstanceActiveUsers(instanceId: number, count: number): boolean {
  const result = db.prepare('UPDATE instances SET active_users = ?, active_users_updated_at = unixepoch() WHERE id = ?').run(count, instanceId)
  return result.changes > 0
}

export function getInstanceSetting(instanceUrl: string, key: string): string | null {
  const row = db
    .prepare('SELECT value FROM instance_settings WHERE instance_url = ? AND key = ?')
    .get(instanceUrl, key) as { value: string } | undefined
  if (!row) return null
  return SENSITIVE_INSTANCE_KEYS.has(key) ? decrypt(row.value) : row.value
}

export function setInstanceSetting(instanceUrl: string, key: string, value: string | null): void {
  if (value === null) {
    db.prepare('DELETE FROM instance_settings WHERE instance_url = ? AND key = ?').run(instanceUrl, key)
  } else {
    const stored = SENSITIVE_INSTANCE_KEYS.has(key) ? encrypt(value) : value
    db.prepare('INSERT OR REPLACE INTO instance_settings (instance_url, key, value) VALUES (?, ?, ?)')
      .run(instanceUrl, key, stored)
  }
}
