// Per-instance onboarding post templates, gated by the standard Mastodon
// admin/moderator session middleware, not a cross-tenant app role.
//
// Authoring/enabling posts never requires write:statuses up front — a
// read-only admin can fully configure onboarding. Whether it can actually
// SEND depends on the selected token (GET/POST /config), surfaced to the
// client as information, not a save-time block.
import { Router, Request, Response, NextFunction } from 'express'
import multer from 'multer'
import {
  getOnboardingPosts, getOnboardingPost, createOnboardingPost, updateOnboardingPost, deleteOnboardingPost,
  setOnboardingPostMedia, updateOnboardingPostMediaAltText, clearOnboardingPostMedia, getOnboardingPostMedia,
  getOnboardingConfig, setOnboardingEnabled, setOnboardingPreferredToken, setOnboardingLastSendWarning, getOnboardingToken,
  setOnboardingSendControls,
  getTokensForInstance, isUsableToken, releaseReplacedToken, releasedOnSwitch, tokenUsername, chosenState, isEphemeralInstance, recomputeScannerWriteIntent,
  getOnboardingSendHistory, getSignupQueueForInstancePaginated,
  getEnabledOnboardingPosts, getConfirmedSendKeysForInstance, deleteSignupQueueEntry, getSignupQueueEntryById,
  type PostVisibility, type PostType,
} from './db/index.js'
import { onboardAccountNow, imagePostsHeldBackWarning } from './onboarding-scanner.js'
import { postStatus, resolveStatusIdFromUrl, RateLimitError, MastodonHttpError } from './scanner-mastodon.js'
import { broadcastState } from './scanner.js'
import { validId } from './route-params.js'
import { nowUnix } from './db/time.js'
import {
  isValidOnboardingCondition,
  type ConditionMatch, type OnboardingCondition,
} from '../shared/onboarding-conditions.js'
import {
  MAX_TEMPLATE_LENGTH, MAX_ALT_TEXT_LENGTH, MAX_DELAY_MINUTES,
  MAX_POSTS_PER_INSTANCE, MAX_LOCALE_LENGTH, MAX_EXCLUDED_LOCALES,
} from '../shared/onboarding-limits.js'

const router = Router()

const VALID_VISIBILITIES = new Set<PostVisibility>(['public', 'unlisted', 'private', 'direct'])
const VALID_POST_TYPES = new Set<PostType>(['status', 'quote'])
const MAX_QUOTE_URL_LENGTH = 2000
// Sanity cap on the number of gate conditions a single post can carry.
const MAX_CONDITIONS = 10
const LOCALE_PATTERN = /^[a-z]{2,8}(-[a-z0-9]{1,8})*$/i

const VALID_CONDITION_MATCHES = new Set<ConditionMatch>(['all', 'any'])

function isValidTemplate(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.trim().length <= MAX_TEMPLATE_LENGTH
}

// A draft's template just needs to fit the length cap — it can be blank
// while the admin is still working on it.
function isValidTemplateFormat(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length <= MAX_TEMPLATE_LENGTH
}

function isValidVisibility(v: unknown): v is PostVisibility {
  return typeof v === 'string' && VALID_VISIBILITIES.has(v as PostVisibility)
}

function isValidDelay(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_DELAY_MINUTES
}

function isValidPostType(v: unknown): v is PostType {
  return typeof v === 'string' && VALID_POST_TYPES.has(v as PostType)
}

function isValidQuoteUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const trimmed = v.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_QUOTE_URL_LENGTH) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

// A draft quote post may not have its target URL picked out yet — missing
// or blank is fine, but anything actually supplied still has to be valid.
function isValidQuoteUrlOrEmpty(v: unknown): boolean {
  return v === undefined || (typeof v === 'string' && (v.trim().length === 0 || isValidQuoteUrl(v)))
}

