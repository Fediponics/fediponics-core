import db from './client.js'
import { encrypt, decrypt } from '../encryption.js'

export type NotificationChannelKind = 'slack' | 'discord' | 'zulip'

export interface NotificationChannel {
  id: number
  instance_id: number
  kind: NotificationChannelKind
  label: string
  enabled: boolean
  created_at: number
  last_sent_at: number | null
  last_error: string | null
  webhook_url_preview: string
}

export interface NotificationChannelWithSecret extends NotificationChannel {
  webhook_url: string
}

interface RawRow {
  id: number
  instance_id: number
  kind: string
  label: string
  webhook_url: string
  enabled: number
  created_at: number
  last_sent_at: number | null
  last_error: string | null
}

function preview(url: string): string {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}/…`
  } catch {
    return '…'
  }
}

// Safe for listing: returns a placeholder on decryption failure rather than
// crashing the entire row map.
function toSafe(row: RawRow): NotificationChannel {
  let urlPreview = '(decryption error)'
  try { urlPreview = preview(decrypt(row.webhook_url)) } catch { /* corrupt ciphertext */ }
  return {
    id: row.id,
    instance_id: row.instance_id,
    kind: row.kind as NotificationChannelKind,
    label: row.label,
    enabled: row.enabled === 1,
    created_at: row.created_at,
    last_sent_at: row.last_sent_at,
    last_error: row.last_error,
    webhook_url_preview: urlPreview,
  }
}

// Full decrypt — intentionally throws on failure so callers (dispatch, test,
// per-channel GET) surface the error rather than silently using a bad URL.
function toFull(row: RawRow): NotificationChannelWithSecret {
  const url = decrypt(row.webhook_url)
  return {
    id: row.id,
    instance_id: row.instance_id,
    kind: row.kind as NotificationChannelKind,
    label: row.label,
    enabled: row.enabled === 1,
    created_at: row.created_at,
    last_sent_at: row.last_sent_at,
    last_error: row.last_error,
    webhook_url_preview: preview(url),
    webhook_url: url,
  }
}

export const MAX_CHANNELS_PER_INSTANCE = 20

export class ChannelLimitError extends Error {
  constructor() {
    super(`Maximum of ${MAX_CHANNELS_PER_INSTANCE} channels per instance`)
  }
}

export function listNotificationChannels(instanceId: number): NotificationChannel[] {
  const rows = db.prepare(
    'SELECT * FROM notification_channels WHERE instance_id = ? ORDER BY id ASC'
  ).all(instanceId) as RawRow[]
  return rows.map(toSafe)
}

export function listEnabledNotificationChannelsForDispatch(
  instanceId: number
): NotificationChannelWithSecret[] {
  const rows = db.prepare(
    'SELECT * FROM notification_channels WHERE instance_id = ? AND enabled = 1'
  ).all(instanceId) as RawRow[]
  return rows.map(toFull)
}

export function getNotificationChannel(
  id: number,
  instanceId: number
): NotificationChannelWithSecret | null {
  const row = db.prepare(
    'SELECT * FROM notification_channels WHERE id = ? AND instance_id = ?'
  ).get(id, instanceId) as RawRow | undefined
  return row ? toFull(row) : null
}

// Count check and INSERT run in a single transaction to prevent a TOCTOU race
// where two concurrent requests both pass the count check and both insert.
export function addNotificationChannel(
  instanceId: number,
  kind: NotificationChannelKind,
  label: string,
  webhookUrl: string,
): NotificationChannel {
  const row = db.transaction((): RawRow => {
    const { n } = db.prepare(
      'SELECT COUNT(*) as n FROM notification_channels WHERE instance_id = ?'
    ).get(instanceId) as { n: number }
    if (n >= MAX_CHANNELS_PER_INSTANCE) throw new ChannelLimitError()
    const result = db.prepare(
      'INSERT INTO notification_channels (instance_id, kind, label, webhook_url) VALUES (?, ?, ?, ?)'
    ).run(instanceId, kind, label, encrypt(webhookUrl))
    return db.prepare(
      'SELECT * FROM notification_channels WHERE id = ?'
    ).get(result.lastInsertRowid) as RawRow
  })()
  return toSafe(row)
}

export interface UpdateNotificationChannelPatch {
  label?: string
  webhook_url?: string
  enabled?: boolean
}

export function updateNotificationChannel(
  id: number,
  instanceId: number,
  patch: UpdateNotificationChannelPatch
): NotificationChannel | null {
  const sets: string[] = []
  const values: (string | number)[] = []
  if (patch.label !== undefined) { sets.push('label = ?'); values.push(patch.label) }
  if (patch.webhook_url !== undefined) { sets.push('webhook_url = ?'); values.push(encrypt(patch.webhook_url)) }
  if (patch.enabled !== undefined) { sets.push('enabled = ?'); values.push(patch.enabled ? 1 : 0) }
  if (sets.length === 0) {
    const row = db.prepare('SELECT * FROM notification_channels WHERE id = ? AND instance_id = ?').get(id, instanceId) as RawRow | undefined
    return row ? toSafe(row) : null
  }
  const result = db.prepare(
    `UPDATE notification_channels SET ${sets.join(', ')} WHERE id = ? AND instance_id = ?`
  ).run(...values, id, instanceId)
  if (result.changes === 0) return null
  const row = db.prepare('SELECT * FROM notification_channels WHERE id = ? AND instance_id = ?').get(id, instanceId) as RawRow
  return toSafe(row)
}

export function deleteNotificationChannel(id: number, instanceId: number): boolean {
  const result = db.prepare(
    'DELETE FROM notification_channels WHERE id = ? AND instance_id = ?'
  ).run(id, instanceId)
  return result.changes > 0
}

export function recordChannelDispatchResult(id: number, error: string | null): void {
  db.prepare(
    'UPDATE notification_channels SET last_sent_at = unixepoch(), last_error = ? WHERE id = ?'
  ).run(error, id)
}
