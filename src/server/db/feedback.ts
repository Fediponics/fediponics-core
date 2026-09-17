import { dbClient } from './client.js'
import type { DryRunEntry } from '../scanner-types.js'

export interface FeedbackRow {
  id: number
  instance_id: string
  entry_json: string
  note: string | null
  created_at: number
}

// Strips PII and free-form text from a DryRunEntry before it lands in
// scanner_feedback. Keeps tuning-relevant signals and the public
// moderation handle; drops the raw email/IP and arbitrary user text.
// ip_reputation/email_reputation are derived vendor scores, not the raw
// address, so they're kept. Idempotent — safe on already-scrubbed rows.
export function redactDryRunEntryForStorage(entry: DryRunEntry): DryRunEntry {
  return {
    ...entry,
    email: '',
    ip: null,
    ips: [],
    bio: '',
    display_name: '',
    invite_request: null,
    profile_fields: [],
    avatar: '',
    header: '',
    dns: null,
  }
}

export async function saveFeedback(instanceId: string, entry: DryRunEntry, note: string): Promise<void> {
  await dbClient.run(
    'INSERT INTO scanner_feedback (instance_id, entry_json, note) VALUES (?, ?, ?)',
    [instanceId, JSON.stringify(redactDryRunEntryForStorage(entry)), note.trim() || null]
  )
}

export async function getFeedback(limit = 200): Promise<Array<FeedbackRow & { entry: DryRunEntry; instance_url: string }>> {
  const rows = await dbClient.all<FeedbackRow & { instance_url: string }>(`
    SELECT f.*, i.instance_url
    FROM scanner_feedback f
    JOIN instances i ON i.id = f.instance_id
    ORDER BY f.created_at DESC
    LIMIT ?
  `, [limit])
  return rows.map(r => ({ ...r, entry: JSON.parse(r.entry_json) as DryRunEntry }))
}
