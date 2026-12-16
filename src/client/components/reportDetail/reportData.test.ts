import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AdminReport } from './types.ts'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/api.ts', () => ({ apiFetch }))
import { fetchReporterAccount, fetchTargetAccount, reportHasPosts } from './reportData.ts'

function res(body: unknown, ok = true) {
  return { ok, json: async () => body }
}

function report(overrides: Partial<AdminReport> = {}): AdminReport {
  return {
    id: '7', action_taken: false, action_taken_at: null, category: 'spam', comment: '', forwarded: false,
    created_at: '2024-06-01T00:00:00Z', assigned_account: null,
    target_account: { id: 't1', username: 'target', domain: null, account: { display_name: '', avatar: '' } },
    account: { id: 'r1', username: 'reporter', domain: null },
    ...overrides,
  }
}

beforeEach(() => apiFetch.mockReset())

describe('fetchTargetAccount', () => {
  it('returns the account on success', async () => {
    apiFetch.mockResolvedValue(res({ id: 't1' }))
    expect(await fetchTargetAccount(report())).toEqual({ id: 't1' })
    expect(apiFetch).toHaveBeenCalledWith('/api/admin/accounts/t1')
  })

  it('returns null on a failed response or a thrown error', async () => {
    apiFetch.mockResolvedValueOnce(res(null, false))
    expect(await fetchTargetAccount(report())).toBeNull()
    apiFetch.mockRejectedValueOnce(new Error('offline'))
    expect(await fetchTargetAccount(report())).toBeNull()
  })
})

describe('fetchReporterAccount', () => {
  it('fetches by id when the reporter has one', async () => {
    apiFetch.mockResolvedValue(res({ id: 'r1' }))
    expect(await fetchReporterAccount(report())).toEqual({ id: 'r1' })
    expect(apiFetch).toHaveBeenCalledWith('/api/admin/accounts/r1')
  })

  it('searches by username and domain when the id is missing', async () => {
    apiFetch.mockResolvedValue(res({ data: [{ id: 'found', username: 'Remote', domain: 'other.example' }] }))
    const r = report({ account: { id: '', username: 'remote', domain: 'other.example' } })
    expect(await fetchReporterAccount(r)).toEqual({ id: 'found', username: 'Remote', domain: 'other.example' })
    expect(apiFetch).toHaveBeenCalledWith('/api/admin/accounts?limit=40&username=remote&by_domain=other.example')
  })

  // Mastodon's username filter is a prefix match, and local isn't implied without by_domain.
  it('skips prefix matches and other servers for a local reporter', async () => {
    apiFetch.mockResolvedValue(res({ data: [
      { id: 'bobby', username: 'bobby', domain: null },
      { id: 'remote-bob', username: 'bob', domain: 'remote.example' },
      { id: 'bob', username: 'bob', domain: null },
    ] }))
    const r = report({ account: { id: '', username: 'bob', domain: null } })
    expect(await fetchReporterAccount(r)).toMatchObject({ id: 'bob' })
    expect(apiFetch).toHaveBeenCalledWith('/api/admin/accounts?limit=40&username=bob&local=true')
  })

  it('returns null when the search finds nothing or fails', async () => {
    const r = report({ account: { id: '', username: 'remote', domain: null } })
    apiFetch.mockResolvedValueOnce(res({ data: [] }))
    expect(await fetchReporterAccount(r)).toBeNull()
    apiFetch.mockResolvedValueOnce(res({ data: [{ id: 'x', username: 'remotely', domain: null }] }))
    expect(await fetchReporterAccount(r)).toBeNull()
    apiFetch.mockResolvedValueOnce(res(null, false))
    expect(await fetchReporterAccount(r)).toBeNull()
    apiFetch.mockRejectedValueOnce(new Error('offline'))
    expect(await fetchReporterAccount(r)).toBeNull()
  })
})

describe('reportHasPosts', () => {
  it('is true when either statuses or status_ids is non-empty', () => {
    expect(reportHasPosts(report())).toBe(false)
    expect(reportHasPosts(report({ statuses: [], status_ids: [] }))).toBe(false)
    expect(reportHasPosts(report({ status_ids: ['1'] }))).toBe(true)
    expect(reportHasPosts(report({ statuses: [{ id: '1', content: '', created_at: '', url: '', sensitive: false, spoiler_text: '', media_attachments: [] }] }))).toBe(true)
  })
})
