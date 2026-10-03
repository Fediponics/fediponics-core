import * as Sentry from '@sentry/node'
import { getInstanceById, type Instance } from './db/index.js'
import {
  getIftasSubscribedInstanceIds, getIftasSubscriptions, getPendingIftasActionForDomain, getLatestAppliedIftasActionForDomain,
  createIftasDomainAction, mergeIftasPendingAction, resolveIftasDomainAction, getActiveIftasEntries, getDomainsWithResolvedAction,
  getDomainsWithPendingNewOnly, isDomainStillActiveOnOtherSubscribedList, recordIftasActionError, shouldNotifyIftasSyncError,
  markIftasSyncErrorNotified, getIftasEffectiveToken, recordIftasRateLimitPause, clearIftasRateLimitPause, flagIftasActionConflict,
  getIftasDomainActionsCountForInstance, getIftasEntry,
  addPendingIftasRetractions, getPendingIftasRetractionInstanceIds, getPendingIftasRetractionDomains, clearPendingIftasRetractions,
  type IftasListEntry,
} from './db/iftas.js'
import { mastodonFetch, mastodonRequest, getRateLimitForToken, RateLimitError, MastodonHttpError } from './scanner-mastodon.js'
import { notify } from './notifications/index.js'
import { tokenHasScope } from '../shared/scope.js'
import { broadcastConfig } from './scanner-sse.js'
import { isBlockableDomain } from './iftas-csv.js'

// Pushed over the same per-instance SSE connection the scanner already uses
// (Dashboard.tsx and IftasDenylistsTab.tsx both listen for this _type on the
// existing /api/scanner/stream), so the queue badges update live instead of
// only on the next poll or page load. Sends the current total rather than a
// delta: cheap (one indexed COUNT query) and avoids the receiving end ever
// drifting out of sync with the DB.
export function broadcastIftasPendingCount(instanceId: string): void {
  broadcastConfig(instanceId, { _type: 'iftas_pending_count' as const, count: getIftasDomainActionsCountForInstance(instanceId, 'pending') })
}

const MAX_DOMAIN_LIST_PAGES = 20

// Mastodon throttles each OAuth token to 300 admin/API requests per 5
// minutes (config/initializers/rack_attack.rb: throttle_per_token_api): the
// binding limit, since it's tighter than the 1,500/5min per-account one and
// we use a single token per instance (see getIftasEffectiveToken: IFTAS has
// its own pinned token, independent of the bot scanner's, but an admin who
// hasn't separated them shares this budget with whatever else uses that same
// token: the scanner, or their own interactive session). A big IFTAS run
// (bulk auto-apply, or a backfill against an instance with many existing
// blocks) must leave headroom rather than spend the whole budget itself.
// getRateLimitForToken reads the same X-RateLimit-* headers
// scanner-mastodon.ts already captures from every response.
const RATE_LIMIT_SAFETY_MARGIN = 20

function hasRateLimitHeadroom(accessToken: string): boolean {
  const info = getRateLimitForToken(accessToken)
  return !info || info.remaining > RATE_LIMIT_SAFETY_MARGIN
}

interface LiveDomainBlock {
  id: string
  severity: string
  public_comment: string | null
}

interface LiveDomainState {
  blocksByDomain: Map<string, LiveDomainBlock>
  allowedDomains: Set<string>
}

async function fetchAllPages(instanceUrl: string, accessToken: string, path: string): Promise<unknown[]> {
  const all: unknown[] = []
  let next: string | null = path
  for (let page = 0; page < MAX_DOMAIN_LIST_PAGES && next; page++) {
    const { data, next: nextUrl } = await mastodonFetch(instanceUrl, accessToken, next)
    if (Array.isArray(data)) all.push(...data)
    next = nextUrl
  }
  return all
}

async function fetchLiveDomainState(instanceUrl: string, accessToken: string): Promise<LiveDomainState> {
  const [blocks, allows] = await Promise.all([
    fetchAllPages(instanceUrl, accessToken, '/api/v1/admin/domain_blocks?limit=200'),
    fetchAllPages(instanceUrl, accessToken, '/api/v1/admin/domain_allows?limit=200'),
  ])
  const blocksByDomain = new Map<string, LiveDomainBlock>()
  for (const b of blocks as Array<{ id: string; domain: string; severity: string; public_comment: string | null }>) {
    blocksByDomain.set(b.domain.toLowerCase(), { id: b.id, severity: b.severity, public_comment: b.public_comment ?? null })
  }
  const allowedDomains = new Set((allows as Array<{ domain: string }>).map((a) => a.domain.toLowerCase()))
  return { blocksByDomain, allowedDomains }
}

