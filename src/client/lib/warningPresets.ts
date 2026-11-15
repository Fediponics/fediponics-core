import { apiFetch, apiSend } from './api.ts'
import { MAX_PRESET_TITLE_LENGTH, MAX_PRESET_TEXT_LENGTH } from '../../shared/warning-preset-limits.ts'

export interface WarningPreset {
  id: number
  title: string
  text: string
}

export function presetLabel(p: { title: string; text: string }): string {
  if (p.title) return p.title
  return p.text.length > 60 ? `${p.text.slice(0, 60)}…` : p.text
}

// Throws on any failure; the presets page shows it, the modals fall back to none.
export async function fetchWarningPresets(opts: { silent?: boolean } = {}): Promise<WarningPreset[]> {
  const res = await apiFetch('/api/warning-presets', opts)
  const data = res.ok ? await res.json() : null
  if (!Array.isArray(data?.presets)) throw new Error('Failed to load warning presets')
  return data.presets as WarningPreset[]
}

// Shared by every confirm modal, keyed by instance host. Dropped when presets
// change, here or in another tab (via a BroadcastChannel).
const cache = new Map<string, Promise<WarningPreset[]>>()
const listeners = new Set<() => void>()
let channel: BroadcastChannel | null = null

function dropCache(): void {
  cache.clear()
  listeners.forEach(fn => fn())
}

// Opened on first use rather than at import.
function getChannel(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('fediponics-warning-presets')
    channel.onmessage = dropCache
  }
  return channel
}

export function loadWarningPresets(host: string): Promise<WarningPreset[]> {
  getChannel()
  const cached = cache.get(host)
  if (cached) return cached
  // A failed load isn't cached, so the next modal tries again.
  const pending: Promise<WarningPreset[]> = fetchWarningPresets({ silent: true })
    .catch(() => {
      if (cache.get(host) === pending) cache.delete(host)
      return []
    })
  cache.set(host, pending)
  return pending
}

// Calls `fn` whenever presets change; returns the unsubscribe.
export function onWarningPresetsChanged(fn: () => void): () => void {
  getChannel()
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

// Call after changing presets, so open modals here and in other tabs reload.
export function invalidateWarningPresets(): void {
  dropCache()
  getChannel()?.postMessage('changed')
}

// Under the server's 50kb JSON body limit.
const MAX_BATCH_BYTES = 40_000

export function validateImport(value: unknown): { presets: { title: string; text: string }[] } | { error: string } {
  if (!Array.isArray(value)) return { error: 'Expected a list of presets, like [{ "title": "…", "text": "…" }].' }
  if (value.length === 0) return { error: 'The list is empty.' }
  const presets: { title: string; text: string }[] = []
  for (const [i, item] of value.entries()) {
    const { title, text } = (item ?? {}) as { title?: unknown; text?: unknown }
    if (title != null && typeof title !== 'string') return { error: `Preset ${i + 1}: title must be text.` }
    if (typeof text !== 'string' || !text.trim()) return { error: `Preset ${i + 1}: warning text is missing.` }
    const t = (title ?? '').trim()
    if (t.length > MAX_PRESET_TITLE_LENGTH) return { error: `Preset ${i + 1}: title is over ${MAX_PRESET_TITLE_LENGTH} characters.` }
    if (text.trim().length > MAX_PRESET_TEXT_LENGTH) return { error: `Preset ${i + 1}: text is over ${MAX_PRESET_TEXT_LENGTH} characters.` }
    presets.push({ title: t, text: text.trim() })
  }
  return { presets }
}

function batches<T>(items: T[]): T[][] {
  const out: T[][] = []
  let current: T[] = []
  let size = 0
  for (const item of items) {
    const bytes = new TextEncoder().encode(JSON.stringify(item)).length + 1
    if (current.length > 0 && size + bytes > MAX_BATCH_BYTES) {
      out.push(current)
      current = []
      size = 0
    }
    current.push(item)
    size += bytes
  }
  if (current.length > 0) out.push(current)
  return out
}

// Sends validated presets in batches. Re-importing skips existing presets,
// so a failed run can simply be retried. Stops at the first failing batch,
// returning the totals so far with the error.
export async function importWarningPresets(
  presets: { title: string; text: string }[]
): Promise<{ added: number; skipped: number; error?: string }> {
  const total: { added: number; skipped: number; error?: string } = { added: 0, skipped: 0 }
  try {
    for (const batch of batches(presets)) {
      const res = await apiSend('/api/warning-presets/import', { method: 'POST', json: { presets: batch } })
      const { added, skipped } = await res.json() as { added: number; skipped: number }
      total.added += added
      total.skipped += skipped
    }
  } catch (err) {
    total.error = err instanceof Error ? err.message : 'Import failed'
  } finally {
    invalidateWarningPresets()
  }
  return total
}
