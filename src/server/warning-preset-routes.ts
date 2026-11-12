// Per-instance warning presets for account actions. Any signed-in staff
// session can manage them, like notification channels. Not audited: presets
// send no registrant data anywhere.
import { Router, Request, Response } from 'express'
import {
  listWarningPresets,
  addWarningPreset,
  updateWarningPreset,
  deleteWarningPreset,
  importWarningPresets,
  PresetLimitError,
} from './db/warning-presets.js'
import { validId } from './route-params.js'
import {
  MAX_PRESET_TITLE_LENGTH as MAX_TITLE_LENGTH,
  MAX_PRESET_TEXT_LENGTH as MAX_TEXT_LENGTH,
  MAX_PRESETS_PER_INSTANCE,
} from '../shared/warning-preset-limits.js'

const router = Router()

// Limits apply to the trimmed values, which are what gets stored.
function parsePreset(value: unknown): { title: string; text: string } | { error: string } {
  const { title: rawTitle, text: rawText } = (value ?? {}) as { title?: unknown; text?: unknown }
  if (rawTitle != null && typeof rawTitle !== 'string') return { error: 'title must be a string' }
  if (typeof rawText !== 'string') return { error: 'text must be a string' }
  const title = (rawTitle ?? '').trim()
  const text = rawText.trim()
  if (title.length > MAX_TITLE_LENGTH) return { error: `title must be at most ${MAX_TITLE_LENGTH} characters` }
  if (text.length === 0 || text.length > MAX_TEXT_LENGTH) return { error: `text is required (1–${MAX_TEXT_LENGTH} characters)` }
  return { title, text }
}

router.get('/', async (req: Request, res: Response) => {
  res.json({ presets: await listWarningPresets(req.session!.instance.id) })
})

router.post('/', async (req: Request, res: Response) => {
  const parsed = parsePreset(req.body)
  if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return }
  try {
    res.json({ preset: await addWarningPreset(req.session!.instance.id, parsed.title, parsed.text) })
  } catch (err) {
    if (err instanceof PresetLimitError) { res.status(400).json({ error: err.message }); return }
    throw err
  }
})

// Takes the JSON the Mastodon export snippet copies: [{ title, text }, ...].
// Bodies are capped at 50kb, so the page sends large imports in batches.
router.post('/import', async (req: Request, res: Response) => {
  const raw = (req.body as { presets?: unknown })?.presets
  if (!Array.isArray(raw) || raw.length === 0) {
    res.status(400).json({ error: 'presets must be a non-empty array of { title, text }' }); return
  }
  if (raw.length > MAX_PRESETS_PER_INSTANCE) {
    res.status(400).json({ error: `At most ${MAX_PRESETS_PER_INSTANCE} presets can be imported` }); return
  }
  const presets: { title: string; text: string }[] = []
  for (const [i, item] of raw.entries()) {
    const parsed = parsePreset(item)
    if ('error' in parsed) { res.status(400).json({ error: `Preset ${i + 1}: ${parsed.error}` }); return }
    presets.push(parsed)
  }
  try {
    res.json(await importWarningPresets(req.session!.instance.id, presets))
  } catch (err) {
    if (err instanceof PresetLimitError) { res.status(400).json({ error: err.message }); return }
    throw err
  }
})

router.put('/:id', async (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const parsed = parsePreset(req.body)
  if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return }
  const preset = await updateWarningPreset(id, req.session!.instance.id, parsed.title, parsed.text)
  if (!preset) { res.status(404).json({ error: 'Preset not found' }); return }
  res.json({ preset })
})

router.delete('/:id', async (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  if (!(await deleteWarningPreset(id, req.session!.instance.id))) { res.status(404).json({ error: 'Preset not found' }); return }
  res.json({ ok: true })
})

export default router