// Shared by target_locale (a single tag or null) and excluded_locales (a
// list of tags) — keeping one predicate/normalizer pair means the two fields
// can't silently drift into accepting different sets of locale tags.
function isValidLocaleTag(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.trim().length <= MAX_LOCALE_LENGTH && LOCALE_PATTERN.test(v.trim())
}

function normalizeLocaleTag(v: string): string {
  return v.trim().toLowerCase()
}

// null means "send regardless of language" — this is a hard scope on top of
// (not a member of) the AND/OR conditions list, so there's no operator to
// pick, just the locale tag itself.
function isValidTargetLocale(v: unknown): v is string | null {
  return v === null || isValidLocaleTag(v)
}

function normalizeTargetLocale(v: string | null): string | null {
  return v === null ? null : normalizeLocaleTag(v)
}

// A fallback post (target_locale: null) uses this to skip any language that
// already has its own dedicated post — same locale-tag rules as target_locale.
function isValidExcludedLocales(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= MAX_EXCLUDED_LOCALES && v.every(isValidLocaleTag)
}

function normalizeExcludedLocales(v: string[]): string[] {
  return v.map(normalizeLocaleTag)
}

function isValidConditions(v: unknown): v is OnboardingCondition[] {
  return Array.isArray(v) && v.length <= MAX_CONDITIONS && v.every(isValidOnboardingCondition)
}

function isValidConditionMatch(v: unknown): v is ConditionMatch {
  return typeof v === 'string' && VALID_CONDITION_MATCHES.has(v as ConditionMatch)
}

// Shared by POST /posts and PATCH /posts/:id so they can't diverge on
// what a draft may skip. Each caller decides *when* to run this (POST
// always; PATCH only for fields present in the request).
function templateValidationError(template: unknown, isDraft: boolean): string | null {
  if (isDraft ? isValidTemplateFormat(template) : isValidTemplate(template)) return null
  return isDraft
    ? `template must be ${MAX_TEMPLATE_LENGTH} characters or fewer`
    : `template is required (1–${MAX_TEMPLATE_LENGTH} characters)`
}

function quoteUrlValidationError(quoteStatusUrl: unknown, isDraft: boolean): string | null {
  if (isDraft ? isValidQuoteUrlOrEmpty(quoteStatusUrl) : isValidQuoteUrl(quoteStatusUrl)) return null
  return 'quote_status_url must be a valid http(s) URL'
}

router.get('/posts', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json({ posts: getOnboardingPosts(instanceId) })
})

// Simple per-field checks shared by create and update. template and
// quote_status_url depend on draft state and post type, so they're checked
// separately.
const FIELD_CHECKS: Record<string, [check: (v: unknown) => boolean, error: string]> = {
  is_draft: [(v) => typeof v === 'boolean', 'is_draft must be a boolean'],
  post_type: [isValidPostType, 'post_type must be "status" or "quote"'],
  visibility: [isValidVisibility, 'visibility must be one of: public, unlisted, private, direct'],
  delay_minutes: [isValidDelay, `delay_minutes must be an integer between 0 and ${MAX_DELAY_MINUTES}`],
  enabled: [(v) => typeof v === 'boolean', 'enabled must be a boolean'],
  conditions: [isValidConditions, `conditions must be a list of up to ${MAX_CONDITIONS} valid checks`],
  condition_match: [isValidConditionMatch, 'condition_match must be "all" or "any"'],
  target_locale: [isValidTargetLocale, 'target_locale must be a valid locale tag (e.g. "en", "pt-BR") or null'],
  excluded_locales: [isValidExcludedLocales, `excluded_locales must be a list of up to ${MAX_EXCLUDED_LOCALES} valid locale tags`],
}

// Checked before template/quote_status_url, which depend on them; the rest after,
// so both routes report a bad template ahead of a bad later field.
const EARLY_FIELDS = ['is_draft', 'post_type']
const LATER_FIELDS = Object.keys(FIELD_CHECKS).filter((k) => !EARLY_FIELDS.includes(k))

