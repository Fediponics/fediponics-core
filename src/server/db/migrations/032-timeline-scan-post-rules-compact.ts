import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// Smaller rule rows: no rowid or instance_id (the post holds it); reached through their post.
export const migration: IMigration = {
  version: 32,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE timeline_scan_post_rules_new (
        post_id INTEGER NOT NULL,
        rule_id TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        matched_group INTEGER NOT NULL,
        PRIMARY KEY (post_id, rule_id)
      ) WITHOUT ROWID;
      INSERT INTO timeline_scan_post_rules_new SELECT post_id, rule_id, rule_name, matched_group FROM timeline_scan_post_rules;
      DROP TABLE timeline_scan_post_rules;
      ALTER TABLE timeline_scan_post_rules_new RENAME TO timeline_scan_post_rules;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      CREATE TABLE timeline_scan_post_rules_old (
        post_id INTEGER NOT NULL,
        instance_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        matched_group INTEGER NOT NULL,
        PRIMARY KEY (post_id, rule_id)
      );
      INSERT INTO timeline_scan_post_rules_old
        SELECT r.post_id, p.instance_id, r.rule_id, r.rule_name, r.matched_group
        FROM timeline_scan_post_rules r JOIN timeline_scan_posts p ON p.id = r.post_id;
      DROP TABLE timeline_scan_post_rules;
      ALTER TABLE timeline_scan_post_rules_old RENAME TO timeline_scan_post_rules;
      CREATE INDEX idx_timeline_scan_post_rules_instance ON timeline_scan_post_rules (instance_id);
    `)
  },
}
