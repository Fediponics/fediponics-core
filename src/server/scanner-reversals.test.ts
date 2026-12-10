import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

const mastodonFetch = vi.fn()

async function load() {
  vi.resetModules()
  vi.doMock('./scanner-mastodon.js', async (original) => ({
    ...(await original<typeof import('./scanner-mastodon.js')>()),
    mastodonFetch,
  }))
  const { seedSession } = await import('./test-helpers.js')
  const { instanceId } = await seedSession({ instanceUrl: 'https://a.social' })
  const db = (await import('./db/index.js')).default
  const { recordScannerAction } = await import('./db/index.js')
  const { setScannerScoringHook } = await import('./scanner-hooks.js')
  const { retractReversals } = await import('./scanner-reversals.js')
  const held: string[] = []
  const recordReversed = vi.fn(async () => {})
  setScannerScoringHook({
    scoreBatch: async () => new Map(), recordReversed,
    heldAccountIds: async (ctx) => held.filter(id => ctx.among.includes(id)),
  })
  const act = (accountId: string, action: 'suspended' | 'silenced' | 'frozen') => {
    held.push(accountId)
    return recordScannerAction({ instanceId, accountId, action, username: `u${accountId}`, score: 90, notify: false })
  }
  const run = (listed: { id: string }[] = [], listedAfterId = Number.MAX_SAFE_INTEGER) =>
    retractReversals(instanceId, 'https://a.social', listed as never, listedAfterId)
  const actions = (accountId: string) =>
    (db.prepare('SELECT action FROM scanner_actions WHERE account_id = ? ORDER BY id').all(accountId) as { action: string }[]).map(r => r.action)
  return { instanceId, act, run, actions, recordReversed, setScannerScoringHook }
}

const account = (id: string, state: Partial<{ suspended: boolean; silenced: boolean; disabled: boolean }> = {}) =>
  ({ id, username: `u${id}`, suspended: false, silenced: false, disabled: false, ...state })

describe('reversals outside the scan window', () => {
  let env: Awaited<ReturnType<typeof load>>
  beforeEach(async () => {
    mastodonFetch.mockReset()
    env = await load()
  })

  it('does nothing, and fetches nothing, without a hook that holds accounts', async () => {
    env.setScannerScoringHook(null)
    await env.run()
    expect(mastodonFetch).not.toHaveBeenCalled()
  })

  it('retracts an account reinstated in Mastodon that the listing still shows', async () => {
    await env.act('1', 'suspended')
    await env.act('2', 'suspended')
    await env.run([account('1'), account('2', { suspended: true })])
    expect(mastodonFetch).not.toHaveBeenCalled()
    expect(env.recordReversed).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['1'] }))
    expect(env.actions('1')).toEqual(['suspended', 'unsuspended'])
    expect(env.actions('2')).toEqual(['suspended'])
  })

  it('retracts by the account\'s state even when a moderator logged other actions since', async () => {
    await env.act('3', 'silenced')
    const { recordScannerAction } = await import('./db/index.js')
    const instanceId = (await import('./db/index.js')).default.prepare('SELECT id FROM instances').get() as { id: string }
    for (const action of ['suspended', 'unsuspended'] as const) {
      await recordScannerAction({ instanceId: instanceId.id, accountId: '3', action, source: 'admin', username: 'u3', score: null, notify: false })
    }
    await env.run([account('3')])
    expect(env.recordReversed).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['3'] }))
    // No reversal row: the moderator's own entries are the latest.
    expect(env.actions('3')).toEqual(['silenced', 'suspended', 'unsuspended'])
  })

  it('asks the hook only about scanner-actioned accounts whose action has lifted', async () => {
    const heldAccountIds = vi.fn(async () => [] as string[])
    env.setScannerScoringHook({ scoreBatch: async () => new Map(), recordReversed: env.recordReversed, heldAccountIds })
    await env.act('1', 'suspended')
    await env.act('2', 'suspended')
    await env.run([account('1'), account('2', { suspended: true }), account('3')])
    expect(heldAccountIds).toHaveBeenCalledTimes(1)
    expect(heldAccountIds).toHaveBeenCalledWith(expect.objectContaining({ among: ['1'] }))
    // Nothing lifted: no call at all.
    heldAccountIds.mockClear()
    await env.run([account('2', { suspended: true }), account('3')])
    expect(heldAccountIds).not.toHaveBeenCalled()
  })

  it('leaves accounts the scan did not fetch alone', async () => {
    await env.act('1', 'suspended')
    await env.run([account('2')])
    expect(mastodonFetch).not.toHaveBeenCalled()
    expect(env.recordReversed).not.toHaveBeenCalled()
  })

  it('keeps what it holds for an account still suspended by a moderator', async () => {
    await env.act('4', 'silenced')
    await env.run([account('4', { suspended: true })])
    expect(env.recordReversed).not.toHaveBeenCalled()
    // The scanner's own silence is gone, so the reversal is still logged.
    expect(env.actions('4')).toEqual(['silenced', 'unsilenced'])
  })

  it('leaves an account actioned after the listing was fetched for the next scan', async () => {
    const { getLatestScannerActionId } = await import('./db/index.js')
    await env.act('5', 'silenced')
    const listedAfterId = await getLatestScannerActionId(env.instanceId)
    // Suspended through the app while the scan ran; the listing predates it.
    await env.act('5', 'suspended')
    await env.run([account('5')], listedAfterId)
    expect(env.recordReversed).not.toHaveBeenCalled()
    expect(env.actions('5')).toEqual(['silenced', 'suspended'])
  })
})
