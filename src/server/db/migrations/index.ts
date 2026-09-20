import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import { migration as migration001 } from './001-initial-schema.js'
import { migration as migration002 } from './002-notification-channel-events.js'
import { migration as migration003 } from './003-iftas-denylists.js'
import { migration as migration004 } from './004-iftas-action-block-flags.js'
import { migration as migration005 } from './005-blocked-app-users-text-id.js'
import { migration as migration006 } from './006-iftas-pending-retractions.js'
import { migration as migration007 } from './007-token-instance-admin.js'

export const migrations: IMigration[] = [
  migration001,
  migration002,
  migration003,
  migration004,
  migration005,
  migration006,
  migration007,
]