// The first failing check among `keys` present in `body`, plus `required` ones even when absent.
function fieldChecksError(body: Record<string, unknown>, keys: string[], required: string[] = []): string | null {
  for (const key of keys) {
    const [check, error] = FIELD_CHECKS[key]
    if ((body[key] !== undefined || required.includes(key)) && !check(body[key])) return error
  }
  return null
}

router.post('/posts', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const body = req.body as Record<string, unknown>
  const {
    template, visibility, delay_minutes, enabled, post_type, quote_status_url, is_draft, conditions, condition_match,
    target_locale, excluded_locales,
  } = body

  if (getOnboardingPosts(instanceId).length >= MAX_POSTS_PER_INSTANCE) {
    res.status(400).json({ error: `You can have at most ${MAX_POSTS_PER_INSTANCE} onboarding posts` }); return
  }

  const earlyError = fieldChecksError(body, EARLY_FIELDS)
  if (earlyError) { res.status(400).json({ error: earlyError }); return }
  const isDraft = is_draft === true
  const postType: PostType = isValidPostType(post_type) ? post_type : 'status'

  // A quote post is a normal status that also embeds a reference, so
  // template is required either way and quote_status_url only for
  // quotes. A draft is exempt from both.
  const templateError = templateValidationError(template, isDraft)
  if (templateError) { res.status(400).json({ error: templateError }); return }
  let quoteUrlValue: string | null = null
  if (postType === 'quote') {
    const quoteUrlError = quoteUrlValidationError(quote_status_url, isDraft)
    if (quoteUrlError) { res.status(400).json({ error: quoteUrlError }); return }
    const trimmed = typeof quote_status_url === 'string' ? quote_status_url.trim() : ''
    quoteUrlValue = trimmed.length > 0 ? trimmed : null
  }
  const laterError = fieldChecksError(body, LATER_FIELDS, ['visibility', 'delay_minutes'])
  if (laterError) { res.status(400).json({ error: laterError }); return }

  const post = createOnboardingPost(instanceId, {
    template: (template as string).trim(),
    visibility: visibility as PostVisibility,
    delayMinutes: delay_minutes as number,
    enabled: enabled !== false,
    postType, quoteStatusUrl: quoteUrlValue, isDraft,
    conditions: (conditions as OnboardingCondition[] | undefined) ?? [],
    conditionMatch: (condition_match as ConditionMatch | undefined) ?? 'all',
    targetLocale: normalizeTargetLocale((target_locale as string | null | undefined) ?? null),
    excludedLocales: normalizeExcludedLocales((excluded_locales as string[] | undefined) ?? []),
  })
  recomputeScannerWriteIntent(instanceId)
  res.json({ post })
})

