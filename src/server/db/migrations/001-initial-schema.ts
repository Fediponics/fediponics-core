import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import type Database from 'better-sqlite3'

export const migration: IMigration = {
  version: 1,
  up(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS instances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_url TEXT UNIQUE NOT NULL,
        client_id TEXT NOT NULL,
        client_secret TEXT NOT NULL,
        oauth_state TEXT,
        notes TEXT,
        active_users INTEGER,
        active_users_updated_at INTEGER,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        registered_scope TEXT
      );

      CREATE TABLE IF NOT EXISTS tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id INTEGER NOT NULL REFERENCES instances(id),
        access_token TEXT NOT NULL,
        token_type TEXT,
        scope TEXT,
        username TEXT,
        display_name TEXT,
        role TEXT,
        app_user_id INTEGER REFERENCES app_users(id),
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        color TEXT
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        token_id INTEGER NOT NULL REFERENCES tokens(id),
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        last_used_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS blocked_app_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        instance_url TEXT NOT NULL,
        display_name TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        UNIQUE(username, instance_url)
      );

      CREATE TABLE IF NOT EXISTS bot_scanner_config (
        instance_id INTEGER PRIMARY KEY REFERENCES instances(id),
        enabled INTEGER,
        interval_minutes INTEGER,
        silence_threshold INTEGER,
        silence_enabled INTEGER,
        freeze_threshold INTEGER,
        freeze_enabled INTEGER,
        suspend_threshold INTEGER,
        suspend_enabled INTEGER,
        max_account_age_days INTEGER,
        last_run_at INTEGER,
        timezone TEXT,
        suspicious_tlds_enabled INTEGER,
        suspicious_tlds_score INTEGER,
        suspicious_tlds_custom TEXT,
        common_tlds_enabled INTEGER,
        common_tlds_score INTEGER,
        common_tlds_custom TEXT,
        subdomain_enabled INTEGER,
        subdomain_score INTEGER,
        night_signup_enabled INTEGER,
        night_signup_score INTEGER,
        trigger_mode TEXT NOT NULL DEFAULT 'interval',
        webhook_secret TEXT,
        webhook_id TEXT,
        interval_enabled INTEGER,
        language_check_enabled INTEGER,
        no_avatar_enabled INTEGER,
        no_avatar_score INTEGER,
        empty_bio_enabled INTEGER,
        empty_bio_score INTEGER,
        no_header_enabled INTEGER,
        no_header_score INTEGER,
        no_posts_enabled INTEGER,
        no_posts_score INTEGER,
        payment_domains_enabled INTEGER,
        payment_domains_score INTEGER,
        payment_domains_custom TEXT,
        commercial_domains_enabled INTEGER,
        commercial_domains_score INTEGER,
        commercial_domains_custom TEXT,
        commercial_keyword_lists TEXT,
        ipqs_email_honeypot_enabled INTEGER,
        ipqs_email_honeypot_score INTEGER,
        ipqs_email_spam_trap_enabled INTEGER,
        ipqs_email_spam_trap_score INTEGER,
        ipqs_email_disposable_enabled INTEGER,
        ipqs_email_disposable_score INTEGER,
        ipqs_email_fraud_enabled INTEGER,
        ipqs_email_fraud_bands TEXT,
        ipqs_email_recent_abuse_enabled INTEGER,
        ipqs_email_recent_abuse_score INTEGER,
        ipqs_email_leaked_enabled INTEGER,
        ipqs_email_leaked_score INTEGER,
        ipqs_ip_bot_enabled INTEGER,
        ipqs_ip_bot_score INTEGER,
        ipqs_ip_fraud_enabled INTEGER,
        ipqs_ip_fraud_bands TEXT,
        ipqs_ip_proxy_enabled INTEGER,
        ipqs_ip_proxy_score INTEGER,
        ipqs_ip_vpn_enabled INTEGER,
        ipqs_ip_vpn_score INTEGER,
        ipqs_ip_recent_abuse_enabled INTEGER,
        ipqs_ip_recent_abuse_score INTEGER,
        username_signals TEXT,
        email_signals TEXT,
        account_signals TEXT,
        activity_signals TEXT,
        post_signals TEXT,
        ip_signals TEXT,
        last_run_checked INTEGER,
        last_run_actioned INTEGER,
        last_run_ipqs_api_calls INTEGER,
        last_run_ipqs_cache_hits INTEGER,
        last_run_ipqs_error TEXT,
        last_run_service_errors TEXT,
        custom_keyword_groups TEXT,
        preferred_token_id INTEGER REFERENCES tokens(id),
        ipqs_ip_country_enabled INTEGER,
        ipqs_ip_country_entries TEXT,
        homoglyph_matching_enabled INTEGER,
        not_common_provider_custom TEXT,
        welcome_post_enabled INTEGER,
        welcome_post_template TEXT,
        welcome_post_min_interaction_seconds INTEGER,
        welcome_post_too_fast_reply_enabled INTEGER,
        welcome_post_too_fast_reply_score INTEGER,
        welcome_post_too_fast_fav_enabled INTEGER,
        welcome_post_too_fast_fav_score INTEGER,
        welcome_post_too_fast_boost_enabled INTEGER,
        welcome_post_too_fast_boost_score INTEGER,
        welcome_post_visibility TEXT,
        notification_watermark TEXT,
        public_scanner_profile INTEGER NOT NULL DEFAULT 0,
        ephemeral_token_mode INTEGER NOT NULL DEFAULT 0,
        silence_action_message TEXT,
        freeze_action_message TEXT,
        suspend_action_message TEXT,
        scanner_user_handle TEXT,
        scanner_needs_admin_write INTEGER NOT NULL DEFAULT 1,
        scanner_needs_write_statuses INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS app_user_roles (
        app_user_id INTEGER PRIMARY KEY REFERENCES app_users(id),
        role TEXT NOT NULL DEFAULT 'user'
      );

      CREATE TABLE IF NOT EXISTS instance_settings (
        instance_url TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (instance_url, key)
      );

      CREATE TABLE IF NOT EXISTS invite_tokens (
        token TEXT PRIMARY KEY,
        created_by TEXT,
        used_at INTEGER,
        used_by TEXT,
        note TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS pending_oauth_invites (
        oauth_state TEXT PRIMARY KEY,
        invite_token TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS pending_oauth_states (
        oauth_state TEXT PRIMARY KEY,
        instance_id INTEGER NOT NULL REFERENCES instances(id),
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        requested_scope TEXT,
        return_to TEXT
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ipqs_cache (
        type TEXT NOT NULL,
        key TEXT NOT NULL,
        result TEXT NOT NULL,
        instance_url TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        last_used_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY (type, key)
      );

      CREATE TABLE IF NOT EXISTS domain_rdap_cache (
        domain TEXT PRIMARY KEY,
        rdap_data TEXT,
        fetched_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS waitlist_emails (
        email TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS scanner_test_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mastodon_id TEXT NOT NULL UNIQUE,
        label TEXT CHECK(label IN ('flag', 'pass')),
        note TEXT,
        account_json TEXT NOT NULL,
        cached_json TEXT NOT NULL,
        age_offset_seconds INTEGER,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS scanner_feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id INTEGER NOT NULL REFERENCES instances(id),
        entry_json TEXT NOT NULL,
        note TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS scanner_actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id INTEGER NOT NULL REFERENCES instances(id),
        account_id TEXT NOT NULL,
        action TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'scanner',
        username TEXT,
        score INTEGER,
        scan_reasons TEXT,
        raw_score INTEGER,
        before_state TEXT,
        actor_username TEXT,
        actioned_at INTEGER NOT NULL DEFAULT (unixepoch()),
        action_thresholds TEXT,
        scan_ip_country TEXT,
        dns_data TEXT
      );

      CREATE TABLE IF NOT EXISTS scanner_run_stats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id INTEGER NOT NULL REFERENCES instances(id),
        run_at INTEGER NOT NULL DEFAULT (unixepoch()),
        accounts_checked INTEGER NOT NULL DEFAULT 0,
        accounts_actioned INTEGER NOT NULL DEFAULT 0,
        accounts_silenced INTEGER NOT NULL DEFAULT 0,
        accounts_frozen INTEGER NOT NULL DEFAULT 0,
        accounts_suspended INTEGER NOT NULL DEFAULT 0,
        ipqs_api_calls INTEGER NOT NULL DEFAULT 0,
        ipqs_cache_hits INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS scanner_daily_stats (
        instance_id INTEGER NOT NULL REFERENCES instances(id),
        date TEXT NOT NULL,
        runs INTEGER NOT NULL DEFAULT 0,
        accounts_checked INTEGER NOT NULL DEFAULT 0,
        accounts_actioned INTEGER NOT NULL DEFAULT 0,
        accounts_silenced INTEGER NOT NULL DEFAULT 0,
        accounts_frozen INTEGER NOT NULL DEFAULT 0,
        accounts_suspended INTEGER NOT NULL DEFAULT 0,
        ipqs_api_calls INTEGER NOT NULL DEFAULT 0,
        ipqs_cache_hits INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (instance_id, date)
      );

      CREATE TABLE IF NOT EXISTS notification_channels (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id INTEGER NOT NULL REFERENCES instances(id),
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        webhook_url TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        last_sent_at INTEGER,
        last_error TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_notification_channels_instance
        ON notification_channels(instance_id);

      CREATE INDEX IF NOT EXISTS idx_sessions_token_id ON sessions(token_id);
      CREATE INDEX IF NOT EXISTS idx_tokens_instance_id ON tokens(instance_id);
      CREATE INDEX IF NOT EXISTS idx_scanner_actions_instance ON scanner_actions(instance_id);
      CREATE INDEX IF NOT EXISTS idx_scanner_run_stats_instance ON scanner_run_stats(instance_id);
      CREATE INDEX IF NOT EXISTS idx_scanner_feedback_instance ON scanner_feedback(instance_id);

      CREATE TABLE IF NOT EXISTS welcome_posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id INTEGER NOT NULL REFERENCES instances(id),
        account_id TEXT NOT NULL,
        account_username TEXT,
        status_id TEXT,
        posted_at INTEGER,
        replies_checked_at INTEGER,
        too_fast_reply INTEGER NOT NULL DEFAULT 0,
        too_fast_fav INTEGER NOT NULL DEFAULT 0,
        too_fast_boost INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        UNIQUE(instance_id, account_id)
      );

      CREATE TABLE IF NOT EXISTS account_scan_results (
        instance_id INTEGER NOT NULL REFERENCES instances(id),
        account_id TEXT NOT NULL,
        scan_run_id INTEGER NOT NULL,
        username TEXT,
        score INTEGER NOT NULL,
        raw_score INTEGER NOT NULL,
        reasons TEXT,
        predicted_action TEXT NOT NULL,
        did_action INTEGER NOT NULL DEFAULT 0,
        acc_suspended INTEGER NOT NULL DEFAULT 0,
        acc_silenced INTEGER NOT NULL DEFAULT 0,
        acc_disabled INTEGER NOT NULL DEFAULT 0,
        acc_approved INTEGER NOT NULL DEFAULT 1,
        acc_confirmed INTEGER NOT NULL DEFAULT 1,
        scanned_at INTEGER NOT NULL DEFAULT (unixepoch()),
        dns_data TEXT,
        PRIMARY KEY (instance_id, account_id)
      );

      CREATE INDEX IF NOT EXISTS idx_account_scan_results_run
        ON account_scan_results(instance_id, scan_run_id);
    `)
  },
  down(db: Database.Database) {
    db.exec(`
      DROP TABLE IF EXISTS scanner_daily_stats;
      DROP TABLE IF EXISTS scanner_run_stats;
      DROP TABLE IF EXISTS account_scan_results;
      DROP TABLE IF EXISTS scanner_actions;
      DROP TABLE IF EXISTS scanner_feedback;
      DROP TABLE IF EXISTS welcome_posts;
      DROP TABLE IF EXISTS notification_channels;
      DROP TABLE IF EXISTS bot_scanner_config;
      DROP TABLE IF EXISTS sessions;
      DROP TABLE IF EXISTS pending_oauth_states;
      DROP TABLE IF EXISTS pending_oauth_invites;
      DROP TABLE IF EXISTS tokens;
      DROP TABLE IF EXISTS app_user_roles;
      DROP TABLE IF EXISTS instance_settings;
      DROP TABLE IF EXISTS blocked_app_users;
      DROP TABLE IF EXISTS instances;
      DROP TABLE IF EXISTS app_users;
      DROP TABLE IF EXISTS app_settings;
      DROP TABLE IF EXISTS ipqs_cache;
      DROP TABLE IF EXISTS domain_rdap_cache;
      DROP TABLE IF EXISTS waitlist_emails;
      DROP TABLE IF EXISTS scanner_test_accounts;
      DROP TABLE IF EXISTS invite_tokens;
    `)
  }
}