const SEVERITY_RANK: Record<string, number> = { noop: 0, silence: 1, suspend: 2 }
function severityRank(severity: string): number {
  return SEVERITY_RANK[severity] ?? 0
}

// Sentry sees every failed fetchLiveDomainState call, but that's internal:
// the affected instance's admin sees nothing (the UI still says "enabled",
// the queue just quietly stops growing). This tells them directly, via
// whatever notification channels they've already configured, at most once a
// day per instance regardless of how many lists or ticks hit the same outage.
function notifyIftasSyncError(instanceId: string, instanceUrl: string, listId: string, err: unknown): void {
  if (!shouldNotifyIftasSyncError(instanceId)) return
  notify({ kind: 'iftas_sync_error', instanceId, instanceUrl, listId, message: err instanceof Error ? err.message : String(err) })
  markIftasSyncErrorNotified(instanceId)
}

interface InstanceTokenContext {
  instance: Instance
  accessToken: string
  canWrite: boolean
}

interface InstanceSyncContext extends InstanceTokenContext {
  live: LiveDomainState
}

// Looks up the instance/token only — no network call. Split out from
// getSyncContext so syncIftasListForInstance can skip the expensive live-state
// fetch below for a batch that doesn't need it, while still resolving the
// token needed to actually apply a merge-triggered auto-apply.
async function getInstanceTokenContext(instanceId: string, listId: string): Promise<InstanceTokenContext | null> {
  const instance = getInstanceById(instanceId)
  if (!instance) return null // deleted instance: nothing left to notify

  const token = getIftasEffectiveToken(instanceId)
  if (!token) {
    // Distinct from the fetch-failure branch in getSyncContext below, but the
    // same admin-facing gap: without this, an instance that revoked/deleted
    // every Mastodon token while its IFTAS subscription stayed enabled would
    // sit silently stuck forever, still showing "enabled" with no alert ever sent.
    notifyIftasSyncError(instanceId, instance.instance_url, listId, new Error('No usable Mastodon token available for IFTAS sync'))
    return null
  }

  return { instance, accessToken: token.access_token, canWrite: tokenHasScope(token.scope, 'admin:write') }
}

// Extends getInstanceTokenContext with a live domain-state fetch: shared by
// new-entry reconciliation and retraction processing so a run that needs
// both (see syncAndRetractIftasList) doesn't fetch the same ~8,000 records
// twice. Returns null (after notifying, on a fetch failure) for anything
// that can't proceed: a deleted instance, no usable token, or a broken
// connection to it.
async function getSyncContext(instanceId: string, listId: string): Promise<InstanceSyncContext | null> {
  const base = await getInstanceTokenContext(instanceId, listId)
  if (!base) return null

  try {
    const live = await fetchLiveDomainState(base.instance.instance_url, base.accessToken)
    return { ...base, live }
  } catch (err) {
    console.error(`[iftas:${instanceId}] Failed to fetch live domain state:`, err)
    Sentry.captureException(err)
    notifyIftasSyncError(instanceId, base.instance.instance_url, listId, err)
    return null
  }
}

// For every instance subscribed to `listId`, decide what to do with each
// domain on the list that this instance hasn't already resolved: skip if
// already sufficiently blocked, flag a conflict if it's allowed or only
// partially blocked, merge into an existing pending suggestion if another
// subscribed list already queued this domain, otherwise auto-apply (if the
// subscription has auto_apply on) or queue for review.
//
// Deliberately unconditional: it does NOT take the refresh's `added` diff
// and skip when it's empty. A domain a previous run had to leave behind
// (rate-limit pause, see processEntriesForInstance) is already in the cache,
// so it will never show up as "added" again on a later refresh; gating on
// that diff would silently strand it. Called once per list per actual
// refresh (see iftas-tick.ts), so the cost is a bounded, once-a-day
// reconciliation pass per subscribed instance, not a per-tick one.
export async function applyNewIftasEntries(listId: string): Promise<void> {
  // Hoisted once: every subscribed instance reconciles against the exact
  // same list content, so fetching it per instance (N identical full-table
  // scans instead of one) was pure waste — syncAndRetractIftasList already
  // did this, this just brings applyNewIftasEntries in line with it.
  const entries = getActiveIftasEntries(listId)
  if (entries.length === 0) return
  for (const instanceId of getIftasSubscribedInstanceIds(listId)) {
    await syncIftasListForInstance(instanceId, listId, entries)
  }
}