router.patch('/posts/:id', (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const existing = getOnboardingPost(id, instanceId)
  if (!existing) { res.status(404).json({ error: 'Post not found' }); return }

  const body = req.body as Record<string, unknown>
  const patch: Partial<{
    template: string; visibility: PostVisibility; delayMinutes: number; enabled: boolean
    postType: PostType; quoteStatusUrl: string | null; isDraft: boolean
    conditions: OnboardingCondition[]; conditionMatch: ConditionMatch
    targetLocale: string | null; excludedLocales: string[]
  }> = {}

  const earlyError = fieldChecksError(body, EARLY_FIELDS)
  if (earlyError) { res.status(400).json({ error: earlyError }); return }

  if ('is_draft' in body) patch.isDraft = body.is_draft as boolean
  const effectiveIsDraft = patch.isDraft ?? existing.is_draft

  if ('post_type' in body) patch.postType = body.post_type as PostType
  const effectivePostType: PostType = patch.postType ?? existing.post_type

  if ('template' in body) {
    const templateError = templateValidationError(body.template, effectiveIsDraft)
    if (templateError) { res.status(400).json({ error: templateError }); return }
    patch.template = (body.template as string).trim()
  }
  if (!effectiveIsDraft) {
    const templateError = templateValidationError(patch.template ?? existing.template, false)
    if (templateError) { res.status(400).json({ error: templateError }); return }
  }
  if ('quote_status_url' in body) {
    const quoteUrlError = quoteUrlValidationError(body.quote_status_url, effectiveIsDraft)
    if (quoteUrlError) { res.status(400).json({ error: quoteUrlError }); return }
    const trimmed = (body.quote_status_url as string).trim()
    patch.quoteStatusUrl = trimmed.length > 0 ? trimmed : null
  }
  // Switching to the quote type in this same request requires a valid URL to
  // already be present (either just supplied above, or already on the row),
  // unless this is a draft, which is allowed to stay incomplete.
  if (effectivePostType === 'quote' && !effectiveIsDraft) {
    const effectiveQuoteUrl = 'quoteStatusUrl' in patch ? patch.quoteStatusUrl : existing.quote_status_url
    const quoteUrlError = quoteUrlValidationError(effectiveQuoteUrl ?? '', false)
    if (quoteUrlError) { res.status(400).json({ error: quoteUrlError }); return }
  }

  const laterError = fieldChecksError(body, LATER_FIELDS)
  if (laterError) { res.status(400).json({ error: laterError }); return }

  if ('visibility' in body) patch.visibility = body.visibility as PostVisibility
  if ('delay_minutes' in body) patch.delayMinutes = body.delay_minutes as number
  if ('enabled' in body) patch.enabled = body.enabled as boolean
  if ('conditions' in body) patch.conditions = body.conditions as OnboardingCondition[]
  if ('condition_match' in body) patch.conditionMatch = body.condition_match as ConditionMatch
  if ('target_locale' in body) patch.targetLocale = normalizeTargetLocale(body.target_locale as string | null)
  if ('excluded_locales' in body) patch.excludedLocales = normalizeExcludedLocales(body.excluded_locales as string[])

  const post = updateOnboardingPost(id, instanceId, patch)
  if (!post) { res.status(404).json({ error: 'Post not found' }); return }
  recomputeScannerWriteIntent(instanceId)
  res.json({ post })
})

router.delete('/posts/:id', (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const ok = deleteOnboardingPost(id, instanceId)
  if (!ok) { res.status(404).json({ error: 'Post not found' }); return }
  recomputeScannerWriteIntent(instanceId)
  res.json({ ok: true })
})

// ─── Image attachment (either post type) ───────────────────────────────
// Uploaded bytes are stored in our own DB, not on Mastodon — attachments
// belong to a single status once used, so the tick re-uploads from this
// stored copy every send.

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES } })

// multer's own error would otherwise reach Express as an uncaught 500 —
// translate it into this router's usual 400 JSON shape.
function handleImageUpload(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ error: `Image must be ${MAX_IMAGE_BYTES / (1024 * 1024)}MB or smaller` })
        return
      }
      res.status(400).json({ error: 'Failed to process image upload' })
      return
    }
    next()
  })
}

function isValidAltText(v: unknown): v is string {
  return typeof v === 'string' && v.length <= MAX_ALT_TEXT_LENGTH
}

