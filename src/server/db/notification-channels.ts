import db, { dbClient } from './client.js'
import { encrypt, decrypt } from '../encryption.js'
import { notificationChannelContext } from './encryption-contexts.js'

const sealUrl = (url: string, instanceId: string) => encrypt(url, notificationChannelContext(instanceId, 'webhook_url'))
const openUrl = (row: { webhook_url: string; instance_id: string }) => decrypt(row.webhook_url, notificationChannelContext(row.instance_id, 'webhook_url'))
const sealConfig = (config: MatrixConfig, instanceId: string) => encrypt(JSON.stringify(config), notificationChannelContext(instanceId, 'config'))
import { NOTIFY_EVENT_KINDS, type NotifyEventKind } from '../notifications/types.js'
import { nowUnix } from './time.js'

export type NotificationChannelKind = 'slack' | 'discord' | 'zulip' | 'matrix'

// Extra per-channel settings that don't fit webhook_url. Currently
// Matrix-only: the homeserver URL stays in webhook_url (so preview/SSRF
// checks keep working), while room ID and bot token live here, encrypted.
export interface MatrixConfig {
  room: string
  token: string
}

export interface NotificationChannel {
  id: number
  instance_id: string
  kind: NotificationChannelKind
  label: string
  enabled: boolean
  created_at: number
  last_sent_at: number | null
  last_error: string | null
  webhook_url_preview: string
  // Room ID for Matrix channels (not a secret); null for other kinds and on
  // decryption failure. The access token is intentionally never surfaced here.
  matrix_room: string | null
  // Which notify() event kinds this channel wants. Never empty — falls back
  // to ['scanner_action'] if stored JSON is missing/corrupt/empty.
  events: NotifyEventKind[]
}

export interface NotificationChannelWithSecret extends NotificationChannel {
  webhook_url: string
  // Full Matrix config including the access token; null for other kinds. Only
  // returned by toFull (dispatch, test); never sent to the client.
  config: MatrixConfig | null
}

interface RawRow {
  id: number
  instance_id: string
  kind: string
  label: string
  webhook_url: string
  config: string | null
  enabled: number
  created_at: number
  last_sent_at: number | null
  last_error: string | null
  events: string
}

const DEFAULT_EVENTS: NotifyEventKind[] = ['scanner_action']

function parseEvents(raw: string): NotifyEventKind[] {
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return DEFAULT_EVENTS
    const valid = parsed.filter((k): k is NotifyEventKind => NOTIFY_EVENT_KINDS.includes(k))
    return valid.length > 0 ? valid : DEFAULT_EVENTS
  } catch {
    return DEFAULT_EVENTS
  }
}

export function serializeEvents(events: NotifyEventKind[]): string {
  const valid = events.filter(k => NOTIFY_EVENT_KINDS.includes(k))
  return JSON.stringify(valid.length > 0 ? [...new Set(valid)] : DEFAULT_EVENTS)
}

