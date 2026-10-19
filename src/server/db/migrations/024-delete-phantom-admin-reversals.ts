import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// From 2026-10-12 a scan logged its own fresh actions as "admin" reversals,
// and the next scan logged an "admin" re-action on top. Deletes both: a
// reversal right after the scanner's matching action, plus the row after it.
export const migration: IMigration = {
  version: 24,
  up(db: Database.Database) {
    db.exec(`
      CREATE TEMP TABLE phantom_reversals AS
      WITH ordered AS (
        SELECT id, action, source, actor_username, actioned_at,
               LAG(action)      OVER w AS prev_action,
               LAG(source)      OVER w AS prev_source,
               LAG(actioned_at) OVER w AS prev_at,
               LEAD(id)             OVER w AS next_id,
               LEAD(action)         OVER w AS next_action,
               LEAD(source)         OVER w AS next_source,
               LEAD(actor_username) OVER w AS next_actor
        FROM scanner_actions
        WINDOW w AS (PARTITION BY instance_id, account_id ORDER BY id)
      )
      SELECT id, CASE WHEN next_source = 'admin' AND next_actor IS NULL AND next_action = prev_action
                      THEN next_id END AS readd_id
      FROM ordered
      WHERE source = 'admin' AND actor_username IS NULL AND prev_source = 'scanner'
        AND actioned_at >= unixepoch('2026-10-12') AND actioned_at - prev_at <= 300
        AND ((action = 'unsuspended' AND prev_action = 'suspended')
          OR (action = 'unsilenced'  AND prev_action = 'silenced')
          OR (action = 'unfrozen'    AND prev_action = 'frozen'));

      DELETE FROM scanner_actions WHERE id IN (
        SELECT id FROM phantom_reversals
        UNION SELECT readd_id FROM phantom_reversals WHERE readd_id IS NOT NULL
      );
      DROP TABLE phantom_reversals;
    `)
  },
  // The deleted rows recorded nothing that happened.
  down() {},
}
