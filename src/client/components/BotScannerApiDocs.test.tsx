// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BotScannerApiDocs from './BotScannerApiDocs.tsx'

afterEach(() => vi.unstubAllGlobals())

describe('BotScannerApiDocs', () => {
  it('shows the page heading', () => {
    render(<BotScannerApiDocs instanceUrl="https://mastodon.example.com" />)
    expect(screen.getByRole('heading', { name: 'API access' })).toBeInTheDocument()
  })

  it('includes the instance URL in the "create application" link', () => {
    render(<BotScannerApiDocs instanceUrl="https://mastodon.example.com" />)
    expect(screen.getByRole('link', { name: 'https://mastodon.example.com/settings/applications/new' }))
      .toHaveAttribute('href', 'https://mastodon.example.com/settings/applications/new')
  })

  it('includes the X-Mastodon-Instance header in both curl examples', () => {
    render(<BotScannerApiDocs instanceUrl="https://mastodon.example.com" />)
    expect(screen.getAllByText(/X-Mastodon-Instance: https:\/\/mastodon\.example\.com/)).toHaveLength(2)
  })

  it('documents POST /onboarding/send for welcome posts in Ephemeral mode', () => {
    render(<BotScannerApiDocs />)
    expect(screen.getByRole('heading', { name: 'Welcome posts: POST /onboarding/send' })).toBeInTheDocument()
    expect(screen.getByText(/\/onboarding\/send \\/)).toBeInTheDocument()
    expect(screen.getByText(/posted as the account whose token makes the call/)).toBeInTheDocument()
  })

  it('uses a placeholder instance, not a link, without a signed-in instance', () => {
    render(<BotScannerApiDocs />)
    expect(screen.getAllByText(/X-Mastodon-Instance: https:\/\/your\.instance/)).toHaveLength(2)
    expect(screen.getByText('https://your.instance/settings/applications/new')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /your\.instance/ })).not.toBeInTheDocument()
  })

  it('copies the curl example and shows "Copied" temporarily', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    render(<BotScannerApiDocs instanceUrl="https://mastodon.example.com" />)

    await userEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()

    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument(), { timeout: 3000 })
  })
})