// A `file` field replaces the image (and sets/clears alt_text in the same
// request); `alt_text` alone just re-describes the existing image.
router.post('/posts/:id/media', handleImageUpload, (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id

  // Undefined when the request has no body at all.
  const body = (req.body ?? {}) as Record<string, unknown>
  // Distinguish "no alt_text field" from "explicitly sent empty" — the
  // latter clears an existing description on a no-file request.
  const altTextProvided = 'alt_text' in body
  const rawAltText = body.alt_text
  if (rawAltText !== undefined && !isValidAltText(rawAltText)) {
    res.status(400).json({ error: `alt_text must be ${MAX_ALT_TEXT_LENGTH} characters or fewer` }); return
  }
  const altText = typeof rawAltText === 'string' && rawAltText.trim().length > 0 ? rawAltText.trim() : null

  if (!req.file) {
    if (!altTextProvided) { res.status(400).json({ error: 'Provide an image file or alt_text' }); return }
    const ok = updateOnboardingPostMediaAltText(id, instanceId, altText)
    if (!ok) { res.status(404).json({ error: 'Post not found, or has no image to describe' }); return }
    res.json({ post: getOnboardingPost(id, instanceId) })
    return
  }

  if (!ALLOWED_IMAGE_MIME_TYPES.has(req.file.mimetype)) {
    res.status(400).json({ error: 'Image must be JPEG, PNG, GIF, or WebP' }); return
  }
  if (!getOnboardingPost(id, instanceId)) { res.status(404).json({ error: 'Post not found' }); return }
  setOnboardingPostMedia(id, instanceId, { data: req.file.buffer, mime: req.file.mimetype, altText })
  res.json({ post: getOnboardingPost(id, instanceId) })
})

router.delete('/posts/:id/media', (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const ok = clearOnboardingPostMedia(id, instanceId)
  if (!ok) { res.status(404).json({ error: 'Post not found' }); return }
  res.json({ post: getOnboardingPost(id, instanceId) })
})

// Serves the raw image bytes for the client's <img> preview. Session-gated
// like every route here; browsers send the cookie for a same-origin <img src>.
router.get('/posts/:id/media', (req: Request, res: Response) => {
  const id = validId(req.params.id)  // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id  // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss
  const media = getOnboardingPostMedia(id, instanceId)
  if (!media) { res.status(404).end(); return }
  res.setHeader('Content-Type', media.mime)
  res.setHeader('Cache-Control', 'private, max-age=60')
  res.send(media.data)  // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
})

// GET /api/onboarding/config — master on/off switch + which stored token
// will send, mirroring GET /api/scanner/token plus `enabled`. Shared by
// GET and POST /config so the shapes can't drift.
async function buildConfigResponse(instanceId: string) {
  const config = await getOnboardingConfig(instanceId)
  const current = await getOnboardingToken(instanceId)
  const available = getTokensForInstance(instanceId)
  return {
    enabled: config.enabled,
    current_token_id: current?.id ?? null,
    preferred_token_id: config.preferred_token_id,
    chosen_username: tokenUsername(instanceId, config.preferred_token_id),
    chosen_state: chosenState(config.preferred_token_id, current !== null),
    // The instance's Ephemeral mode: nothing sends unattended, only POST /onboarding/send.
    instance_ephemeral: isEphemeralInstance(instanceId),
    username: current?.username ?? null,
    available,
    releases_on_switch: releasedOnSwitch(instanceId, current?.id ?? null, 'onboarding_config'),
    last_send_warning: imagePostsHeldBackWarning(current, getEnabledOnboardingPosts(instanceId)) ?? config.last_send_warning,
    last_budget_warning: config.last_budget_warning,
    quiet_hours_start: config.quiet_hours_start,
    quiet_hours_end: config.quiet_hours_end,
    quiet_hours_tz: config.quiet_hours_tz,
    max_posts_per_hour: config.max_posts_per_hour,
  }
}

router.get('/config', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  res.json(await buildConfigResponse(instanceId))
})

// With no sending account chosen yet, onboarding sends as whoever switches
// it on or sends a test.
async function adoptOnboardingAccount(req: Request): Promise<void> {
  const { instance, token } = req.session!
  if ((await getOnboardingConfig(instance.id)).preferred_token_id !== null || !isUsableToken(instance.id, token.id)) return
  await setOnboardingPreferredToken(instance.id, token.id)
  broadcastState(instance.id)
}