// Runs a single instance's already-active, not-yet-resolved entries for a
// list through the same logic as a normal refresh. Used both for a freshly
// turned-on subscription (without this, a first-time subscriber to an
// established list would see nothing until the list next changes) and to
// resume a run a previous rate-limit pause left unfinished.
export async function backfillIftasSubscription(instanceId: string, listId: string): Promise<void> {
  await syncIftasListForInstance(instanceId, listId)
}

async function syncIftasListForInstance(instanceId: string, listId: string, activeEntries?: IftasListEntry[]): Promise<void> {
  const entries = activeEntries ?? getActiveIftasEntries(listId)
  if (entries.length === 0) return
  const resolved = getDomainsWithResolvedAction(instanceId, entries.map((e) => e.domain))
  const unresolved = entries.filter((e) => !resolved.has(e.domain))
  if (unresolved.length === 0) return

  // An unresolved entry needs Mastodon's live domain-block/allow state only
  // if it's genuinely untouched or carries a pending *retraction* (both fall
  // through to that check in applyOneNewEntry) — a pending 'new' suggestion
  // just gets its local metadata merged and, if now eligible, applied. If
  // every unresolved entry in this batch is one of those merge candidates,
  // skip the ~8,000-record live-state fetch entirely: this is what makes a
  // review queue that simply has items sitting in it (the common steady
  // state) not force a full live fetch on every 30-minute tick forever.
  const pendingNewOnly = getDomainsWithPendingNewOnly(instanceId, unresolved.map((e) => e.domain))
  const needsLiveState = unresolved.some((e) => !pendingNewOnly.has(e.domain))

  if (!needsLiveState) {
    const tokenCtx = await getInstanceTokenContext(instanceId, listId)
    if (!tokenCtx) return
    await processEntriesForInstance(instanceId, listId, unresolved, tokenCtx.instance, tokenCtx.accessToken, tokenCtx.canWrite, null)
    return
  }

  const ctx = await getSyncContext(instanceId, listId)
  if (!ctx) return
  clearIftasRateLimitPause(instanceId)
  await processEntriesForInstance(instanceId, listId, unresolved, ctx.instance, ctx.accessToken, ctx.canWrite, ctx.live)
}

// `live` is null exactly when the caller (syncIftasListForInstance) already
// determined every entry only needs a local merge — see applyOneNewEntry,
// which asserts non-null the moment it actually needs to read it.
async function processEntriesForInstance(
  instanceId: string, listId: string, entries: IftasListEntry[],
  instance: Instance, accessToken: string, canWrite: boolean, live: LiveDomainState | null,
): Promise<void> {
  // Looked up once per call, not per entry: instanceId is fixed for the
  // whole loop, so a domain on N subscribed lists no longer costs N
  // redundant getIftasSubscriptions queries just to check auto_apply.
  // Filtered to enabled subscriptions only: getIftasSubscriptions returns
  // every row regardless of enabled state, and a disabled list's stale
  // auto_apply flag must not still count toward auto-applying a merge.
  const autoApplyByList = new Map(getIftasSubscriptions(instanceId).filter((s) => s.enabled).map((s) => [s.list_id, s.auto_apply]))

  // The token can read live domain state without admin:write (which is
  // enough to keep queueing suggestions for manual review), but must not be
  // trusted to apply one: fail closed rather than let applyOneNewEntry's POST
  // hit Mastodon's own 403. Surfaced once per run, only if it would actually
  // have mattered, so an instance that never turned auto_apply on doesn't
  // get a spurious warning about a capability it isn't using.
  if (!canWrite && [...autoApplyByList.values()].some(Boolean)) {
    notifyIftasSyncError(instanceId, instance.instance_url, listId, new Error('Mastodon token lacks admin:write permission; auto-apply suggestions will stay queued for manual review'))
  }

  for (const entry of entries) {
    if (!hasRateLimitHeadroom(accessToken)) {
      console.warn(`[iftas:${instanceId}] Pausing: low on Mastodon API rate-limit headroom; remaining entries stay queued for the next run.`)
      recordIftasRateLimitPause(instanceId)
      break
    }
    try {
      await applyOneNewEntry(instanceId, instance.instance_url, accessToken, canWrite, listId, entry, live, autoApplyByList)
    } catch (err) {
      if (err instanceof RateLimitError) {
        console.warn(`[iftas:${instanceId}] Rate limited by Mastodon; remaining entries stay queued for the next run.`)
        recordIftasRateLimitPause(instanceId)
        break
      }
      // A 403 here means the token lacks admin:write (or was just
      // downgraded): not a per-domain problem, so retrying it on every
      // remaining entry would just produce one Sentry capture per domain
      // instead of the single clean signal a broken token deserves.
      if (err instanceof MastodonHttpError && err.status === 403) {
        console.warn(`[iftas:${instanceId}] Insufficient token permissions; stopping this run instead of retrying every remaining entry.`)
        notifyIftasSyncError(instanceId, instance.instance_url, listId, err)
        break
      }
      console.error(`[iftas:${instanceId}] Failed to process entry ${entry.domain}:`, err)
      Sentry.captureException(err)
    }
  }

  broadcastIftasPendingCount(instanceId)
}

