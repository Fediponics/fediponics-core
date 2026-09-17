import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

vi.mock('./iftas-fetch.js', () => ({ refreshIftasList: vi.fn() }))
vi.mock('./iftas-sync.js', () => ({ applyNewIftasEntries: vi.fn(), syncAndRetractIftasList: vi.fn() }))

async function freshModules() {
  vi.resetModules()
  vi.resetAllMocks()
  const db = await import('./db/index.js')
  const fetchMod = await import('./iftas-fetch.js')
  const syncMod = await import('./iftas-sync.js')
  const tick = await import('./iftas-tick.js')
  return { db, fetchMod, syncMod, tick }
}

describe('runIftasTick', () => {
  let env: Awaited<ReturnType<typeof freshModules>>

  beforeEach(async () => {
    env = await freshModules()
    vi.mocked(env.fetchMod.refreshIftasList).mockResolvedValue({ added: [], removed: [] })
  })

  it('refreshes a list from IFTAS when it has never been fetched', async () => {
    await env.tick.runIftasTick()
    for (const listId of ['dni', 'aud', 'cariad_51', 'cariad_66', 'cariad_80', 'omnibus']) {
      expect(env.fetchMod.refreshIftasList).toHaveBeenCalledWith(listId)
      // A due list's new-entry reconciliation and retraction processing are
      // combined into one call that shares a single live-state fetch per
      // instance — see syncAndRetractIftasList.
      expect(env.syncMod.syncAndRetractIftasList).toHaveBeenCalledWith(listId, [])
    }
  })

  it('skips the IFTAS fetch but still reconciles when a list was refreshed recently', async () => {
    env.db.recordIftasRefresh('dni', 0, 0) // just now — well inside the 24h window
    await env.tick.runIftasTick()

    expect(env.fetchMod.refreshIftasList).not.toHaveBeenCalledWith('dni')
    // The reconciliation sweep still runs every tick regardless of the
    // 24h content-refresh cadence — this is what lets a rate-limit-stranded
    // backlog retry within Mastodon's 5-minute window instead of waiting a day.
    expect(env.syncMod.applyNewIftasEntries).toHaveBeenCalledWith('dni')
    expect(env.syncMod.syncAndRetractIftasList).not.toHaveBeenCalledWith('dni', expect.anything())
  })

  it('refreshes a list again once its interval has elapsed', async () => {
    env.db.recordIftasRefresh('dni', 0, 0)
    // recordIftasRefresh's fetched_at comes from SQLite's own unixepoch(),
    // which fake JS timers can't touch — backdate it directly instead.
    const dayAgo = Math.floor(Date.now() / 1000) - 25 * 60 * 60
    env.db.default.prepare("UPDATE iftas_list_refresh_log SET fetched_at = ? WHERE list_id = 'dni'").run(dayAgo)

    await env.tick.runIftasTick()
    expect(env.fetchMod.refreshIftasList).toHaveBeenCalledWith('dni')
  })

  it('retries a list on the very next tick after a failed fetch, instead of waiting out the 24h interval', async () => {
    // Simulates what the real (here mocked) refreshIftasList already does on
    // failure: records a refresh_log row with an error and no cached entries.
    env.db.recordIftasRefresh('dni', 0, 0, 'network timeout')

    await env.tick.runIftasTick()
    expect(env.fetchMod.refreshIftasList).toHaveBeenCalledWith('dni')
  })

  it('keeps processing other lists if one fails', async () => {
    vi.mocked(env.fetchMod.refreshIftasList).mockImplementation(async (listId: string) => {
      if (listId === 'dni') throw new Error('network error')
      return { added: [], removed: [] }
    })
    await env.tick.runIftasTick()
    expect(env.fetchMod.refreshIftasList).toHaveBeenCalledWith('aud')
    expect(env.fetchMod.refreshIftasList).toHaveBeenCalledWith('omnibus')
  })
})

describe('refreshAndSyncIftasList concurrency guard', () => {
  let env: Awaited<ReturnType<typeof freshModules>>

  beforeEach(async () => {
    env = await freshModules()
  })

  it('skips a second concurrent call for the same list instead of double-fetching', async () => {
    let resolveFetch: (v: { added: []; removed: [] }) => void = () => {}
    vi.mocked(env.fetchMod.refreshIftasList).mockImplementation(
      () => new Promise((resolve) => { resolveFetch = resolve }),
    )

    const first = env.tick.refreshAndSyncIftasList('dni')
    const second = env.tick.refreshAndSyncIftasList('dni') // e.g. manual "check now" racing the scheduled tick
    resolveFetch({ added: [], removed: [] })
    await Promise.all([first, second])

    expect(env.fetchMod.refreshIftasList).toHaveBeenCalledTimes(1)
  })

  it('allows a later call once the in-progress one has finished', async () => {
    vi.mocked(env.fetchMod.refreshIftasList).mockResolvedValue({ added: [], removed: [] })

    await env.tick.refreshAndSyncIftasList('dni')
    await env.tick.refreshAndSyncIftasList('dni')

    expect(env.fetchMod.refreshIftasList).toHaveBeenCalledTimes(2)
  })

  it('does not block a different list', async () => {
    let resolveFetch: (v: { added: []; removed: [] }) => void = () => {}
    vi.mocked(env.fetchMod.refreshIftasList).mockImplementation((listId: string) =>
      listId === 'dni' ? new Promise((resolve) => { resolveFetch = resolve }) : Promise.resolve({ added: [], removed: [] }),
    )

    const dniCall = env.tick.refreshAndSyncIftasList('dni')
    await env.tick.refreshAndSyncIftasList('aud')
    expect(env.fetchMod.refreshIftasList).toHaveBeenCalledWith('aud')

    resolveFetch({ added: [], removed: [] })
    await dniCall
  })
})
