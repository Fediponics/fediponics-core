import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Pins now outlive sign-out (a token row is kept per person), so the
// usernames kept to re-bind a signed-out choice become pins again, then go.
// Not for someone who was removed, since removal now clears pins: an app
// admin's sign-out (staff_verified_at cleared) or /auth/downgrade (credential
// kept, scope cleared). Accepted gaps, since the rows can't be told apart:
// rows signed out before staff_verified_at existed (migration 010) look
// removed and lose their binding, and a downgraded row later signed out
// (credential erased too) looks signed out and is re-bound.
const rowFor = (table: string, column: string) => `(
  SELECT t.id FROM tokens t
  WHERE t.instance_id = ${table}.instance_id AND lower(t.username) = lower(${table}.${column})
    AND t.staff_verified_at IS NOT NULL AND NOT (t.access_token != '' AND t.scope IS NULL)
  ORDER BY t.created_at DESC LIMIT 1
)`

// Blocking now signs a person out and clears every tool's choice of them, as
// an app admin's sign-out does. Applied here to those blocked before that.
const BLOCKED_TOKENS = `
  SELECT t.id FROM tokens t
  JOIN instances i ON i.id = t.instance_id
  JOIN blocked_app_users b ON b.username = t.username AND b.instance_url = i.instance_url`

export const migration: IMigration = {
  version: 44,
  up(db: Database.Database) {
    db.exec(`
      UPDATE bot_scanner_config SET preferred_token_id = NULL WHERE preferred_token_id IN (${BLOCKED_TOKENS});
      UPDATE onboarding_config SET preferred_token_id = NULL WHERE preferred_token_id IN (${BLOCKED_TOKENS});
      UPDATE timeline_scan_config SET preferred_token_id = NULL WHERE preferred_token_id IN (${BLOCKED_TOKENS});
      DELETE FROM sessions WHERE token_id IN (${BLOCKED_TOKENS});
      UPDATE tokens SET access_token = '', scope = NULL, display_name = NULL, role = NULL, is_instance_admin = NULL, staff_verified_at = NULL
      WHERE id IN (${BLOCKED_TOKENS});
    `)
    db.exec(`
      UPDATE bot_scanner_config SET preferred_token_id = ${rowFor('bot_scanner_config', 'scanner_user_handle')}
      WHERE preferred_token_id IS NULL AND scanner_user_handle IS NOT NULL AND scanner_user_handle != '';

      UPDATE timeline_scan_config SET preferred_token_id = ${rowFor('timeline_scan_config', 'account_username')}
      WHERE preferred_token_id IS NULL AND account_username IS NOT NULL AND account_username != '';

      ALTER TABLE bot_scanner_config DROP COLUMN scanner_user_handle;
      ALTER TABLE timeline_scan_config DROP COLUMN account_username;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE bot_scanner_config ADD COLUMN scanner_user_handle TEXT;
      ALTER TABLE timeline_scan_config ADD COLUMN account_username TEXT;
    `)
  },
}
