import * as Sentry from '@sentry/node'
import db from './db/client.js'
import { logSessionsEnded } from './db/sessions.js'
import { INSTANCE_FEATURE_TABLES } from './db/instance-tables.js'
import { stopScanner } from './scanner.js'
import { forgetDryRunScores } from './dry-run-scores.js'
import { stopTimelineScanStream } from './timeline-scan/supervisor.js'

export interface InstanceDeletionHooks {
  // Must stay synchronous: called from inside a db.transaction() callback
  // (better-sqlite3 requirement) in deleteInstanceData below.
  onDeleteInstance?: (instanceId: string) => void
  // Post-commit counterpart to onDeleteInstance, for cleanup that can't run
  // inside that transaction — anything async, or that talks to an external
  // service. Best-effort: the data is already deleted by the time it runs, so
  // a failure here is reported, not surfaced as a failed deletion.
  onInstanceDeleted?: (instanceId: string) => void | Promise<void>
}

// Everything held for an instance, removed in one transaction. Shared by the
// "Delete instance" routes and by anything that deletes an instance for the
// user, so there is one definition of what deleting means.
export function createInstanceDeleter(hooks: InstanceDeletionHooks) {
  // `withFeatureData: false` leaves feature rows in place, so the final
  // DELETE fails its FK check for an instance that still has any.
  const deleteInstanceData = db.transaction((instance_id: string, instance_url: string, withFeatureData = true) => {
    const endedSessions = db.prepare('DELETE FROM sessions WHERE token_id IN (SELECT id FROM tokens WHERE instance_id = ?)').run(instance_id).changes
    // Before tokens: bot_scanner_config and onboarding_config can pin one.
    if (withFeatureData) {
      for (const table of INSTANCE_FEATURE_TABLES) {
        db.prepare(`DELETE FROM ${table} WHERE instance_id = ?`).run(instance_id)
      }
      db.prepare('DELETE FROM ipqs_cache WHERE instance_url = ?').run(instance_url)
    }
    db.prepare('DELETE FROM bot_scanner_config WHERE instance_id = ?').run(instance_id)
    db.prepare('DELETE FROM tokens WHERE instance_id = ?').run(instance_id)
    db.prepare('DELETE FROM blocked_app_users WHERE instance_url = ?').run(instance_url)
    db.prepare('DELETE FROM instance_settings WHERE instance_url = ?').run(instance_url)
    db.prepare('DELETE FROM webhook_deliveries WHERE instance_id = ?').run(instance_id)
    hooks.onDeleteInstance?.(instance_id)
    db.prepare('DELETE FROM pending_oauth_states WHERE instance_id = ?').run(instance_id)
    db.prepare('DELETE FROM instances WHERE id = ?').run(instance_id)
    // Last, so it runs only once every delete above has succeeded. A live
    // interval timer would otherwise keep firing for the deleted instance.
    stopScanner(instance_id)
    forgetDryRunScores(instance_id)
    logSessionsEnded('instance deleted', endedSessions, `instance ${instance_id}`)
  })

  // Runs onInstanceDeleted once the deletion above has committed. Never
  // rethrows: the instance is already gone, so reporting a 500 here would
  // tell the caller their deletion failed when it didn't.
  //
  // Deliberately awaited before the response, despite possibly putting a
  // network call on a user-facing DELETE. Backgrounding the hook would mean a
  // crash or deploy in the gap silently skips its cleanup. A bounded wait on
  // an action the user explicitly confirmed is the better trade; hook
  // implementations should enforce their own timeouts.
  const afterInstanceDeleted = async (instance_id: string) => {
    const streamStopped = stopTimelineScanStream(instance_id)
    try {
      await hooks.onInstanceDeleted?.(instance_id)
    } catch (err) {
      Sentry.captureException(err)
    }
    await streamStopped
  }

  return { deleteInstanceData, afterInstanceDeleted }
}