async function applyOneNewEntry(
  instanceId: string, instanceUrl: string, accessToken: string, canWrite: boolean,
  listId: string, entry: IftasListEntry, live: LiveDomainState | null,
  autoApplyByList: Map<string, boolean>,
): Promise<void> {
  const domain = entry.domain
  // Rows cached before parse-time validation, or one naming this very server
  // (or a parent of it), never reach Mastodon.
  const ownHost = new URL(instanceUrl).hostname
  if (!isBlockableDomain(domain) || ownHost === domain || ownHost.endsWith(`.${domain}`)) return

  const pending = getPendingIftasActionForDomain(instanceId, domain)
  if (pending && pending.kind === 'new') {
    const listIds = pending.list_ids.includes(listId) ? pending.list_ids : [...pending.list_ids, listId]
    const upgrade = severityRank(entry.severity) > severityRank(pending.suggested_severity ?? 'noop')
    const suggestedSeverity = upgrade ? entry.severity : pending.suggested_severity
    const suggestedPublicComment = upgrade ? entry.public_comment : pending.suggested_public_comment
    mergeIftasPendingAction(instanceId, pending.id, listIds, suggestedSeverity, suggestedPublicComment)

    // A plain queued suggestion (never one with a conflict_note: an
    // existing manual block or allow always wins over automation,
    // regardless of auto_apply) becomes eligible for auto-apply the moment
    // any of its source lists has auto_apply on. This is what makes turning
    // auto_apply on for a list retroactively apply its existing backlog,
    // not just domains added after the flip.
    if (canWrite && !pending.conflict_note && listIds.some((id) => autoApplyByList.get(id) ?? false)) {
      await applyBlock(instanceId, instanceUrl, accessToken, pending.id, domain, suggestedSeverity ?? entry.severity, entry)
    }
    return
  }

  if (pending && pending.kind === 'retraction') {
    // The domain reappeared on the list before the retraction suggestion was
    // reviewed. The underlying block was never actually removed (that only
    // happens on explicit approval), so the retraction is now moot: dismiss
    // it and fall through to the normal new-entry flow below, which will see
    // the still-live block via `live` and treat it like any other match
    // instead of leaving two pending actions open for the same domain (see
    // the one-pending-action-per-domain invariant on getPendingIftasActionForDomain).
    // Preserve the block id a subsequent approved "Remove Block" click would
    // need: resolveIftasDomainAction always overwrites this column, so
    // omitting it here would silently null out data set at creation time.
    resolveIftasDomainAction(instanceId, pending.id, { status: 'dismissed', resolvedBy: null, mastodonBlockId: pending.mastodon_block_id })
  }

  // Reachable only for a genuinely untouched domain or a just-dismissed
  // stale retraction — syncIftasListForInstance guarantees `live` is
  // populated whenever a batch contains either (see getDomainsWithPendingNewOnly).
  // Fail loud rather than silently mis-process a domain if that invariant
  // is ever violated by a future change.
  if (!live) throw new Error(`[iftas:${instanceId}] live domain state required to process ${domain} but was not fetched`)

  if (live.allowedDomains.has(domain)) {
    createIftasDomainAction({
      instanceId, listIds: [listId], domain, kind: 'new',
      suggestedSeverity: entry.severity, suggestedPublicComment: entry.public_comment,
      conflictNote: 'This domain is explicitly allowed on this instance.',
      rejectMedia: entry.reject_media, rejectReports: entry.reject_reports, obfuscate: entry.obfuscate,
    })
    return
  }

  const existingBlock = live.blocksByDomain.get(domain)
  if (existingBlock && severityRank(existingBlock.severity) >= severityRank(entry.severity)) {
    // Already sufficiently covered by a manual (or earlier) block: nothing to do.
    return
  }

  if (existingBlock) {
    createIftasDomainAction({
      instanceId, listIds: [listId], domain, kind: 'new',
      suggestedSeverity: entry.severity, suggestedPublicComment: entry.public_comment,
      conflictNote: `Already blocked at "${existingBlock.severity}" (this list recommends upgrading to "${entry.severity}").`,
      rejectMedia: entry.reject_media, rejectReports: entry.reject_reports, obfuscate: entry.obfuscate,
    })
    return
  }

  // A token that can't write still queues the suggestion for manual review;
  // it just can't be the thing that auto-applies it (see the run-level
  // notifyIftasSyncError in processEntriesForInstance).
  const autoApply = canWrite && (autoApplyByList.get(listId) ?? false)

  if (!autoApply) {
    createIftasDomainAction({
      instanceId, listIds: [listId], domain, kind: 'new',
      suggestedSeverity: entry.severity, suggestedPublicComment: entry.public_comment,
      rejectMedia: entry.reject_media, rejectReports: entry.reject_reports, obfuscate: entry.obfuscate,
    })
    return
  }

  const action = createIftasDomainAction({
    instanceId, listIds: [listId], domain, kind: 'new',
    suggestedSeverity: entry.severity, suggestedPublicComment: entry.public_comment,
    rejectMedia: entry.reject_media, rejectReports: entry.reject_reports, obfuscate: entry.obfuscate,
  })
  await applyBlock(instanceId, instanceUrl, accessToken, action.id, domain, entry.severity, entry)
}

