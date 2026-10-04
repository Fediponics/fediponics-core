// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FederationTab from './FederationTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function block(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    domain: 'spam.example',
    created_at: '2024-01-01T00:00:00Z',
    severity: 'suspend',
    reject_media: false,
    reject_reports: false,
    private_comment: null,
    public_comment: null,
    obfuscate: false,
    ...overrides,
  }
}

function allow(overrides: Record<string, unknown> = {}) {
  return { id: 'w1', domain: 'trusted.example', created_at: '2024-01-01T00:00:00Z', ...overrides }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (handlers[url]) return handlers[url]()
    if (url.startsWith('/api/admin/domain_blocks')) return jsonResponse({ data: [], nextMaxId: null })
    if (url.startsWith('/api/admin/domain_allows')) return jsonResponse([])
    return jsonResponse({}, false)
  })
}

describe('FederationTab — Domain Blocks', () => {
  it('shows a loading state before blocks resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<FederationTab />)
    expect(screen.getByText('Loading domain blocks...')).toBeInTheDocument()
  })

  it('shows an empty state when there are no blocks', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<FederationTab />)
    expect(await screen.findByText('No domain blocks configured')).toBeInTheDocument()
  })

  it('renders a block row with its severity and flags', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({ data: [block({ reject_media: true, public_comment: 'spam host' })], nextMaxId: null }),
    }))
    render(<FederationTab />)
    expect(await screen.findByText('spam.example')).toBeInTheDocument()
    expect(screen.getByText('Suspended', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText('No media')).toBeInTheDocument()
    expect(screen.getByText(/spam host/)).toBeInTheDocument()
  })

  it('filters blocks by search text', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({
        data: [block({ domain: 'spam.example' }), block({ id: 'b2', domain: 'ok.example' })], nextMaxId: null,
      }),
    }))
    render(<FederationTab />)
    await screen.findByText('spam.example')
    expect(screen.getByText('ok.example')).toBeInTheDocument()

    await userEvent.type(screen.getByPlaceholderText('Filter domains...'), 'spam')
    expect(screen.getByText('spam.example')).toBeInTheDocument()
    expect(screen.queryByText('ok.example')).not.toBeInTheDocument()
  })

  it('filters blocks by severity', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({
        data: [block({ domain: 'silenced.example', severity: 'silence' }), block({ id: 'b2', domain: 'suspended.example', severity: 'suspend' })], nextMaxId: null,
      }),
    }))
    render(<FederationTab />)
    await screen.findByText('silenced.example')

    await userEvent.click(screen.getByRole('button', { name: 'Silenced' }))
    expect(screen.getByText('silenced.example')).toBeInTheDocument()
    expect(screen.queryByText('suspended.example')).not.toBeInTheDocument()
  })

  it('adds a new domain block via the form', async () => {
    const fetchMock = defaultFetch({ 'POST /api/admin/domain_blocks': () => jsonResponse({}) })
    vi.stubGlobal('fetch', fetchMock)
    render(<FederationTab />)
    await screen.findByText('No domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Block Domain' }))
    await userEvent.type(screen.getByPlaceholderText('example.com'), 'bad.example')
    await userEvent.click(screen.getByRole('button', { name: 'Block Domain' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/domain_blocks')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toMatchObject({ domain: 'bad.example', severity: 'silence' })
    })
  })

  it('deletes a block after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({ data: [block()], nextMaxId: null }),
      'DELETE /api/admin/domain_blocks/b1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<FederationTab />)
    await screen.findByText('spam.example')

    await userEvent.click(screen.getByRole('button', { name: 'Unsuspend' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/domain_blocks/b1', expect.objectContaining({ method: 'DELETE' })))
  })

  it('shows an error message when loading fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/admin/domain_blocks?limit=200': () => jsonResponse({ error: 'nope' }, false) }))
    render(<FederationTab />)
    expect(await screen.findByText('nope')).toBeInTheDocument()
  })
})

describe('FederationTab — Domain Allows', () => {
  it('switches to the allows sub-tab and loads allows', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_allows': () => jsonResponse([allow()]),
    }))
    render(<FederationTab />)
    await screen.findByText('No domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: 'Domain Allows' }))
    expect(await screen.findByText('trusted.example')).toBeInTheDocument()
  })

  it('adds a new domain allow via the form', async () => {
    const fetchMock = defaultFetch({ 'POST /api/admin/domain_allows': () => jsonResponse({}) })
    vi.stubGlobal('fetch', fetchMock)
    render(<FederationTab />)
    await screen.findByText('No domain blocks configured')
    await userEvent.click(screen.getByRole('button', { name: 'Domain Allows' }))
    await screen.findByText('No domain allows configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Allow Domain' }))
    await userEvent.type(screen.getByPlaceholderText('example.com'), 'friend.example')
    await userEvent.click(screen.getByRole('button', { name: 'Allow Domain' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/admin/domain_allows' && (init as RequestInit | undefined)?.method === 'POST')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ domain: 'friend.example' })
    })
  })

  it('removes an allow after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/domain_allows': () => jsonResponse([allow()]),
      'DELETE /api/admin/domain_allows/w1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<FederationTab />)
    await userEvent.click(screen.getByRole('button', { name: 'Domain Allows' }))
    await screen.findByText('trusted.example')

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/domain_allows/w1', expect.objectContaining({ method: 'DELETE' })))
  })
})
