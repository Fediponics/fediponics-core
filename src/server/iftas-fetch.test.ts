import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DB_PATH = ':memory:'

async function freshModules() {
  vi.resetModules()
  const db = await import('./db/index.js')
  const fetchModule = await import('./iftas-fetch.js')
  return { db, fetchModule }
}

function mockFetchResponse(body: string, status = 200) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body),
  }))
}

const VALID_ROW = 'spam.example,suspend,true,false,iftas:spam,true'

describe('refreshIftasList', () => {
  let db: Awaited<ReturnType<typeof freshModules>>['db']
  let fetchModule: Awaited<ReturnType<typeof freshModules>>['fetchModule']

  beforeEach(async () => {
    vi.resetAllMocks()
    ;({ db, fetchModule } = await freshModules())
  })

  it('applies a normal fetch with no prior cache, even if it comes back empty', async () => {
    mockFetchResponse('')
    const { added, removed } = await fetchModule.refreshIftasList('dni')
    expect(added).toHaveLength(0)
    expect(removed).toHaveLength(0)
    expect(db.getIftasListStats('dni').lastError).toBeNull()
  })

  it('applies a normal fetch that only trims a little', async () => {
    db.diffAndApplyIftasEntries('dni', [
      { domain: 'a.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      { domain: 'b.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
    ])
    mockFetchResponse('a.example,suspend,false,false,,false')
    const { removed } = await fetchModule.refreshIftasList('dni')
    expect(removed.map((e) => e.domain)).toEqual(['b.example'])
    expect(db.getActiveIftasEntries('dni').map((e) => e.domain)).toEqual(['a.example'])
  })

  it('refuses to apply a fetch that would blow away most of a cached list, e.g. a broken/HTML response', async () => {
    db.diffAndApplyIftasEntries('dni', [
      { domain: 'a.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      { domain: 'b.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      { domain: 'c.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      { domain: 'd.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
    ])
    mockFetchResponse('<!doctype html><html>sign in to view this sheet</html>')

    await expect(fetchModule.refreshIftasList('dni')).rejects.toThrow(/looks broken/)

    // The cache must be untouched — no false retractions committed.
    expect(db.getActiveIftasEntries('dni')).toHaveLength(4)
    expect(db.getIftasListStats('dni').lastError).toMatch(/looks broken/)
  })

  it('refuses an empty fetch when there is an existing cache to protect', async () => {
    db.diffAndApplyIftasEntries('dni', [
      { domain: 'a.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
    ])
    mockFetchResponse('')

    await expect(fetchModule.refreshIftasList('dni')).rejects.toThrow(/looks broken/)
    expect(db.getActiveIftasEntries('dni')).toHaveLength(1)
  })

  it('allows a legitimate reduction that stays above the plausibility floor', async () => {
    db.diffAndApplyIftasEntries('dni', [
      { domain: 'a.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
      { domain: 'b.example', severity: 'suspend', reject_media: false, reject_reports: false, public_comment: null, obfuscate: false },
    ])
    mockFetchResponse('a.example,suspend,false,false,,false') // 1 of 2 = 50%, right at the floor
    const { removed } = await fetchModule.refreshIftasList('dni')
    expect(removed.map((e) => e.domain)).toEqual(['b.example'])
  })

  it('records a normal fetch failure (network error) distinctly from the plausibility guard', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))
    await expect(fetchModule.refreshIftasList('dni')).rejects.toThrow('network down')
    expect(db.getIftasListStats('dni').lastError).toBe('network down')
  })

  it('rejects an unknown list id before ever fetching', async () => {
    await expect(fetchModule.refreshIftasList('not-a-real-list')).rejects.toThrow(/Unknown IFTAS list/)
  })

  it('parses a valid row end to end', async () => {
    mockFetchResponse(VALID_ROW)
    const { added } = await fetchModule.refreshIftasList('dni')
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({ domain: 'spam.example', severity: 'suspend', public_comment: 'iftas:spam' })
  })
})
