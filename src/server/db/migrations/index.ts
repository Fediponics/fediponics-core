import type { IMigration } from '@blackglory/better-sqlite3-migrations'
import { migration as migration001 } from './001-initial-schema.js'
import { migration as migration002 } from './002-language-check-score.js'
import { migration as migration003 } from './003-scan-ip-country.js'
import { migration as migration004 } from './004-invite-chain.js'

export const migrations: IMigration[] = [
  migration001,
  migration002,
  migration003,
  migration004,
]
