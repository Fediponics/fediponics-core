import type { ScanScope, TimelineScanRule } from '../../shared/timeline-scan-rules.js'
import {
  addDailyStats, addPostsSeen, addRuleCounts, getConnection, getReportLimit, listActiveStreams, listRules, markStatusDeleted, setStreamRate,
  setStreamStatus, touchStreamHeartbeat, trimPosts,
  type RuleCounts,
} from '../db/timeline-scan.js'
import { getScannerEntitlements } from '../entitlements-hooks.js'
import { openPublicStream, readSse, streamingBaseUrl, StreamHttpError } from './stream.js'
import { fileMastodonReport, processStatus, ReportBudget, type FileReport } from './processor.js'
import type { StreamStatus } from './post-facts.js'
import { clearSamples } from './samples.js'

export const SYNC_INTERVAL_MS = 30_000
// A heartbeat older than this means no supervisor holds the stream any more.
export const HEARTBEAT_STALE_SECONDS = (SYNC_INTERVAL_MS / 1000) * 4
const RATE_WINDOW_MS = 5 * 60_000
// Mastodon sends a heartbeat every 15s; a minute of silence means the connection is dead.
export const IDLE_TIMEOUT_MS = 60_000
const BACKOFF_MIN_MS = 5_000
const BACKOFF_MAX_MS = 5 * 60_000
const REJECTED_RETRY_MS = 10 * 60_000
// Connection attempts across every stream, so a restart or network blip doesn't open them all at once.
export const CONNECTS_PER_SECOND = 10

// Hands out connection turns spaced 1/CONNECTS_PER_SECOND apart, first come first served.
export class ConnectGate {
  // Turns still spacing out the queue, ascending.
  private turns: number[] = []
  constructor(private readonly spacingMs = 1000 / CONNECTS_PER_SECOND) {}

  // Reserves the next turn: how long to wait, and a release for a stream that stops before using it.
  reserve(now = Date.now()): { wait: number; release: () => void } {
    while (this.turns.length > 0 && this.turns[0] + this.spacingMs <= now) this.turns.shift()
    const last = this.turns.at(-1)
    const at = last === undefined ? now : Math.max(now, last + this.spacingMs)
    this.turns.push(at)
    return {
      wait: at - now,
      release: () => {
        const i = this.turns.indexOf(at)
        if (i >= 0) this.turns.splice(i, 1)
      },
    }
  }
}

// Somewhere between half and all of the backoff, so streams that failed together retry apart.
export const jittered = (ms: number, random = Math.random): number => Math.round(ms * (0.5 + random() / 2))

export interface SupervisorDeps {
  streamingBaseUrl: (instanceUrl: string) => Promise<string>
  openStream: (baseUrl: string, accessToken: string, scope: ScanScope, signal: AbortSignal) => Promise<AsyncIterable<Uint8Array>>
  fileReport: FileReport
  // Whether the instance's plan still allows it.
  canStream: (instanceId: string) => boolean
  log: (msg: string, err?: unknown) => void
}

const defaultDeps: SupervisorDeps = {
  streamingBaseUrl,
  openStream: openPublicStream,
  fileReport: fileMastodonReport,
  canStream: (instanceId) => getScannerEntitlements(instanceId).timelineScanEnabled,
  log: (msg, err) => (err ? console.error(`[timeline-scan] ${msg}`, err) : console.log(`[timeline-scan] ${msg}`)),
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return }
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
  })
}

// One hourly report budget per instance for the life of the process, so
// replacing a stream (new scope, new account, off and on) doesn't refill it.
const budgets = new Map<string, ReportBudget>()

export function budgetFor(instanceId: string): ReportBudget {
  let budget = budgets.get(instanceId)
  if (!budget) budgets.set(instanceId, budget = new ReportBudget(() => getReportLimit(instanceId)))
  return budget
}

// One instance's stream: connects, evaluates every post, reconnects on failure.
export class InstanceStream {
  private readonly stopped = new AbortController()
  // Set when a new stream replaces this one, which then owns the status.
  private replaced = false
  private connection: AbortController | null = null
  private rules: TimelineScanRule[] = []
  // Each rule's version (updated_at), which its counts are collected under.
  private ruleVersions = new Map<string, number>()
  private postsSeen = 0
  private ruleCounts = new Map<string, RuleCounts>()
  private matchedSinceTrim = false
  // While connected, when the time not yet counted in the day's connected_seconds began.
  private connectedSince: number | null = null
  private connectedMs = 0
  // Posts seen per flush over the last RATE_WINDOW_MS, for the posts-a-minute rate.
  private rateSamples: { from: number; to: number; posts: number }[] = []
  // Null until it first connects, so time spent connecting doesn't dilute the rate.
  private lastFlushAt: number | null = null
  private lastRate: number | null = null
  private readonly budget: ReportBudget
  readonly done: Promise<void>

