import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// IFTAS federation denylist subscriptions (DNI, AUD, CARIAD, Omnibus).
// iftas_list_entries is a single global cache shared by every instance (the
// lists themselves are identical for everyone); iftas_subscriptions,
// iftas_domain_actions, iftas_sync_error_state, and iftas_instance_config
// are per-instance.
//
// Squashed from four separate migrations (003-006) before this feature ever
// shipped: see the project's earlier full-history squash for the general
// pattern. Unlike that one, this needed no user_version reset on deploy:
// nothing had been committed yet, so no database anywhere had applied any
// of the four individually.
export const migration: IMigration = {
  version: 3,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE iftas_list_entries (
        list_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        severity TEXT NOT NULL,
        reject_media INTEGER NOT NULL DEFAULT 0,
        reject_reports INTEGER NOT NULL DEFAULT 0,
        public_comment TEXT,
        obfuscate INTEGER NOT NULL DEFAULT 0,
        first_seen_at INTEGER NOT NULL DEFAULT (unixepoch()),
        last_seen_at INTEGER NOT NULL DEFAULT (unixepoch()),
        removed_at INTEGER,
        PRIMARY KEY (list_id, domain)
      );

      CREATE TABLE iftas_list_refresh_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        list_id TEXT NOT NULL,
        fetched_at INTEGER NOT NULL DEFAULT (unixepoch()),
        added_count INTEGER NOT NULL DEFAULT 0,
        removed_count INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );

      CREATE TABLE iftas_subscriptions (
        instance_id TEXT NOT NULL REFERENCES instances(id),
        list_id TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        auto_apply INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY (instance_id, list_id)
      );

      CREATE TABLE iftas_domain_actions (
        id TEXT PRIMARY KEY,
        instance_id TEXT NOT NULL REFERENCES instances(id),
        list_ids TEXT NOT NULL,
        domain TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        suggested_severity TEXT,
        suggested_public_comment TEXT,
        conflict_note TEXT,
        applied_severity TEXT,
        applied_public_comment TEXT,
        mastodon_block_id TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        resolved_at INTEGER,
        resolved_by TEXT,
        last_error TEXT
      );

      CREATE INDEX idx_iftas_list_entries_removed ON iftas_list_entries(list_id, removed_at);
      CREATE INDEX idx_iftas_domain_actions_instance_status ON iftas_domain_actions(instance_id, status);
      CREATE INDEX idx_iftas_domain_actions_instance_domain ON iftas_domain_actions(instance_id, domain);

      -- Dedup state so a persistently broken instance (revoked token,
      -- instance down) gets one sync-failure notification, not one per tick.
      CREATE TABLE iftas_sync_error_state (
        instance_id TEXT PRIMARY KEY REFERENCES instances(id),
        last_notified_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      -- IFTAS's own pinned token (independent of the bot scanner's), plus
      -- the "paused on Mastodon's rate limit" signal: both per-instance,
      -- neither per-list.
      CREATE TABLE iftas_instance_config (
        instance_id TEXT PRIMARY KEY REFERENCES instances(id),
        preferred_token_id TEXT REFERENCES tokens(id),
        rate_limited_at INTEGER
      );
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      DROP TABLE IF EXISTS iftas_instance_config;
      DROP TABLE IF EXISTS iftas_sync_error_state;
      DROP TABLE IF EXISTS iftas_domain_actions;
      DROP TABLE IF EXISTS iftas_subscriptions;
      DROP TABLE IF EXISTS iftas_list_refresh_log;
      DROP TABLE IF EXISTS iftas_list_entries;
    `)
  },
}