// POST /api/onboarding/config — toggle the master switch and/or pick a
// sending account (token_id: null, none, also switches it off). Neither
// requires write:statuses up front; the tick simply can't post until a
// write-capable token is selected.
router.post('/config', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { enabled, token_id } = req.body as { enabled?: unknown; token_id?: unknown }

  if (enabled !== undefined && typeof enabled !== 'boolean') { res.status(400).json({ error: 'enabled must be a boolean' }); return }
  if (token_id !== undefined && token_id !== null && (typeof token_id !== 'string' || !isUsableToken(instanceId, token_id))) {
    res.status(400).json({ error: 'token_id must be one of this instance\'s signed-in accounts, or null' }); return
  }
  if (token_id !== undefined) {
    const previous = await setOnboardingPreferredToken(instanceId, token_id)
    releaseReplacedToken(instanceId, previous, token_id)
    // Picking a different account invalidates any stale write-scope
    // warning; the next tick reports fresh evidence either way.
    await setOnboardingLastSendWarning(instanceId, null)
  }
  if (token_id === null) await setOnboardingEnabled(instanceId, false)
  else if (enabled !== undefined) {
    if (enabled) await adoptOnboardingAccount(req)
    await setOnboardingEnabled(instanceId, enabled)
  }
  recomputeScannerWriteIntent(instanceId)

  // Both `enabled` and the token pin feed isTokenInUseByAnyFeature —
  // broadcast so every open dashboard tab's Sign-out indicator updates,
  // not just the one that made the change.
  if (enabled !== undefined || token_id !== undefined) {
    broadcastState(instanceId)
  }

  res.json(await buildConfigResponse(instanceId))
})

const isHour = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23

// POST /api/onboarding/send-controls: quiet-hours window and hourly
// pacing cap. Quiet hours are all-or-nothing (both start/end or both
// null). max_posts_per_hour: positive integer, or null/0 for unlimited.
router.post('/send-controls', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { quiet_hours_start: qs, quiet_hours_end: qe, quiet_hours_tz: qtz, max_posts_per_hour: cap } =
    req.body as { quiet_hours_start?: unknown; quiet_hours_end?: unknown; quiet_hours_tz?: unknown; max_posts_per_hour?: unknown }

  const quietDisabled = (qs === null || qs === undefined) && (qe === null || qe === undefined)
  let quietHoursStart: number | null = null
  let quietHoursEnd: number | null = null
  if (!quietDisabled) {
    if (!isHour(qs) || !isHour(qe)) { res.status(400).json({ error: 'quiet_hours_start and quiet_hours_end must both be integers 0-23, or both null' }); return }
    if (qs === qe) { res.status(400).json({ error: 'quiet hours start and end cannot be the same hour' }); return }
    quietHoursStart = qs
    quietHoursEnd = qe
  }

  let quietHoursTz: string | null = null
  if (qtz !== null && qtz !== undefined && qtz !== '') {
    if (typeof qtz !== 'string' || qtz.length > 64) { res.status(400).json({ error: 'quiet_hours_tz must be a string' }); return }
    try { new Intl.DateTimeFormat('en-US', { timeZone: qtz }) } catch { res.status(400).json({ error: 'quiet_hours_tz is not a valid time zone' }); return }
    quietHoursTz = qtz
  }

  // null/absent = "use the default"; 0 = explicit unlimited; positive = a cap.
  let maxPostsPerHour: number | null = null
  if (cap !== null && cap !== undefined) {
    if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 0 || cap > 100000) { res.status(400).json({ error: 'max_posts_per_hour must be a non-negative integer' }); return }
    maxPostsPerHour = cap
  }

  await setOnboardingSendControls(instanceId, { quietHoursStart, quietHoursEnd, quietHoursTz, maxPostsPerHour })
  res.json(await buildConfigResponse(instanceId))
})

export type QueueEntryStatus = 'no_posts' | 'done' | 'due' | 'waiting'

