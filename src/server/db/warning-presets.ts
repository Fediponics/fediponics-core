import { dbClient } from './client.js'
import { nowUnix } from './time.js'
import { MAX_PRESETS_PER_INSTANCE } from '../../shared/warning-preset-limits.js'

export interface WarningPreset {
  id: number
  title: string
  text: string
  created_at: number
  updated_at: number
}

export class PresetLimitError extends Error {
  constructor() {
    super(`Maximum of ${MAX_PRESETS_PER_INSTANCE} warning presets per instance`)
  }
}

const COLUMNS = 'id, title, text, created_at, updated_at'

// Same order as Mastodon's AccountWarningPreset.alphabetic.
export async function listWarningPresets(instanceId: string): Promise<WarningPreset[]> {
  return dbClient.all<WarningPreset>(
    `SELECT ${COLUMNS} FROM account_warning_presets WHERE instance_id = ? ORDER BY title COLLATE NOCASE, text COLLATE NOCASE`,
    [instanceId]
  )
}

export async function addWarningPreset(instanceId: string, title: string, text: string): Promise<WarningPreset> {
  return dbClient.transaction((tx): WarningPreset => {
    const { n } = tx.get<{ n: number }>('SELECT COUNT(*) as n FROM account_warning_presets WHERE instance_id = ?', [instanceId])!
    if (n >= MAX_PRESETS_PER_INSTANCE) throw new PresetLimitError()
    const result = tx.run(
      'INSERT INTO account_warning_presets (instance_id, title, text) VALUES (?, ?, ?)', [instanceId, title, text]
    )
    return tx.get<WarningPreset>(`SELECT ${COLUMNS} FROM account_warning_presets WHERE id = ?`, [result.lastInsertRowid])!
  })
}

export async function updateWarningPreset(
  id: number, instanceId: string, title: string, text: string
): Promise<WarningPreset | null> {
  return dbClient.transaction((tx): WarningPreset | null => {
    const result = tx.run(
      'UPDATE account_warning_presets SET title = ?, text = ?, updated_at = ? WHERE id = ? AND instance_id = ?',
      [title, text, nowUnix(), id, instanceId]
    )
    if (result.changes === 0) return null
    return tx.get<WarningPreset>(`SELECT ${COLUMNS} FROM account_warning_presets WHERE id = ?`, [id]) ?? null
  })
}

export async function deleteWarningPreset(id: number, instanceId: string): Promise<boolean> {
  const result = await dbClient.run('DELETE FROM account_warning_presets WHERE id = ? AND instance_id = ?', [id, instanceId])
  return result.changes > 0
}

// Skips presets already stored with the same title and text, so re-running
// an import is harmless. All-or-nothing against the per-instance limit.
export async function importWarningPresets(
  instanceId: string, presets: { title: string; text: string }[]
): Promise<{ added: number; skipped: number }> {
  return dbClient.transaction((tx) => {
    const rows = tx.all<{ title: string; text: string }>(
      'SELECT title, text FROM account_warning_presets WHERE instance_id = ?', [instanceId]
    )
    const existing = new Set(rows.map(p => JSON.stringify([p.title, p.text])))
    const fresh = presets.filter((p) => {
      const key = JSON.stringify([p.title, p.text])
      if (existing.has(key)) return false
      existing.add(key)
      return true
    })
    // Counts rows, not unique pairs: POST allows duplicates.
    if (rows.length + fresh.length > MAX_PRESETS_PER_INSTANCE) throw new PresetLimitError()
    for (const p of fresh) {
      tx.run('INSERT INTO account_warning_presets (instance_id, title, text) VALUES (?, ?, ?)', [instanceId, p.title, p.text])
    }
    return { added: fresh.length, skipped: presets.length - fresh.length }
  })
}
