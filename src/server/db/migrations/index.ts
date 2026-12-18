import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import { migration as migration001 } from './001-initial-schema.js'
import { migration as migration002 } from './002-notification-channel-events.js'
import { migration as migration003 } from './003-iftas-denylists.js'
import { migration as migration004 } from './004-iftas-action-block-flags.js'
import { migration as migration005 } from './005-blocked-app-users-text-id.js'
import { migration as migration006 } from './006-iftas-pending-retractions.js'
import { migration as migration007 } from './007-token-instance-admin.js'
import { migration as migration008 } from './008-oauth-link-intent.js'
import { migration as migration009 } from './009-hash-session-ids.js'
import { migration as migration010 } from './010-token-staff-verified-at.js'
import { migration as migration011 } from './011-token-staff-check-backoff.js'
import { migration as migration012 } from './012-host-session-cookie-cutoff.js'
import { migration as migration013 } from './013-instance-activated-at.js'
import { migration as migration014 } from './014-iftas-action-adopted-existing.js'
import { migration as migration015 } from './015-remove-iftas.js'
import { migration as migration016 } from './016-pin-stop-forum-spam.js'
import { migration as migration017 } from './017-pin-gravatar-and-plain-sfs.js'
import { migration as migration018 } from './018-drop-scanner-feedback.js'
import { migration as migration019 } from './019-instance-previous-oauth-app.js'
import { migration as migration020 } from './020-pin-tor-exit.js'
import { migration as migration021 } from './021-scanner-action-monthly-totals.js'
import { migration as migration022 } from './022-hash-domain-rdap-cache-keys.js'
import { migration as migration023 } from './023-scanner-signal-baseline.js'
import { migration as migration024 } from './024-delete-phantom-admin-reversals.js'
import { migration as migration025 } from './025-monthly-totals-points.js'
import { migration as migration026 } from './026-account-warning-presets.js'
import { migration as migration027 } from './027-timeline-scan.js'
import { migration as migration028 } from './028-timeline-scan-scope-default.js'
import { migration as migration029 } from './029-timeline-scan-report-limit.js'
import { migration as migration030 } from './030-timeline-scan-review-mode.js'
import { migration as migration031 } from './031-timeline-scan-test-posts.js'
import { migration as migration032 } from './032-timeline-scan-post-rules-compact.js'
import { migration as migration033 } from './033-timeline-scan-posts-compact.js'
import { migration as migration034 } from './034-drop-unused-scanner-columns.js'
import { migration as migration035 } from './035-timeline-scan-daily-stats.js'
import { migration as migration036 } from './036-instance-sign-in-outcomes.js'
import { migration as migration037 } from './037-instance-turned-away.js'
import { migration as migration038 } from './038-session-browser.js'
import { migration as migration039 } from './039-scanner-reject-pending.js'
import { migration as migration040 } from './040-scanner-approve-pending.js'
import { migration as migration041 } from './041-webhook-delivery-legacy-id.js'
import { migration as migration042 } from './042-scanner-last-listed-at.js'
import { migration as migration043 } from './043-pin-fallback-tokens.js'
import { migration as migration044 } from './044-pins-outlive-sign-out.js'
import { migration as migration045 } from './045-timeline-scan-instance-ephemeral.js'
import { migration as migration046 } from './046-timeline-scan-author-signals.js'

export const migrations: IMigration[] = [
  migration001,
  migration002,
  migration003,
  migration004,
  migration005,
  migration006,
  migration007,
  migration008,
  migration009,
  migration010,
  migration011,
  migration012,
  migration013,
  migration014,
  migration015,
  migration016,
  migration017,
  migration018,
  migration019,
  migration020,
  migration021,
  migration022,
  migration023,
  migration024,
  migration025,
  migration026,
  migration027,
  migration028,
  migration029,
  migration030,
  migration031,
  migration032,
  migration033,
  migration034,
  migration035,
  migration036,
  migration037,
  migration038,
  migration039,
  migration040,
  migration041,
  migration042,
  migration043,
  migration044,
  migration045,
  migration046,
]