async function applyBlock(
  instanceId: string, instanceUrl: string, accessToken: string,
  actionId: string, domain: string, severity: string, entry: IftasListEntry,
): Promise<void> {
  try {
    const result = await mastodonRequest(instanceUrl, accessToken, '/api/v1/admin/domain_blocks', 'POST', {
      domain, severity, reject_media: entry.reject_media, reject_reports: entry.reject_reports,
      public_comment: entry.public_comment ?? undefined, obfuscate: entry.obfuscate,
    }) as { id: string }
    resolveIftasDomainAction(instanceId, actionId, {
      status: 'applied', resolvedBy: null, mastodonBlockId: result.id,
      appliedSeverity: severity, appliedPublicComment: entry.public_comment,
    })
  } catch (err) {
    // Mastodon rejects a duplicate domain_blocks POST with 422 rather than
    // treating it as a no-op: which happens for real if a previous run's
    // POST actually succeeded but the process died (e.g. a deploy restart)
    // before resolveIftasDomainAction recorded that locally. Without this,
    // that action would stay 'pending' forever, retried and 422'd on every
    // future tick. The 422 body carries the existing block's own data
    // (REST::Admin::ExistingDomainBlockErrorSerializer), so adopt it as the
    // resolution instead of erroring.
    if (await tryRecoverDuplicateBlock(instanceId, actionId, null, err, severity)) return
    // A rate-limit pause isn't a problem with this specific domain: leave
    // last_error alone so the review queue doesn't show a stale, misleading
    // reason once the pause naturally clears on the next run.
    if (!(err instanceof RateLimitError)) {
      recordIftasActionError(instanceId, actionId, err instanceof Error ? err.message : String(err))
    }
    throw err
  }
}

function parseExistingDomainBlock(body: string): { id: string; severity: string; public_comment: string | null } | null {
  try {
    const parsed = JSON.parse(body) as { existing_domain_block?: { id?: string; severity?: string; public_comment?: string | null } }
    const block = parsed.existing_domain_block
    if (!block?.id || !block.severity) return null
    return { id: block.id, severity: block.severity, public_comment: block.public_comment ?? null }
  } catch {
    return null
  }
}