export interface QueueEntryProgress {
  total_posts: number
  sent_count: number
  status: QueueEntryStatus
  // Meaningful only for 'due'/'waiting'; null for 'no_posts'/'done'.
  next_due_at: number | null
}

// A queue row lingers until GC regardless of whether its account already
// received everything due — "pending" alone doesn't distinguish those
// states. Computed purely from this DB (no live Mastodon call), so a
// 'due' entry may still be blocked on something invisible here (an unmet
// condition, wrong language, no write-capable token).
//
// confirmedKeys must come from getConfirmedSendKeysForInstance
// (status_id set), not getClaimedSendKeysForInstance — an in-flight claim
// hasn't actually gone out yet.
function computeQueueProgress(
  entry: { account_id: string; discovered_at: number; confirmed_at: number | null },
  posts: { id: number; delay_minutes: number }[],
  confirmedKeys: Set<string>,
  nowSeconds: number
): QueueEntryProgress {
  if (posts.length === 0) return { total_posts: 0, sent_count: 0, status: 'no_posts', next_due_at: null }

  const unclaimed = posts.filter((p) => !confirmedKeys.has(`${p.id}:${entry.account_id}`))
  const sentCount = posts.length - unclaimed.length
  if (unclaimed.length === 0) return { total_posts: posts.length, sent_count: sentCount, status: 'done', next_due_at: null }

  // Same anchor the send tick uses: max(discovered_at, confirmed_at), so
  // the reported time matches when a post will actually fire.
  // discovered_at is the best estimate until confirmed_at is observed.
  const anchor = Math.max(entry.discovered_at, entry.confirmed_at ?? entry.discovered_at)
  const nextDueAt = Math.min(...unclaimed.map((p) => anchor + p.delay_minutes * 60))
  return {
    total_posts: posts.length, sent_count: sentCount,
    status: nextDueAt <= nowSeconds ? 'due' : 'waiting',
    next_due_at: nextDueAt,
  }
}

// GET /api/onboarding/queue?limit=&offset=: signups discovered so far that
// haven't aged out or been auto-removed on completion, each annotated
// with its send progress. Paginated independently of GET /sends since
// this table is far more volatile.
router.get('/queue', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const limit = Math.min(Math.max(1, parseInt(req.query.limit as string, 10) || 50), 100)
  const offset = Math.max(0, parseInt(req.query.offset as string, 10) || 0)
  const { entries, total } = getSignupQueueForInstancePaginated(instanceId, limit, offset)
  const posts = getEnabledOnboardingPosts(instanceId)
  const confirmedKeys = getConfirmedSendKeysForInstance(instanceId)
  const now = nowUnix()
  res.json({
    entries: entries.map((entry) => ({ ...entry, ...computeQueueProgress(entry, posts, confirmedKeys, now) })),
    total,
  })
})

// DELETE /api/onboarding/queue/:id: manually dismiss a signup (e.g. an
// obvious spam account) rather than waiting on the age-based GC sweep.
router.delete('/queue/:id', (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const ok = deleteSignupQueueEntry(id, instanceId)
  if (!ok) { res.status(404).json({ error: 'Signup not found' }); return }
  res.json({ ok: true })
})

// POST /api/onboarding/queue/bulk-delete { ids: number[] } — dismiss many
// signups at once. Silently ignores ids not belonging to this instance;
// returns how many were removed.
router.post('/queue/bulk-delete', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const { ids } = req.body as { ids?: unknown }
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 1000 || ids.some((i) => !Number.isInteger(i) || (i as number) <= 0)) {
    res.status(400).json({ error: 'ids must be a non-empty array (max 1000) of positive integers' }); return
  }
  let removed = 0
  for (const id of ids as number[]) if (deleteSignupQueueEntry(id, instanceId)) removed++
  res.json({ ok: true, removed })
})

