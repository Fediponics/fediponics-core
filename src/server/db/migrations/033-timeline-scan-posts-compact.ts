import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

const POSTS_COLUMNS = `id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id TEXT NOT NULL,
        %SOURCE%status_id TEXT NOT NULL,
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
        created_at INTEGER NOT NULL DEFAULT (unixepoch())`
const COPIED = `status_id, status_url, account_id, account_acct, text_snapshot, state, report_id, report_rule_id,
        reported_at, error, decided_by, decided_at, status_deleted_at, edited_at, created_at`

// A rebuilt AUTOINCREMENT table restarts after its highest id; keep the old
// counter so a deleted post's id is never handed out again.
function rebuildKeepingSequence(db: Database.Database, sql: string): void {
  const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'timeline_scan_posts'").pluck().get() as number | undefined
  db.exec(sql)
  if (seq === undefined) return
  if (db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'timeline_scan_posts'").run(seq).changes === 0) {
    db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('timeline_scan_posts', ?)").run(seq)
  }
}

// Drops the posts' `source` (test runs store nothing now), indexes only what
// the queries need, and has rule rows deleted with their post.
export const migration: IMigration = {
  version: 33,
  up(db: Database.Database) {
    // A post left as both a test and a stream row (migration 031) keeps the
    // stream row, its own report if it has one, and both rows' rule matches.
    db.exec(`
      UPDATE timeline_scan_posts AS s SET
        state = t.state, report_id = t.report_id, report_rule_id = t.report_rule_id, reported_at = t.reported_at,
        error = NULL, decided_by = t.decided_by, decided_at = t.decided_at
      FROM timeline_scan_posts AS t
      WHERE s.source = 'stream' AND t.source = 'test' AND t.instance_id = s.instance_id AND t.status_id = s.status_id
        AND t.state = 'reported' AND s.state != 'reported';
      INSERT OR IGNORE INTO timeline_scan_post_rules (post_id, rule_id, rule_name, matched_group)
        SELECT s.id, r.rule_id, r.rule_name, r.matched_group
        FROM timeline_scan_post_rules r
        JOIN timeline_scan_posts t ON t.id = r.post_id AND t.source = 'test'
        JOIN timeline_scan_posts s ON s.instance_id = t.instance_id AND s.status_id = t.status_id AND s.source = 'stream';
      DELETE FROM timeline_scan_posts WHERE source = 'test' AND EXISTS (
        SELECT 1 FROM timeline_scan_posts s
        WHERE s.instance_id = timeline_scan_posts.instance_id AND s.status_id = timeline_scan_posts.status_id AND s.source = 'stream'
      );
    `)
    rebuildKeepingSequence(db, `
      CREATE TABLE timeline_scan_posts_new (${POSTS_COLUMNS.replace('%SOURCE%', '')}, UNIQUE (instance_id, status_id));
      INSERT INTO timeline_scan_posts_new SELECT id, instance_id, ${COPIED} FROM timeline_scan_posts ORDER BY id;
      DROP TABLE timeline_scan_posts;
      ALTER TABLE timeline_scan_posts_new RENAME TO timeline_scan_posts;
      CREATE INDEX idx_timeline_scan_posts_trim ON timeline_scan_posts (instance_id, id);
      CREATE INDEX idx_timeline_scan_posts_reported ON timeline_scan_posts (instance_id, account_id, reported_at)
        WHERE state = 'reported';
      CREATE INDEX idx_timeline_scan_posts_review ON timeline_scan_posts (instance_id, id)
        WHERE state IN ('pending', 'failed') AND status_deleted_at IS NULL;
      CREATE INDEX idx_timeline_scan_posts_dismissed ON timeline_scan_posts (instance_id, id) WHERE state = 'dismissed';
    `)
    // After the posts rebuild: dropping the old posts table would cascade.
    db.exec(`
      CREATE TABLE timeline_scan_post_rules_new (
        post_id INTEGER NOT NULL REFERENCES timeline_scan_posts(id) ON DELETE CASCADE,
        rule_id TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        matched_group INTEGER NOT NULL,
        PRIMARY KEY (post_id, rule_id)
      ) WITHOUT ROWID;
      INSERT INTO timeline_scan_post_rules_new
        SELECT post_id, rule_id, rule_name, matched_group FROM timeline_scan_post_rules
        WHERE post_id IN (SELECT id FROM timeline_scan_posts);
      DROP TABLE timeline_scan_post_rules;
      ALTER TABLE timeline_scan_post_rules_new RENAME TO timeline_scan_post_rules;
    `)
  },
  // Every post comes back as a 'stream' row; merged test rows don't.
  down(db: Database.Database) {
    // Rule rows first, so dropping the posts table doesn't cascade to them.
    db.exec(`
      CREATE TABLE timeline_scan_post_rules_old (
        post_id INTEGER NOT NULL,
        rule_id TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        matched_group INTEGER NOT NULL,
        PRIMARY KEY (post_id, rule_id)
      ) WITHOUT ROWID;
      INSERT INTO timeline_scan_post_rules_old SELECT post_id, rule_id, rule_name, matched_group FROM timeline_scan_post_rules;
      DROP TABLE timeline_scan_post_rules;
      ALTER TABLE timeline_scan_post_rules_old RENAME TO timeline_scan_post_rules;
    `)
    rebuildKeepingSequence(db, `
      CREATE TABLE timeline_scan_posts_old (${POSTS_COLUMNS.replace('%SOURCE%', 'source TEXT NOT NULL,\n        ')},
        UNIQUE (instance_id, source, status_id));
      INSERT INTO timeline_scan_posts_old SELECT id, instance_id, 'stream', ${COPIED} FROM timeline_scan_posts ORDER BY id;
      DROP TABLE timeline_scan_posts;
      ALTER TABLE timeline_scan_posts_old RENAME TO timeline_scan_posts;
      CREATE INDEX idx_timeline_scan_posts_list ON timeline_scan_posts (instance_id, source, state, id);
      CREATE INDEX idx_timeline_scan_posts_status ON timeline_scan_posts (instance_id, status_id);
      CREATE INDEX idx_timeline_scan_posts_trim ON timeline_scan_posts (instance_id, id);
      CREATE INDEX idx_timeline_scan_posts_reported ON timeline_scan_posts (instance_id, account_id, reported_at)
        WHERE state = 'reported';
    `)
  },
}