function preview(url: string): string {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}/…`
  } catch {
    return '…'
  }
}

// Throws on failure so toFull surfaces the error; toSafe swallows it.
function decryptConfig(raw: string | null, instanceId: string): MatrixConfig | null {
  if (!raw) return null
  const r = JSON.parse(decrypt(raw, notificationChannelContext(instanceId, 'config')))
  if (typeof r?.room !== 'string' || typeof r?.token !== 'string') {
    throw new Error('Matrix config has unexpected shape')
  }
  return r as MatrixConfig
}

// Safe for listing: returns placeholders on decryption failure rather than
// crashing the entire row map.
function toSafe(row: RawRow): NotificationChannel {
  let urlPreview = '(decryption error)'
  try { urlPreview = preview(openUrl(row)) } catch { /* corrupt ciphertext */ }
  let matrixRoom: string | null = null
  try { matrixRoom = decryptConfig(row.config, row.instance_id)?.room ?? null } catch { /* corrupt ciphertext */ }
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
    matrix_room: matrixRoom,
    events: parseEvents(row.events),
  }
}

// Full decrypt — intentionally throws on failure so callers (dispatch, test,
// per-channel GET) surface the error rather than silently using a bad URL.
function toFull(row: RawRow): NotificationChannelWithSecret {
  const url = openUrl(row)
  const config = decryptConfig(row.config, row.instance_id)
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
    matrix_room: config?.room ?? null,
    events: parseEvents(row.events),
    webhook_url: url,
    config,
  }
}

export const MAX_CHANNELS_PER_INSTANCE = 20

export class ChannelLimitError extends Error {
  constructor() {
    super(`Maximum of ${MAX_CHANNELS_PER_INSTANCE} channels per instance`)
  }
}

export async function listNotificationChannels(instanceId: string): Promise<NotificationChannel[]> {
  const rows = await dbClient.all<RawRow>(
    'SELECT * FROM notification_channels WHERE instance_id = ? ORDER BY id ASC', [instanceId]
  )
  return rows.map(toSafe)
}

// eventKind filters to channels subscribed to that event, applied after
// decrypt (the events column isn't encrypted, but row count here is small
// enough that a JS filter is simpler than a JSON1 query).
export async function listEnabledNotificationChannelsForDispatch(
  instanceId: string,
  eventKind: NotifyEventKind,
): Promise<NotificationChannelWithSecret[]> {
  const rows = await dbClient.all<RawRow>(
    'SELECT * FROM notification_channels WHERE instance_id = ? AND enabled = 1', [instanceId]
  )
  const result: NotificationChannelWithSecret[] = []
  for (const row of rows) {
    if (!parseEvents(row.events).includes(eventKind)) continue
    try {
      result.push(toFull(row))
    } catch (err) {
      console.error(`[notify] channel=${row.id} (${row.kind}) failed to decrypt:`, err)
      recordChannelError(row.id, `Decrypt error: ${err instanceof Error ? err.message : 'unknown'}`)
    }
  }
  return result
}

// Cheap pre-check for callers deciding whether it's even worth scheduling
// dispatch work for an event kind — reads only the (unencrypted) events
// column, skipping the decrypt pass listEnabledNotificationChannelsForDispatch
// does for every row.
export async function hasEnabledChannelSubscribedTo(instanceId: string, eventKind: NotifyEventKind): Promise<boolean> {
  const rows = await dbClient.all<{ events: string }>(
    'SELECT events FROM notification_channels WHERE instance_id = ? AND enabled = 1', [instanceId]
  )
  return rows.some(row => parseEvents(row.events).includes(eventKind))
}

export async function getNotificationChannel(
  id: number,
  instanceId: string
): Promise<NotificationChannelWithSecret | null> {
  const row = await dbClient.get<RawRow>(
    'SELECT * FROM notification_channels WHERE id = ? AND instance_id = ?', [id, instanceId]
  )
  return row ? toFull(row) : null
}

// For the edit form: no webhook URL or token leaves the server once saved.
export async function getNotificationChannelSafe(id: number, instanceId: string): Promise<NotificationChannel | null> {
  const row = await dbClient.get<RawRow>(
    'SELECT * FROM notification_channels WHERE id = ? AND instance_id = ?', [id, instanceId]
  )
  return row ? toSafe(row) : null
}

// Identity only, no decryption: safe to read even when a channel's stored
// secret is unreadable.
export async function getNotificationChannelSummary(
  id: number,
  instanceId: string
): Promise<{ kind: string; label: string; enabled: boolean } | null> {
  const row = await dbClient.get<{ kind: string; label: string; enabled: number }>(
    'SELECT kind, label, enabled FROM notification_channels WHERE id = ? AND instance_id = ?', [id, instanceId]
  )
  return row ? { kind: row.kind, label: row.label, enabled: row.enabled === 1 } : null
}

// Count check and INSERT run in a single transaction to prevent a TOCTOU race
// where two concurrent requests both pass the count check and both insert.
export async function addNotificationChannel(
  instanceId: string,
  kind: NotificationChannelKind,
  label: string,
  webhookUrl: string,
  config: MatrixConfig | null = null,
  events: NotifyEventKind[] = DEFAULT_EVENTS,
): Promise<NotificationChannel> {
  const row = await dbClient.transaction((tx): RawRow => {
    const { n } = tx.get<{ n: number }>('SELECT COUNT(*) as n FROM notification_channels WHERE instance_id = ?', [instanceId])!
    if (n >= MAX_CHANNELS_PER_INSTANCE) throw new ChannelLimitError()
    const result = tx.run(
      'INSERT INTO notification_channels (instance_id, kind, label, webhook_url, config, events) VALUES (?, ?, ?, ?, ?, ?)',
      [instanceId, kind, label, sealUrl(webhookUrl, instanceId), config ? sealConfig(config, instanceId) : null, serializeEvents(events)]
    )
    return tx.get<RawRow>('SELECT * FROM notification_channels WHERE id = ?', [result.lastInsertRowid])!
  })
  return toSafe(row)
}

export interface UpdateNotificationChannelPatch {
  label?: string
  webhook_url?: string
  config?: MatrixConfig
  enabled?: boolean
  events?: NotifyEventKind[]
}

export async function updateNotificationChannel(
  id: number,
  instanceId: string,
  patch: UpdateNotificationChannelPatch
): Promise<NotificationChannel | null> {
  return dbClient.transaction((tx): NotificationChannel | null => {
    const sets: string[] = []
    const values: (string | number)[] = []
    if (patch.label !== undefined) { sets.push('label = ?'); values.push(patch.label) }
    if (patch.webhook_url !== undefined) { sets.push('webhook_url = ?'); values.push(sealUrl(patch.webhook_url, instanceId)) }
    if (patch.config !== undefined) { sets.push('config = ?'); values.push(sealConfig(patch.config, instanceId)) }
    if (patch.enabled !== undefined) { sets.push('enabled = ?'); values.push(patch.enabled ? 1 : 0) }
    if (patch.events !== undefined) { sets.push('events = ?'); values.push(serializeEvents(patch.events)) }
    if (sets.length === 0) {
      const row = tx.get<RawRow>('SELECT * FROM notification_channels WHERE id = ? AND instance_id = ?', [id, instanceId])
      return row ? toSafe(row) : null
    }
    const result = tx.run(
      `UPDATE notification_channels SET ${sets.join(', ')} WHERE id = ? AND instance_id = ?`,
      [...values, id, instanceId]
    )
    if (result.changes === 0) return null
    const row = tx.get<RawRow>('SELECT * FROM notification_channels WHERE id = ? AND instance_id = ?', [id, instanceId])
    return row ? toSafe(row) : null
  })
}

export async function deleteNotificationChannel(id: number, instanceId: string): Promise<boolean> {
  const result = await dbClient.run(
    'DELETE FROM notification_channels WHERE id = ? AND instance_id = ?', [id, instanceId]
  )
  return result.changes > 0
}

export async function recordChannelDispatchResult(id: number, error: string | null): Promise<void> {
  await dbClient.run(
    'UPDATE notification_channels SET last_sent_at = ?, last_error = ? WHERE id = ?', [nowUnix(), error, id]
  )
}

// Only updates last_error — does not touch last_sent_at. Used when a channel
// is skipped at listing time (e.g. decrypt failure) before any dispatch attempt,
// so the UI's "last sent" timestamp is not misleadingly stamped.
//
// Deliberately synchronous, using the raw db handle rather than dbClient:
// called fire-and-forget (no await) from listEnabledNotificationChannelsForDispatch's
// catch block, so it must not return a Promise whose rejection would go unhandled.
function recordChannelError(id: number, error: string): void {
  db.prepare('UPDATE notification_channels SET last_error = ? WHERE id = ?').run(error, id)
}

// Thrown by mergeMatrixChannelConfig for 400-level conditions so the route can
// distinguish "bad request" from unexpected crypto failures (which stay as 500).
export class MatrixConfigPatchError extends Error {
  constructor(public readonly code: 'NOT_MATRIX' | 'NO_CONFIG', message: string) {
    super(message)
    this.name = 'MatrixConfigPatchError'
  }
}

// Atomically read-merge-write the Matrix config together with any other scalar
// patch fields (label, webhook_url, enabled), all in one transaction — prevents
// a concurrent PATCH from interleaving between the read and the write.
export async function mergeMatrixChannelConfig(
  id: number,
  instanceId: string,
  partial: { room?: string; token?: string },
  otherPatch: { label?: string; webhook_url?: string; enabled?: boolean; events?: NotifyEventKind[] } = {},
): Promise<NotificationChannel | null> {
  return dbClient.transaction((tx): NotificationChannel | null => {
    const existing = tx.get<RawRow>('SELECT * FROM notification_channels WHERE id = ? AND instance_id = ?', [id, instanceId])
    if (!existing) return null
    if (existing.kind !== 'matrix') {
      throw new MatrixConfigPatchError('NOT_MATRIX', 'room/token can only be set on a Matrix channel')
    }
    const config = decryptConfig(existing.config, instanceId)
    if (!config) {
      throw new MatrixConfigPatchError('NO_CONFIG', 'Matrix channel config is missing; please delete and re-add this channel')
    }
    const merged: MatrixConfig = {
      room: partial.room ?? config.room,
      token: partial.token ?? config.token,
    }
    const sets: string[] = ['config = ?']
    const values: (string | number)[] = [sealConfig(merged, instanceId)]
    if (otherPatch.label !== undefined) { sets.push('label = ?'); values.push(otherPatch.label) }
    if (otherPatch.webhook_url !== undefined) { sets.push('webhook_url = ?'); values.push(sealUrl(otherPatch.webhook_url, instanceId)) }
    if (otherPatch.enabled !== undefined) { sets.push('enabled = ?'); values.push(otherPatch.enabled ? 1 : 0) }
    if (otherPatch.events !== undefined) { sets.push('events = ?'); values.push(serializeEvents(otherPatch.events)) }
    tx.run(
      `UPDATE notification_channels SET ${sets.join(', ')} WHERE id = ? AND instance_id = ?`,
      [...values, id, instanceId]
    )
    const updated = tx.get<RawRow>('SELECT * FROM notification_channels WHERE id = ? AND instance_id = ?', [id, instanceId])
    return updated ? toSafe(updated) : null
  })
}
