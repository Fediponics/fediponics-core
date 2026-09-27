import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Linking a second Mastodon instance to an existing app user used to be
// inferred from "the browser completing /auth/callback already has a
// session". That inference is unsafe: /auth/login is a plain GET, so a third
// party can start a flow in a victim's browser against a Mastodon instance
// they control (which approves instantly), and the callback would then
// attach the attacker's token to the victim's app user.
//
// Linking is now an explicit intent recorded when the flow starts, via the
// CSRF-protected POST /auth/link. NULL means an ordinary sign-in.
export const migration: IMigration = {
  version: 8,
  up(db: Database.Database) {
    db.exec(`ALTER TABLE pending_oauth_states ADD COLUMN link_app_user_id TEXT`)
  },
  down(db: Database.Database) {
    db.exec(`ALTER TABLE pending_oauth_states DROP COLUMN link_app_user_id`)
  },
}