  constructor(
    readonly instanceId: string, readonly tokenId: string, readonly scope: ScanScope, private readonly deps: SupervisorDeps,
    private readonly gate: ConnectGate = new ConnectGate(),
  ) {
    this.budget = budgetFor(instanceId)
    this.refreshRules()
    this.done = this.run()
  }

  // At most 50 rules, so reloading each sync is cheaper than tracking edits.
  refreshRules(): void {
    const rules = listRules(this.instanceId).filter((r) => r.enabled)
    this.rules = rules
    this.ruleVersions = new Map(rules.map((r) => [r.id, r.updated_at]))
  }

  flushCounters(): void {
    this.recordRate()
    if (this.postsSeen > 0) addPostsSeen(this.instanceId, this.scope, this.postsSeen)
    if (this.ruleCounts.size > 0) addRuleCounts(this.instanceId, this.ruleCounts)
    this.postsSeen = 0
    this.ruleCounts = new Map()
    this.countConnected()
    const seconds = Math.floor(this.connectedMs / 1000)
    if (seconds > 0) {
      addDailyStats(this.instanceId, { connected_seconds: seconds })
      this.connectedMs -= seconds * 1000
    }
  }

  private recordRate(): void {
    if (this.lastFlushAt === null) return
    const now = Date.now()
    this.rateSamples.push({ from: this.lastFlushAt, to: now, posts: this.postsSeen })
    this.lastFlushAt = now
    this.rateSamples = this.rateSamples.filter((s) => s.to > now - RATE_WINDOW_MS)
    const minutes = (now - this.rateSamples[0].from) / 60_000
    if (minutes <= 0) return
    const posts = this.rateSamples.reduce((n, s) => n + s.posts, 0)
    const rate = Math.round((posts / minutes) * 10) / 10
    if (rate === this.lastRate) return
    this.lastRate = rate
    setStreamRate(this.instanceId, rate)
  }

  private countConnected(): void {
    if (this.connectedSince === null) return
    const now = Date.now()
    this.connectedMs += now - this.connectedSince
    this.connectedSince = now
  }

  // Whether posts were saved since the last call, so the cap needs checking.
  takeTrimNeeded(): boolean {
    const needed = this.matchedSinceTrim
    this.matchedSinceTrim = false
    return needed
  }

  stop(opts: { replaced?: boolean } = {}): Promise<void> {
    this.replaced = opts.replaced ?? false
    this.stopped.abort()
    this.connection?.abort()
    return this.done
  }

  // A stopped stream leaves the status to whatever runs next.
  private status(status: string, error: string | null = null): void {
    this.countConnected()
    this.connectedSince = status === 'connected' ? Date.now() : null
    if (status === 'connected') this.lastFlushAt ??= Date.now()
    if (!this.stopped.signal.aborted) setStreamStatus(this.instanceId, status, error)
  }