// Passed to tryRecoverDuplicateBlock only by the interactive "Approve &
// Block" route — never by the background sync's applyBlock — so a
// weaker-than-suggested existing block can actually be upgraded, but only
// when a human just explicitly clicked Approve on that exact suggestion.
export interface DuplicateBlockUpgradeContext {
  instanceUrl: string
  accessToken: string
  rejectMedia: boolean
  rejectReports: boolean
  publicComment: string | null
  obfuscate: boolean
}

// Shared by the background sync's applyBlock and the manual "Approve &
// Block" route: Mastodon rejects a duplicate domain_blocks POST with 422
// rather than treating it as a no-op (its body carries the existing block's
// own data via REST::Admin::ExistingDomainBlockErrorSerializer), which
// happens for real whenever the domain got blocked through some other path
// after the action was queued but before this POST: a previous sync run
// that died mid-request (e.g. a deploy restart), a different subscribed
// list's auto-apply, or an admin blocking it manually in Mastodon. Without
// this, the action would stay 'pending' forever, 422'ing on every retry (or,
// for the manual route, every click). Returns true once the 422 has been
// fully handled (either resolved as applied, or left pending with a
// conflict note): false means the caller's error wasn't this at all, or (for
// an upgrade attempt) that the follow-up PUT itself failed and the caller
// should fall through to its own normal error handling.
export async function tryRecoverDuplicateBlock(
  instanceId: string, actionId: string, resolvedBy: string | null, err: unknown, intendedSeverity: string,
  upgrade?: DuplicateBlockUpgradeContext,
): Promise<boolean> {
  const existing = err instanceof MastodonHttpError && err.status === 422
    ? parseExistingDomainBlock(err.body) : null
  if (!existing) return false
  if (severityRank(existing.severity) >= severityRank(intendedSeverity)) {
    // Already at least as strong as what we intended: nothing left to do.
    resolveIftasDomainAction(instanceId, actionId, {
      status: 'applied', resolvedBy, mastodonBlockId: existing.id,
      appliedSeverity: existing.severity, appliedPublicComment: existing.public_comment, adoptedExisting: true,
    })
    return true
  }

  // Mastodon's create endpoint can never upgrade an existing block (a POST
  // for a domain that already has one 422s regardless of the requested
  // severity) — upgrading means PUT-ing the existing block's own id instead.
  // Only do that when a human just explicitly clicked Approve on this exact
  // suggestion (`upgrade` is only ever passed from that route): auto-apply
  // must never escalate an existing block on its own, matching the identical
  // restraint in applyOneNewEntry's own upfront "already blocked at a lower
  // severity" check. For that caller (no `upgrade`), fall through to just
  // flagging the conflict so a human decides.
  if (upgrade) {
    try {
      await mastodonRequest(upgrade.instanceUrl, upgrade.accessToken, `/api/v1/admin/domain_blocks/${existing.id}`, 'PUT', {
        severity: intendedSeverity, reject_media: upgrade.rejectMedia, reject_reports: upgrade.rejectReports,
        public_comment: upgrade.publicComment ?? undefined, obfuscate: upgrade.obfuscate,
      })
      resolveIftasDomainAction(instanceId, actionId, {
        status: 'applied', resolvedBy, mastodonBlockId: existing.id,
        appliedSeverity: intendedSeverity, appliedPublicComment: upgrade.publicComment,
      })
      return true
    } catch (putErr) {
      console.error(`[iftas:${instanceId}] Failed to upgrade existing block ${existing.id} for action ${actionId}:`, putErr)
      Sentry.captureException(putErr)
      recordIftasActionError(instanceId, actionId, putErr instanceof Error ? putErr.message : String(putErr))
      return false
    }
  }

  flagIftasActionConflict(instanceId, actionId, `Already blocked at "${existing.severity}" (this list recommends upgrading to "${intendedSeverity}").`)
  return true
}

