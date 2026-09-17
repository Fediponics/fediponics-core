// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import BotScannerApiAccessTab from './BotScannerApiAccessTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function renderTab(instanceUrl: string) {
  return render(
    <MemoryRouter>
      <BotScannerApiAccessTab instanceUrl={instanceUrl} />
    </MemoryRouter>
  )
}

describe('BotScannerApiAccessTab', () => {
  it('shows the page heading', () => {
    renderTab('https://mastodon.example.com')
    expect(screen.getByRole('heading', { name: 'Bot scanner API access' })).toBeInTheDocument()
  })

  it('links back to the instance-scoped bot scanner tab', () => {
    renderTab('https://mastodon.example.com')
    expect(screen.getByRole('link', { name: /Back to bot scanner/ })).toHaveAttribute('href', '/mastodon.example.com/bot_scanner')
  })

  it('falls back to the unscoped bot scanner link when instanceUrl is unparseable', () => {
    renderTab('not-a-url')
    expect(screen.getByRole('link', { name: /Back to bot scanner/ })).toHaveAttribute('href', '/bot_scanner')
  })

  it('includes the instance URL in the "create application" link', () => {
    renderTab('https://mastodon.example.com')
    expect(screen.getByRole('link', { name: 'https://mastodon.example.com/settings/applications/new' }))
      .toHaveAttribute('href', 'https://mastodon.example.com/settings/applications/new')
  })

  it('includes the X-Mastodon-Instance header in the curl example', () => {
    renderTab('https://mastodon.example.com')
    expect(screen.getByText(/X-Mastodon-Instance: https:\/\/mastodon\.example\.com/)).toBeInTheDocument()
  })

  it('copies the curl example and shows "Copied" temporarily', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    renderTab('https://mastodon.example.com')

    await userEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()

    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument(), { timeout: 3000 })
  })
})
