import db from './client.js'
import type { DryRunEntry } from '../scanner-types.js'

export interface FeedbackRow {
  id: number
  instance_id: number
  entry_json: string
  note: string | null
  created_at: number
}

// Strips direct PII and free-form text fields from a DryRunEntry before it
// lands in scanner_feedback. We keep tuning-relevant signals (scores, reasons,
// counts, domain, country) and the public moderation handle (username,
// account_id); we drop the raw email/IP and anything that may contain real
// names or arbitrary user text. Idempotent — safe to apply to already-scrubbed
// rows during migration.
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

export function saveFeedback(instanceId: number, entry: DryRunEntry, note: string): void {
  db.prepare(
    'INSERT INTO scanner_feedback (instance_id, entry_json, note) VALUES (?, ?, ?)'
  ).run(instanceId, JSON.stringify(redactDryRunEntryForStorage(entry)), note.trim() || null)
}

export function getFeedback(limit = 200): Array<FeedbackRow & { entry: DryRunEntry; instance_url: string }> {
  const rows = db.prepare(`
    SELECT f.*, i.instance_url
    FROM scanner_feedback f
    JOIN instances i ON i.id = f.instance_id
    ORDER BY f.created_at DESC
    LIMIT ?
  `).all(limit) as Array<FeedbackRow & { instance_url: string }>
  return rows.map(r => ({ ...r, entry: JSON.parse(r.entry_json) as DryRunEntry }))
}
