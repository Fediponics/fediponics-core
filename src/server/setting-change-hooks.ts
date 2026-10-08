import * as Sentry from '@sentry/node'
import type { ActiveSession } from './db/index.js'

// Extension seam for recording who changed a setting that sends registrant
// data to a third party. A deployment registers a recorder at boot;
// self-hosted registers nothing and changes go unrecorded.

export interface SettingChange {
  setting: string
  from: string | null
  to: string | null
}

type SettingChangeHook = (session: ActiveSession, changes: SettingChange[]) => void

let hook: SettingChangeHook | null = null

export function setSettingChangeHook(fn: SettingChangeHook | null): void {
  hook = fn
}

// Best-effort: the setting is already saved, so a failure is reported, not thrown.
export function reportSettingChanges(session: ActiveSession, changes: SettingChange[]): void {
  const changed = changes.filter(c => c.from !== c.to)
  if (!hook || changed.length === 0) return
  try {
    hook(session, changed)
  } catch (err) {
    console.error('[setting-change] recording failed:', err)
    Sentry.captureException(err)
  }
}

// Reports every key whose value differs between two snapshots.
export function reportSettingDiff(
  session: ActiveSession,
  before: Record<string, string | null>,
  after: Record<string, string | null>,
): void {
  reportSettingChanges(session, Object.keys(after).map(setting => ({
    setting, from: before[setting] ?? null, to: after[setting],
  })))
}