// For every instance subscribed to `listId`, check domains that just dropped
// off the list: only act if masto-admin applied that block itself, and
// always land in the review queue (never auto-remove): flagged as
// "modified since import" if the live block no longer matches what we set.
function processRetractionsForInstance(instanceId: string, removed: IftasListEntry[], live: LiveDomainState): void {
  for (const entry of removed) {
    const applied = getLatestAppliedIftasActionForDomain(instanceId, entry.domain)
    if (!applied) continue
    if (getPendingIftasActionForDomain(instanceId, entry.domain)) continue

    // This domain dropped off `entry.list_id`'s export, but if it's still
    // active on another list this instance is currently subscribed to, it
    // isn't actually retracted from this instance's point of view — e.g.
    // Omnibus stops listing it while the admin is separately subscribed to
    // DNI, which still does. Don't suggest removing a block another
    // subscribed list still justifies.
    if (isDomainStillActiveOnOtherSubscribedList(instanceId, entry.domain, entry.list_id)) continue

    const liveBlock = live.blocksByDomain.get(entry.domain)
    const stillMatches = !!liveBlock
      && liveBlock.severity === applied.applied_severity
      && (liveBlock.public_comment ?? null) === (applied.applied_public_comment ?? null)

    createIftasDomainAction({
      instanceId, listIds: applied.list_ids, domain: entry.domain, kind: 'retraction',
      suggestedSeverity: applied.applied_severity, suggestedPublicComment: applied.applied_public_comment,
      conflictNote: stillMatches ? null : 'Modified since import, review before removing.',
      mastodonBlockId: liveBlock?.id ?? applied.mastodon_block_id,
    })
  }

  broadcastIftasPendingCount(instanceId)
}

// Runs new-entry reconciliation and (when there's a fresh retraction diff)
// retraction processing together, sharing exactly one live-state fetch per
// subscribed instance — this replaced two separate exports (applyNewIftasEntries
// alone, and a since-removed applyIftasRetractions) that together would
// otherwise fetch the same ~8,000-record live state twice per instance per
// daily refresh.
export async function syncAndRetractIftasList(listId: string, removed: IftasListEntry[]): Promise<void> {
  const entries = getActiveIftasEntries(listId)

  for (const instanceId of getIftasSubscribedInstanceIds(listId)) {
    const resolved = getDomainsWithResolvedAction(instanceId, entries.map((e) => e.domain))
    const unresolved = entries.filter((e) => !resolved.has(e.domain))
    if (unresolved.length === 0 && removed.length === 0) continue

    const ctx = await getSyncContext(instanceId, listId)
    if (!ctx) {
      // `removed` is this run's one-shot diff — diffAndApplyIftasEntries
      // already stamped removed_at, so it will never reappear in a future
      // diff. Without persisting it here, this instance's retraction
      // suggestion for these domains would be lost for good instead of
      // retried (see retryPendingIftasRetractions).
      if (removed.length > 0) addPendingIftasRetractions(listId, instanceId, removed.map((e) => e.domain))
      continue
    }
    // A successful live-state fetch means the token currently has headroom,
    // so any stale pause from a previous run no longer applies unless this
    // run hits the limit again itself (processEntriesForInstance re-sets it
    // in that case).
    clearIftasRateLimitPause(instanceId)

    if (unresolved.length > 0) await processEntriesForInstance(instanceId, listId, unresolved, ctx.instance, ctx.accessToken, ctx.canWrite, ctx.live)
    if (removed.length > 0) processRetractionsForInstance(instanceId, removed, ctx.live)
  }
}

// Resumes retraction checks left stranded by a previous getSyncContext
// failure in syncAndRetractIftasList (see addPendingIftasRetractions).
// Cheap to call every tick regardless of whether the list's daily refresh is
// due: a pure DB read when nothing is pending. Only retries instances still
// subscribed to `listId` — one that unsubscribed since the failure has
// nothing left for this list to retract.
export async function retryPendingIftasRetractions(listId: string): Promise<void> {
  const subscribed = new Set(getIftasSubscribedInstanceIds(listId))
  for (const instanceId of getPendingIftasRetractionInstanceIds(listId)) {
    if (!subscribed.has(instanceId)) {
      clearPendingIftasRetractions(listId, instanceId)
      continue
    }

    const domains = getPendingIftasRetractionDomains(listId, instanceId)
    if (domains.length === 0) continue

    const ctx = await getSyncContext(instanceId, listId)
    if (!ctx) continue // still failing; stays queued for the next attempt

    clearIftasRateLimitPause(instanceId)
    // iftas_list_entries rows aren't deleted on removal (removed_at is just
    // stamped), so the original entry is still there to look up.
    const entries = domains.map((d) => getIftasEntry(listId, d)).filter((e): e is IftasListEntry => e !== null)
    processRetractionsForInstance(instanceId, entries, ctx.live)
    clearPendingIftasRetractions(listId, instanceId)
  }
}
