import * as Sentry from '@sentry/node'
import db from './db/client.js'
import { INSTANCE_FEATURE_TABLES } from './db/instance-tables.js'

export interface InstanceDeletionHooks {
  // Must stay synchronous: called from inside a db.transaction() callback
  // (better-sqlite3 requirement) in deleteInstanceData below.
  onDeleteInstance?: (instanceId: string) => void
  // Post-commit counterpart to onDeleteInstance, for cleanup that can't run
  // inside that transaction — anything async, or that talks to a third
  // party (SaaS uses it to cancel the instance's billing). Best-effort: the
  // data is already deleted by the time it runs, so a failure here is
  // reported, not surfaced as a failed deletion.
  onInstanceDeleted?: (instanceId: string) => void | Promise<void>
}

// Everything held for an instance, removed in one transaction. Shared by the
// "Delete instance" routes and by anything that deletes an instance for the
// user, so there is one definition of what deleting means.
export function createInstanceDeleter(hooks: InstanceDeletionHooks) {
  // `withFeatureData: false` leaves feature rows in place, so the final
  // DELETE fails its FK check for an instance that still has any.
  const deleteInstanceData = db.transaction((instance_id: string, instance_url: string, withFeatureData = true) => {
    db.prepare('DELETE FROM sessions WHERE token_id IN (SELECT id FROM tokens WHERE instance_id = ?)').run(instance_id)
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
  })

  // Runs onInstanceDeleted once the deletion above has committed. Never
  // rethrows: the instance is already gone, so reporting a 500 here would
  // tell the caller their deletion failed when it didn't.
  //
  // Deliberately awaited before the response, despite putting a network call
  // on a user-facing DELETE. SaaS hangs subscription cancellation off this
  // hook, and backgrounding it would mean a crash or deploy in the gap
  // leaves a deleted account still being charged — silently, and in the
  // customer's pocket. A bounded wait (the billing client caps its own
  // requests at 10s) on an action the user explicitly confirmed is the
  // better trade.
  const afterInstanceDeleted = async (instance_id: string) => {
    try {
      await hooks.onInstanceDeleted?.(instance_id)
    } catch (err) {
      Sentry.captureException(err)
    }
  }

  return { deleteInstanceData, afterInstanceDeleted }
}
