// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
// Unit-testing the core implementation specifically — intentionally bypasses
// the saas_else_core alias used by app code (which would pull in the SaaS override).
// eslint-disable-next-line seam/use-alias-for-overridden
import AppSettingsTab from './AppSettingsTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body, text: async () => JSON.stringify(body) }
}

function settings(overrides: Record<string, unknown> = {}) {
  return {
    signup_mode: 'open',
    bot_scanner_disabled: false,
    bot_scanner_disabled_message: '',
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (url === '/api/app/settings') return jsonResponse(settings())
    return jsonResponse({}, false)
  })
}

describe('AppSettingsTab — loading & error', () => {
  it('shows a loading state before settings resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<AppSettingsTab myAppRole="owner" />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows an error when the request fails', async () => {
    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/app/settings': () => jsonResponse({}, false) }))
    render(<AppSettingsTab myAppRole="owner" />)
    expect(await screen.findByText('{}')).toBeInTheDocument()
  })
})

describe('AppSettingsTab — signup mode', () => {
  it('shows the signup mode buttons and current description', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppSettingsTab myAppRole="owner" />)
    expect(await screen.findByText('Signup Mode')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Closed' })).toBeInTheDocument()
    expect(screen.getByText('Anyone with a staff role on a Mastodon instance can sign in.')).toBeInTheDocument()
  })

  it('renders extra signup modes, labels, and descriptions when provided', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(
      <AppSettingsTab
        myAppRole="owner"
        extraSignupModes={['invite_only']}
        extraSignupModeLabels={{ invite_only: 'Invite only' }}
        extraSignupModeDescriptions={{ invite_only: 'New users need an invite token to sign in.' }}
      />
    )
    await screen.findByText('Signup Mode')
    expect(screen.getByRole('button', { name: 'Invite only' })).toBeInTheDocument()
  })

  it('changes the signup mode when an admin clicks a different mode', async () => {
    const fetchMock = defaultFetch({
      'PUT /api/app/settings': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppSettingsTab myAppRole="admin" />)
    await screen.findByText('Signup Mode')

    await userEvent.click(screen.getByRole('button', { name: 'Closed' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/app/settings' && (init as RequestInit | undefined)?.method === 'PUT')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ signup_mode: 'closed' })
    })
    expect(screen.getByText('No new users can sign in.')).toBeInTheDocument()
  })

  it('disables signup mode buttons for a plain user', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppSettingsTab myAppRole="user" />)
    await screen.findByText('Signup Mode')
    expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Closed' })).toBeDisabled()
  })
})

describe('AppSettingsTab — bot scanner', () => {
  it('shows the collapsed status text and expands on click', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppSettingsTab myAppRole="owner" />)
    await screen.findByText('Bot Scanner')
    expect(screen.getByText('Running normally')).toBeInTheDocument()

    await userEvent.click(screen.getByText('Bot Scanner'))
    expect(screen.getByText('Disable all bot scanners')).toBeInTheDocument()
    expect(screen.queryByText('Running normally')).not.toBeInTheDocument()
  })

  it('shows the disabled notice status when the scanner is disabled', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/app/settings': () => jsonResponse(settings({ bot_scanner_disabled: true })),
    }))
    render(<AppSettingsTab myAppRole="owner" />)
    expect(await screen.findByText('Disabled — notice is active')).toBeInTheDocument()
  })

  it('toggles the scanner disabled switch', async () => {
    const fetchMock = defaultFetch({
      'PUT /api/app/settings': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppSettingsTab myAppRole="owner" />)
    await screen.findByText('Bot Scanner')
    await userEvent.click(screen.getByText('Bot Scanner'))

    await userEvent.click(screen.getByRole('button', { name: '' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/app/settings' && (init as RequestInit | undefined)?.method === 'PUT')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ bot_scanner_disabled: true, bot_scanner_disabled_message: '' })
    })
  })

  it('reverts the toggle if the save fails', async () => {
    vi.spyOn(window, 'alert').mockImplementation(() => {})
    const fetchMock = defaultFetch({
      'PUT /api/app/settings': () => jsonResponse({}, false),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppSettingsTab myAppRole="owner" />)
    await screen.findByText('Bot Scanner')
    await userEvent.click(screen.getByText('Bot Scanner'))

    await userEvent.click(screen.getByRole('button', { name: '' }))
    await waitFor(() => expect(screen.getByText('Bot scanners run normally for all accounts.')).toBeInTheDocument())
  })

  it('updates the character count and saves the notice message', async () => {
    const fetchMock = defaultFetch({
      'PUT /api/app/settings': () => jsonResponse({}),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppSettingsTab myAppRole="owner" />)
    await screen.findByText('Bot Scanner')
    await userEvent.click(screen.getByText('Bot Scanner'))

    const textarea = screen.getByPlaceholderText(/Bot scanning is temporarily disabled/)
    await userEvent.type(textarea, 'down for maintenance')
    expect(screen.getByText('20/500')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Save message' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/app/settings' && (init as RequestInit | undefined)?.method === 'PUT')
      expect(call).toBeDefined()
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ bot_scanner_disabled: false, bot_scanner_disabled_message: 'down for maintenance' })
    })
  })

  it('disables scanner controls for a plain user', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<AppSettingsTab myAppRole="user" />)
    await screen.findByText('Bot Scanner')
    await userEvent.click(screen.getByText('Bot Scanner'))
    expect(screen.getByPlaceholderText(/Bot scanning is temporarily disabled/)).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save message' })).toBeDisabled()
  })
})
