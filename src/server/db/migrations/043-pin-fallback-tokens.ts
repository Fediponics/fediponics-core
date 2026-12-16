import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// The bot scanner and onboarding no longer fall back to the newest token, so
// each switched-on one without a chosen account is pinned to the token it ran
// as: the newest usable one.
const latestUsable = (table: string, column: string) => `(
  SELECT t.${column} FROM tokens t
  WHERE t.instance_id = ${table}.instance_id AND t.access_token != '' AND t.scope IS NOT NULL
  ORDER BY t.created_at DESC LIMIT 1
)`

export const migration: IMigration = {
  version: 43,
  up(db: Database.Database) {
    db.exec(`
      UPDATE bot_scanner_config
      SET preferred_token_id = ${latestUsable('bot_scanner_config', 'id')},
          scanner_user_handle = COALESCE(scanner_user_handle, ${latestUsable('bot_scanner_config', 'username')})
      WHERE enabled = 1 AND preferred_token_id IS NULL;

      UPDATE onboarding_config
      SET preferred_token_id = ${latestUsable('onboarding_config', 'id')}
      WHERE enabled = 1 AND preferred_token_id IS NULL;
    `)
  },
  // Pins can't be told apart from chosen ones afterwards; they stay.
  down() {},
}
