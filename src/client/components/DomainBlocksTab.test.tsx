// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DomainBlocksTab from './DomainBlocksTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function block(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    domain: 'spam.example',
    created_at: '2024-01-01T00:00:00Z',
    severity: 'silence',
    reject_media: false,
    reject_reports: false,
    private_comment: null,
    public_comment: null,
    obfuscate: false,
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (url.startsWith('/api/admin/domain_blocks')) return jsonResponse({ data: [], nextMaxId: null })
    return jsonResponse({}, false)
  })
}

describe('DomainBlocksTab — loading & empty states', () => {
  it('shows a loading state before blocks resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<DomainBlocksTab />)
    expect(screen.getByText('Loading domain blocks...')).toBeInTheDocument()
  })

  it('shows an error message when the request fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/admin/domain_blocks?limit=20': () => jsonResponse({ error: 'boom' }, false) }))
    render(<DomainBlocksTab />)
    expect(await screen.findByText('boom')).toBeInTheDocument()
  })

  it('shows an empty state when there are no blocks', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<DomainBlocksTab />)
    expect(await screen.findByText('No domain blocks configured')).toBeInTheDocument()
  })
})

describe('DomainBlocksTab — listing blocks', () => {
  it('renders a block with severity, comments, and flags', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_blocks?limit=20': () => jsonResponse({
        data: [block({ severity: 'suspend', reject_media: true, reject_reports: true, public_comment: 'spammy', private_comment: 'internal note' })],
        nextMaxId: null,
      }),
    }))
    render(<DomainBlocksTab />)
    expect(await screen.findByText('spam.example')).toBeInTheDocument()
    expect(screen.getByText('Suspended', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText('No media')).toBeInTheDocument()
    expect(screen.getByText('No reports')).toBeInTheDocument()
    expect(screen.getByText('spammy')).toBeInTheDocument()
    expect(screen.getByText('internal note')).toBeInTheDocument()
  })

  it('shows Unsuspend/Unsilence/Remove labels based on severity', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_blocks?limit=20': () => jsonResponse({
        data: [
          block({ id: 'b1', domain: 'a.example', severity: 'suspend' }),
          block({ id: 'b2', domain: 'b.example', severity: 'silence' }),
          block({ id: 'b3', domain: 'c.example', severity: 'noop' }),
        ],
        nextMaxId: null,
      }),
    }))
    render(<DomainBlocksTab />)
    await screen.findByText('a.example')
    expect(screen.getByRole('button', { name: 'Unsuspend' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unsilence' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
  })
})

describe('DomainBlocksTab — severity filter', () => {
  it('filters the visible blocks by severity', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/admin/domain_blocks?limit=20': () => jsonResponse({
        data: [
          block({ id: 'b1', domain: 'suspended.example', severity: 'suspend' }),
          block({ id: 'b2', domain: 'silenced.example', severity: 'silence' }),
        ],
        nextMaxId: null,
      }),
    }))
    render(<DomainBlocksTab />)
    await screen.findByText('suspended.example')
    expect(screen.getByText('silenced.example')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Suspended' }))
    expect(screen.getByText('suspended.example')).toBeInTheDocument()
    expect(screen.queryByText('silenced.example')).not.toBeInTheDocument()
  })
})

describe('DomainBlocksTab — adding a block', () => {
  it('submits the form and refreshes the list', async () => {
    const fetchMock = defaultFetch({
      'POST /api/admin/domain_blocks': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<DomainBlocksTab />)
    await screen.findByText('No domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Block Domain' }))
    await userEvent.type(screen.getByPlaceholderText('example.com'), 'bad.example')
    await userEvent.selectOptions(screen.getByRole('combobox'), 'suspend')
    await userEvent.click(screen.getByLabelText('Reject media'))
    await userEvent.click(screen.getByRole('button', { name: 'Block Domain' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/admin/domain_blocks')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toMatchObject({
        domain: 'bad.example',
        severity: 'suspend',
        reject_media: true,
      })
    })
    expect(screen.queryByPlaceholderText('example.com')).not.toBeInTheDocument()
  })

  it('toggles the form visibility with the Cancel/+ Block Domain button', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<DomainBlocksTab />)
    await screen.findByText('No domain blocks configured')

    await userEvent.click(screen.getByRole('button', { name: '+ Block Domain' }))
    expect(screen.getByText('Block a Domain')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText('Block a Domain')).not.toBeInTheDocument()
  })
})

describe('DomainBlocksTab — deleting a block', () => {
  it('confirms and removes a block', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = defaultFetch({
      'GET /api/admin/domain_blocks?limit=20': () => jsonResponse({ data: [block()], nextMaxId: null }),
      'DELETE /api/admin/domain_blocks/b1': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<DomainBlocksTab />)
    await screen.findByText('spam.example')

    await userEvent.click(screen.getByRole('button', { name: 'Unsilence' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/domain_blocks/b1', expect.objectContaining({ method: 'DELETE' })))
  })

  it('does not delete when the confirm dialog is cancelled', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const fetchMock = defaultFetch({
      'GET /api/admin/domain_blocks?limit=20': () => jsonResponse({ data: [block()], nextMaxId: null }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<DomainBlocksTab />)
    await screen.findByText('spam.example')

    await userEvent.click(screen.getByRole('button', { name: 'Unsilence' }))
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/admin/domain_blocks/b1')).toBe(false)
  })
})

describe('DomainBlocksTab — pagination', () => {
  it('pages forward using the cursor', async () => {
    const fetchMock = defaultFetch({
      'GET /api/admin/domain_blocks?limit=20': () => jsonResponse({ data: [block()], nextMaxId: 'cursor-2' }),
      'GET /api/admin/domain_blocks?limit=20&max_id=cursor-2': () => jsonResponse({ data: [block({ id: 'b2', domain: 'next.example' })], nextMaxId: null }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<DomainBlocksTab />)
    await screen.findByText('spam.example')

    await userEvent.click(screen.getAllByRole('button', { name: 'Next →' })[0])
    expect(await screen.findByText('next.example')).toBeInTheDocument()
  })
})