  private async run(): Promise<void> {
    let backoff = BACKOFF_MIN_MS
    let firstAttempt = true
    while (!this.stopped.signal.aborted) {
      // Waits before the watchdog starts, so a long queue isn't taken for a dead connection.
      const turn = this.gate.reserve()
      if (turn.wait > 0) {
        // After a failure, keep showing why it dropped while it waits.
        if (firstAttempt) this.status('connecting')
        await sleep(turn.wait, this.stopped.signal)
        if (this.stopped.signal.aborted) {
          turn.release()
          break
        }
      }
      firstAttempt = false
      const conn = getConnection(this.instanceId)
      // The token was deleted, signed out in ephemeral mode, or replaced: sync decides what runs next.
      if (conn?.tokenId !== this.tokenId) {
        turn.release()
        break
      }
      const connection = new AbortController()
      this.connection = connection
      let lastActivity = Date.now()
      const watchdog = setInterval(() => {
        if (Date.now() - lastActivity > IDLE_TIMEOUT_MS) connection.abort()
      }, IDLE_TIMEOUT_MS / 4)
      try {
        this.status('connecting')
        const base = await this.deps.streamingBaseUrl(conn.instanceUrl)
        if (this.stopped.signal.aborted) break
        const body = await this.deps.openStream(base, conn.accessToken, this.scope, connection.signal)
        this.status('connected')
        backoff = BACKOFF_MIN_MS
        for await (const ev of readSse(body, () => { lastActivity = Date.now() })) {
          if (this.stopped.signal.aborted) break
          await this.handle(conn, ev.event, ev.data)
        }
        this.status('reconnecting', 'The streaming server closed the connection')
      } catch (err) {
        if (this.stopped.signal.aborted) break
        if (err instanceof StreamHttpError && (err.status === 401 || err.status === 403)) {
          this.status('error', `Mastodon rejected @${conn.username ?? 'the account'}'s token. Sign in to Fediponics as them again, or choose another account.`)
          await sleep(REJECTED_RETRY_MS, this.stopped.signal)
          continue
        }
        const message = connection.signal.aborted ? 'No data from the streaming server for a minute' : (err instanceof Error ? err.message : String(err))
        this.status('reconnecting', message.slice(0, 500))
      } finally {
        clearInterval(watchdog)
        this.connection = null
      }
      await sleep(jittered(backoff), this.stopped.signal)
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS)
    }
    this.flushCounters()
    if (!this.replaced) {
      setStreamStatus(this.instanceId, 'stopped')
      setStreamRate(this.instanceId, null)
    }
  }

  private async handle(conn: NonNullable<ReturnType<typeof getConnection>>, event: string, data: string): Promise<void> {
    if (event === 'delete') {
      markStatusDeleted(this.instanceId, data.trim())
      return
    }
    if (event !== 'update' && event !== 'status.update') return
    this.postsSeen++
    if (this.rules.length === 0) return
    let status: StreamStatus
    try { status = JSON.parse(data) as StreamStatus } catch { return }
    try {
      const rules = this.rules
      const versions = this.ruleVersions
      const matched = await processStatus(conn, rules, status, { fileReport: this.deps.fileReport, budget: this.budget })
      if (matched.length > 0) this.matchedSinceTrim = true
      for (const rule of rules) {
        const version = versions.get(rule.id) ?? 0
        const c = this.ruleCounts.get(rule.id)
        // Counts from before a save start over.
        const counts = c && c.version === version ? c : { posts_checked: 0, posts_matched: 0, version }
        counts.posts_checked++
        if (matched.includes(rule.id)) counts.posts_matched++
        this.ruleCounts.set(rule.id, counts)
      }
    } catch (err) {
      this.deps.log(`processing a status failed for ${this.instanceId}`, err)
    }
  }
}

// Stops an instance's stream at once, for instance deletion. A no-op where
// the separate worker streams instead: its next sync stops it.
export function stopTimelineScanStream(instanceId: string): Promise<void> {
  clearSamples(instanceId)
  return TimelineScanSupervisor.running?.stopInstance(instanceId) ?? Promise.resolve()
}

// Brings the streams in line with the database now rather than at the next
// sync, after a change such as a new scope. Like stopTimelineScanStream, the
// separate worker picks it up at its own next sync.
export function syncTimelineScanNow(): void {
  try { TimelineScanSupervisor.running?.sync() } catch (err) { console.error('[timeline-scan] sync failed', err) }
}

// Keeps one stream open per instance that has timeline scan switched on and
// connected, in step with the database.
export class TimelineScanSupervisor {
  // The one started in this process, if any.
  static running: TimelineScanSupervisor | null = null
  private readonly streams = new Map<string, InstanceStream>()
  private readonly gate = new ConnectGate()
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly deps: SupervisorDeps = defaultDeps) {}

  sync(): void {
    const active = new Map(listActiveStreams().filter((s) => this.deps.canStream(s.instanceId)).map((s) => [s.instanceId, s]))
    for (const [id, stream] of this.streams) {
      stream.flushCounters()
      if (stream.takeTrimNeeded()) trimPosts(id)
      const want = active.get(id)
      if (want?.tokenId !== stream.tokenId || want.scope !== stream.scope) {
        this.streams.delete(id)
        void stream.stop({ replaced: want !== undefined })
        this.deps.log(`stopped ${id}`)
      } else {
        stream.refreshRules()
      }
    }
    for (const [id, { tokenId, scope }] of active) {
      if (this.streams.has(id)) continue
      const stream = new InstanceStream(id, tokenId, scope, this.deps, this.gate)
      this.streams.set(id, stream)
      this.deps.log(`started ${id}`)
      // A stream whose connection disappeared ends by itself; the next sync can start it again.
      void stream.done.then(() => { if (this.streams.get(id) === stream) this.streams.delete(id) })
    }
    touchStreamHeartbeat(this.instanceIds)
  }

  stopInstance(instanceId: string): Promise<void> {
    const stream = this.streams.get(instanceId)
    if (!stream) return Promise.resolve()
    this.streams.delete(instanceId)
    return stream.stop()
  }

  start(): void {
    TimelineScanSupervisor.running = this
    this.sync()
    this.timer = setInterval(() => {
      try { this.sync() } catch (err) { this.deps.log('sync failed', err) }
    }, SYNC_INTERVAL_MS)
  }

  async stop(): Promise<void> {
    if (TimelineScanSupervisor.running === this) TimelineScanSupervisor.running = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await Promise.all([...this.streams.values()].map((s) => s.stop()))
    this.streams.clear()
  }

  get instanceIds(): string[] {
    return [...this.streams.keys()]
  }
}
