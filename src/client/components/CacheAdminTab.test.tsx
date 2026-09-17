// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import CacheAdminTab from './CacheAdminTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown) {
  return { ok: true, json: async () => body }
}

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/app/ipqs-cache') {
      return jsonResponse({ email_count: 0, ip_count: 0, email_oldest_at: null, ip_oldest_at: null, ttl_days: 30, max_rows_per_type: 10000, instances: [] })
    }
    if (url === '/api/app/domain-rdap-cache') {
      return jsonResponse({ total: 0, hits: 0, misses: 0, oldest_at: null, newest_at: null, hit_ttl_days: 90, miss_ttl_days: 1, max_rows: 5000 })
    }
    if (url === '/api/app/sfs-cache') {
      return jsonResponse({ count: 0, listed_count: 0, not_listed_count: 0, oldest_at: null, ttl_days: 14, max_rows: 5000 })
    }
    return jsonResponse({})
  }))
}

function renderTab(detailSegment: string | undefined) {
  return render(
    <MemoryRouter>
      <CacheAdminTab detailSegment={detailSegment} />
    </MemoryRouter>
  )
}

describe('CacheAdminTab — sub-tab selection', () => {
  it('defaults to the IPQS cache when no sub-segment is given', async () => {
    stubFetch()
    renderTab(undefined)
    expect(await screen.findByText('IPQualityScore Cache')).toBeInTheDocument()
  })

  it('shows the RDAP cache when detailSegment is "rdap"', async () => {
    stubFetch()
    renderTab('rdap')
    expect(await screen.findByText('Domain RDAP Cache')).toBeInTheDocument()
  })

  it('shows the StopForumSpam cache when detailSegment is "sfs"', async () => {
    stubFetch()
    renderTab('sfs')
    expect(await screen.findByText('StopForumSpam Cache')).toBeInTheDocument()
  })

  it('falls back to the IPQS cache for an unrecognized sub-segment', async () => {
    stubFetch()
    renderTab('nonsense')
    expect(await screen.findByText('IPQualityScore Cache')).toBeInTheDocument()
  })
})

describe('CacheAdminTab — pill links', () => {
  it('points each pill at its own /cache/<key> route', async () => {
    stubFetch()
    renderTab(undefined)
    await screen.findByText('IPQualityScore Cache')
    expect(screen.getByRole('link', { name: 'IPQS' })).toHaveAttribute('href', '/cache/ipqs')
    expect(screen.getByRole('link', { name: 'RDAP' })).toHaveAttribute('href', '/cache/rdap')
    expect(screen.getByRole('link', { name: 'StopForumSpam' })).toHaveAttribute('href', '/cache/sfs')
  })
})
