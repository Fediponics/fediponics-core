// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
// Tests the core shell itself, so it bypasses the saas_else_core alias.
// eslint-disable-next-line seam/use-alias-for-overridden
import BotScannerApiDocsPage from './BotScannerApiDocs.tsx'

function renderPage(auth: { authenticated: boolean; instance_url?: string }) {
  return render(<MemoryRouter><BotScannerApiDocsPage auth={auth} /></MemoryRouter>)
}

describe('BotScannerApiDocsPage (core)', () => {
  it('shows the docs to a logged-out visitor, linking back home', () => {
    renderPage({ authenticated: false })
    expect(screen.getByRole('heading', { name: 'Bot scanner API access' })).toBeInTheDocument()
    expect(screen.getByText(/X-Mastodon-Instance: https:\/\/your\.instance/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/')
  })

  it('links a signed-in user back to their bot scanner', () => {
    renderPage({ authenticated: true, instance_url: 'https://mastodon.example.com' })
    expect(screen.getByRole('link', { name: 'Back to bot scanner' })).toHaveAttribute('href', '/mastodon.example.com/bot_scanner')
  })

  it('links home when the instance URL cannot be parsed', () => {
    renderPage({ authenticated: true, instance_url: 'not a url' })
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/')
  })
})
