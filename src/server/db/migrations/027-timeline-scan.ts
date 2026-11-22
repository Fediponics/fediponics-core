import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Timeline scan (src/core/server/timeline-scan/). Its own tables and no FKs,
// so nothing outside the feature reads or depends on them. IF NOT EXISTS and
// the drops: databases that ran it before it moved to core already have them.
export const migration: IMigration = {
  version: 27,
  up(db: Database.Database) {
    db.exec(`
      DROP TABLE IF EXISTS timeline_scan_access;
      DROP TABLE IF EXISTS timeline_scan_instance_access;
      DROP TABLE IF EXISTS timeline_scan_oauth_states;
      DROP TABLE IF EXISTS timeline_scan_matches;

      -- The account it scans and reports as is a sign-in token, chosen
      -- explicitly: preferred_token_id (no FK; signOutToken clears it).
      -- account_username outlives the token, so ephemeral mode can pick up
      -- the same account's next sign-in.
      CREATE TABLE IF NOT EXISTS timeline_scan_config (
        instance_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        enabled_by TEXT,
        enabled_at INTEGER,
        preferred_token_id TEXT,
        account_username TEXT,
        ephemeral_token_mode INTEGER NOT NULL DEFAULT 0,
        stream_status TEXT,
        stream_error TEXT,
        stream_updated_at INTEGER,
        posts_seen INTEGER NOT NULL DEFAULT 0,
        posts_seen_since INTEGER,
        scope TEXT NOT NULL DEFAULT 'remote'
      );

      CREATE TABLE IF NOT EXISTS timeline_scan_rules (
        id TEXT PRIMARY KEY,
        instance_id TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        mode TEXT NOT NULL DEFAULT 'dry_run',
        groups TEXT NOT NULL,
        report_comment TEXT NOT NULL,
        forward INTEGER NOT NULL DEFAULT 0,
        posts_checked INTEGER NOT NULL DEFAULT 0,
        posts_matched INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
      CREATE INDEX IF NOT EXISTS idx_timeline_scan_rules_instance ON timeline_scan_rules (instance_id);

      -- One row per matched post and source ('stream' or 'test'). state:
      -- 'pending' (to review), 'failed' (report failed, to review), 'reported',
      -- 'duplicate' (account already reported recently) or 'dismissed'.
      -- decided_by/decided_at: the app user who reported or dismissed it by hand.
      CREATE TABLE IF NOT EXISTS timeline_scan_posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id TEXT NOT NULL,
        source TEXT NOT NULL,
        status_id TEXT NOT NULL,
        status_url TEXT,
        account_id TEXT,
        account_acct TEXT,
        text_snapshot TEXT,
        state TEXT NOT NULL,
        report_id TEXT,
        report_rule_id TEXT,
        reported_at INTEGER,
        error TEXT,
        decided_by TEXT,
        decided_at INTEGER,
        status_deleted_at INTEGER,
        edited_at INTEGER,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        UNIQUE (instance_id, source, status_id)
      );
      CREATE INDEX IF NOT EXISTS idx_timeline_scan_posts_list ON timeline_scan_posts (instance_id, source, state, id);
      CREATE INDEX IF NOT EXISTS idx_timeline_scan_posts_status ON timeline_scan_posts (instance_id, status_id);
      CREATE INDEX IF NOT EXISTS idx_timeline_scan_posts_trim ON timeline_scan_posts (instance_id, id);
      CREATE INDEX IF NOT EXISTS idx_timeline_scan_posts_reported ON timeline_scan_posts (instance_id, account_id, reported_at)
        WHERE state = 'reported';

      -- The rules a post matched, with the rule's name then and its matching group.
      CREATE TABLE IF NOT EXISTS timeline_scan_post_rules (
        post_id INTEGER NOT NULL,
        instance_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        matched_group INTEGER NOT NULL,
        PRIMARY KEY (post_id, rule_id)
      );
      CREATE INDEX IF NOT EXISTS idx_timeline_scan_post_rules_instance ON timeline_scan_post_rules (instance_id);
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      DROP TABLE IF EXISTS timeline_scan_post_rules;
      DROP TABLE IF EXISTS timeline_scan_posts;
      DROP TABLE IF EXISTS timeline_scan_rules;
      DROP TABLE IF EXISTS timeline_scan_config;
    `)
  },
}
