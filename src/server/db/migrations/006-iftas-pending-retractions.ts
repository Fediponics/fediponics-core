import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// diffAndApplyIftasEntries stamps removed_at unconditionally, so a domain
// that drops off a list only ever appears in one `removed` diff, ever — even
// if syncAndRetractIftasList couldn't fetch a given instance's live domain
// state that cycle (network blip, token hiccup, Mastodon timeout). Without
// somewhere to remember that, that instance's retraction suggestion for the
// domain is lost forever instead of retried, unlike unresolved *new* entries
// (which stay unresolved in iftas_list_entries and self-heal on the next
// tick). This table is that memory: see addPendingIftasRetractions and
// retryPendingIftasRetractions in iftas-sync.ts.
export const migration: IMigration = {
  version: 6,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE iftas_pending_retractions (
        list_id TEXT NOT NULL,
        instance_id TEXT NOT NULL REFERENCES instances(id),
        domain TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY (list_id, instance_id, domain)
      );

      CREATE INDEX idx_iftas_pending_retractions_instance ON iftas_pending_retractions(instance_id);
    `)
  },
  down(db: Database.Database) {
    db.exec(`DROP TABLE IF EXISTS iftas_pending_retractions;`)
  },
}
