import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Timeline scan follows the instance's Ephemeral mode now (stored on
// bot_scanner_config), so its own toggle goes. Where it was on without the
// instance mode, its token would have been gone once its account signed
// out, so a token held with nobody signed in, and no other tool using it,
// is signed out now. From here on that instance keeps it at sign-out, so
// its timeline scan page says so (storage_notice) until dismissed.
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60 // as sessions.ts, fixed here

const RELEASED = `
  SELECT t.id FROM timeline_scan_config c JOIN tokens t ON t.id = c.preferred_token_id
  WHERE c.ephemeral_token_mode = 1 AND t.access_token != ''
    AND NOT EXISTS (SELECT 1 FROM bot_scanner_config b WHERE b.instance_id = c.instance_id AND b.ephemeral_token_mode = 1)
    AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.token_id = t.id AND s.last_used_at > unixepoch() - ${SESSION_MAX_AGE_SECONDS})
    AND NOT EXISTS (SELECT 1 FROM bot_scanner_config b WHERE b.preferred_token_id = t.id)
    AND NOT EXISTS (SELECT 1 FROM onboarding_config o WHERE o.preferred_token_id = t.id)`

export const migration: IMigration = {
  version: 45,
  up(db: Database.Database) {
    // Signed out as logout would: credential, sessions and profile; the row and choice stay.
    db.exec(`
      CREATE TEMP TABLE released AS ${RELEASED};
      DELETE FROM sessions WHERE token_id IN (SELECT id FROM released);
      UPDATE tokens SET access_token = '', scope = NULL, display_name = NULL, role = NULL, is_instance_admin = NULL
      WHERE id IN (SELECT id FROM released);
      DROP TABLE released;

      ALTER TABLE timeline_scan_config ADD COLUMN storage_notice INTEGER NOT NULL DEFAULT 0;
      UPDATE timeline_scan_config SET storage_notice = 1
      WHERE ephemeral_token_mode = 1
        AND NOT EXISTS (SELECT 1 FROM bot_scanner_config b WHERE b.instance_id = timeline_scan_config.instance_id AND b.ephemeral_token_mode = 1);
      ALTER TABLE timeline_scan_config DROP COLUMN ephemeral_token_mode;
    `)
  },
  // Lossy: a dismissed notice no longer records the old toggle, so that
  // instance's timeline scan comes back Stored. An Ephemeral instance comes back on.
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE timeline_scan_config ADD COLUMN ephemeral_token_mode INTEGER NOT NULL DEFAULT 0;
      UPDATE timeline_scan_config SET ephemeral_token_mode = CASE WHEN storage_notice = 1 OR EXISTS (
        SELECT 1 FROM bot_scanner_config b WHERE b.instance_id = timeline_scan_config.instance_id AND b.ephemeral_token_mode = 1
      ) THEN 1 ELSE 0 END;
      ALTER TABLE timeline_scan_config DROP COLUMN storage_notice;
    `)
  },
}
