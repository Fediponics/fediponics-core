import db from './client.js'
import type { TestAccount, AdminAccount, PrefetchedResponses } from '../scanner-types.js'

export interface TestAccountRow {
  id: number
  mastodon_id: string
  label: 'flag' | 'pass' | null
  note: string | null
  account_json: string
  cached_json: string
  age_offset_seconds: number | null
  created_at: number
  updated_at: number
}

function rowToTestAccount(row: TestAccountRow): TestAccount & { id: number; mastodon_id: string } {
  return {
    id: row.id,
    mastodon_id: row.mastodon_id,
    label: row.label,
    note: row.note ?? undefined,
    account: JSON.parse(row.account_json) as AdminAccount,
    cached: JSON.parse(row.cached_json) as PrefetchedResponses,
    age_offset_seconds: row.age_offset_seconds ?? null,
  }
}

export function getTestAccounts(): Array<TestAccount & { id: number; mastodon_id: string }> {
  const rows = db.prepare('SELECT * FROM scanner_test_accounts ORDER BY created_at ASC').all() as TestAccountRow[]
  return rows.map(rowToTestAccount)
}

export function getLabeledTestAccounts(): Array<TestAccount & { id: number; mastodon_id: string }> {
  const rows = db.prepare("SELECT * FROM scanner_test_accounts WHERE label IS NOT NULL ORDER BY created_at ASC").all() as TestAccountRow[]
  return rows.map(rowToTestAccount)
}

export function upsertTestAccount(
  mastodonId: string,
  label: 'flag' | 'pass' | null,
  note: string | null,
  account: AdminAccount,
  cached: PrefetchedResponses,
  ageOffsetSeconds: number | null
): number {
  const result = db.prepare(`
    INSERT INTO scanner_test_accounts (mastodon_id, label, note, account_json, cached_json, age_offset_seconds)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(mastodon_id) DO UPDATE SET
      label = excluded.label,
      note = excluded.note,
      account_json = excluded.account_json,
      cached_json = excluded.cached_json,
      age_offset_seconds = excluded.age_offset_seconds,
      updated_at = unixepoch()
  `).run(mastodonId, label, note ?? null, JSON.stringify(account), JSON.stringify(cached), ageOffsetSeconds)
  return result.lastInsertRowid as number
}

export function updateTestAccountLabel(id: number, label: 'flag' | 'pass' | null, note: string | null): boolean {
  const result = db.prepare(
    'UPDATE scanner_test_accounts SET label = ?, note = ?, updated_at = unixepoch() WHERE id = ?'
  ).run(label, note ?? null, id)
  return result.changes > 0
}

export function updateTestAccountFull(
  id: number,
  mastodonId: string,
  label: 'flag' | 'pass' | null,
  note: string | null,
  account: AdminAccount,
  cached: PrefetchedResponses,
  ageOffsetSeconds: number | null
): boolean {
  const result = db.prepare(
    'UPDATE scanner_test_accounts SET mastodon_id = ?, label = ?, note = ?, account_json = ?, cached_json = ?, age_offset_seconds = ?, updated_at = unixepoch() WHERE id = ?'
  ).run(mastodonId, label, note ?? null, JSON.stringify(account), JSON.stringify(cached), ageOffsetSeconds, id)
  return result.changes > 0
}

export function deleteTestAccount(id: number): boolean {
  const result = db.prepare('DELETE FROM scanner_test_accounts WHERE id = ?').run(id)
  return result.changes > 0
}