// Maps an onboardAccountNow failure message to the right HTTP status:
// rate-limit (429), gone account (404), permission (403), or conflict (409).
export function statusForOnboardNowError(error: string | null | undefined): number {
  if (!error) return 409
  if (error.includes('permission')) return 403
  if (error.includes('Rate limited')) return 429
  if (error.includes('no longer exists') || error.includes('Instance not found')) return 404
  return 409
}

// POST /api/onboarding/queue/:id/onboard-now { force?: boolean }: sends
// this account's eligible posts immediately. force=true also re-sends
// posts already gone out.
router.post('/queue/:id/onboard-now', async (req: Request, res: Response) => {
  const id = validId(req.params.id)
  if (!id) { res.status(400).json({ error: 'Invalid id' }); return }
  const instanceId = req.session!.instance.id
  const entry = getSignupQueueEntryById(id, instanceId)
  if (!entry) { res.status(404).json({ error: 'Signup not found' }); return }
  const force = (req.body as { force?: unknown })?.force === true

  await adoptOnboardingAccount(req)
  const result = await onboardAccountNow(instanceId, entry.account_id, { force })
  if (!result.ok) {
    res.status(statusForOnboardNowError(result.error)).json({ error: result.error, sent: result.sent }); return
  }
  res.json({ ok: true, sent: result.sent, skip_reason: result.skipReason })
})

// POST /api/onboarding/test-send { template, post_type?, quote_status_url? }
// — sends one rendered copy as a DM to the requesting admin, so they can
// preview it before enabling for real signups. Media isn't included.
router.post('/test-send', async (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const adminUsername = req.session!.token.username
  const instanceUrl = req.session!.instance.instance_url
  await adoptOnboardingAccount(req)
  const token = await getOnboardingToken(instanceId)
  if (!token) { res.status(400).json({ error: 'No sending account is configured.' }); return }
  if (!adminUsername) { res.status(400).json({ error: 'Could not determine your account to send the test to.' }); return }

  const { template, post_type, quote_status_url } = req.body as { template?: unknown; post_type?: unknown; quote_status_url?: unknown }
  if (!isValidTemplate(template)) { res.status(400).json({ error: 'template must be non-empty and within the length limit' }); return }

  const rendered = (template as string).replace(/\{\{username\}\}/g, adminUsername)
  // Force a DM so the test never leaks publicly regardless of visibility.
  const text = `@${adminUsername} [Onboarding test]\n\n${rendered}`
  try {
    let quotedStatusId: string | undefined
    if (post_type === 'quote' && typeof quote_status_url === 'string' && quote_status_url) {
      quotedStatusId = (await resolveStatusIdFromUrl(instanceUrl, token.access_token, quote_status_url)) ?? undefined
    }
    const result = await postStatus(instanceUrl, token.access_token, text, 'direct', `onboarding-test-${Date.now()}`, [], quotedStatusId)
    res.json({ ok: true, url: result.url })
  } catch (err) {
    if (err instanceof RateLimitError) { res.status(429).json({ error: 'Rate limited; try again shortly.' }); return }
    const status = err instanceof MastodonHttpError ? err.status : null
    if (status === 403) { res.status(403).json({ error: 'The sending account lacks permission to post statuses. Grant write access or pick a different account.' }); return }
    console.error(`[onboarding:${instanceId}] test-send failed:`, err)
    res.status(502).json({ error: 'Failed to send the test post.' }); return
  }
})

// GET /api/onboarding/sends?limit=&offset=: history of posts actually sent,
// mirroring GET /api/scanner/actions's pagination shape.
router.get('/sends', (req: Request, res: Response) => {
  const instanceId = req.session!.instance.id
  const limit = Math.min(Math.max(1, parseInt(req.query.limit as string, 10) || 50), 100)
  const offset = Math.max(0, parseInt(req.query.offset as string, 10) || 0)
  const username = typeof req.query.username === 'string' ? req.query.username : undefined
  res.json(getOnboardingSendHistory(instanceId, limit, offset, username))
})

export default router
