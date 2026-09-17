import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

// The manual "Approve & Block" route only had domain/severity/public_comment
// to work with, so it posted a weaker block than auto-apply does (which
// pulls reject_media/reject_reports/obfuscate from the source
// iftas_list_entries row). Carrying these on the action itself, set at the
// same time suggested_severity/suggested_public_comment are, lets the
// manual route match auto-apply exactly.
export const migration: IMigration = {
  version: 4,
  up(db: Database.Database) {
    db.exec(`
      ALTER TABLE iftas_domain_actions ADD COLUMN reject_media INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE iftas_domain_actions ADD COLUMN reject_reports INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE iftas_domain_actions ADD COLUMN obfuscate INTEGER NOT NULL DEFAULT 0;
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      ALTER TABLE iftas_domain_actions DROP COLUMN reject_media;
      ALTER TABLE iftas_domain_actions DROP COLUMN reject_reports;
      ALTER TABLE iftas_domain_actions DROP COLUMN obfuscate;
    `)
  },
}
