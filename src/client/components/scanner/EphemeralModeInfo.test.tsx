// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { EphemeralModeInfo } from './EphemeralModeInfo.tsx'

function renderInfo(instanceUrl: string) {
  return render(
    <MemoryRouter>
      <EphemeralModeInfo instanceUrl={instanceUrl} />
    </MemoryRouter>
  )
}

describe('EphemeralModeInfo', () => {
  it('renders the ephemeral mode heading', () => {
    renderInfo('https://mastodon.example')
    expect(screen.getByText('Ephemeral mode is on')).toBeInTheDocument()
  })

  it('links to the API docs using the instance hostname', () => {
    renderInfo('https://mastodon.example')
    const link = screen.getByRole('link', { name: /API access docs/ })
    expect(link).toHaveAttribute('href', '/mastodon.example/bot_scanner/api-access')
  })

  it('falls back to empty hostname for an invalid URL', () => {
    renderInfo('not-a-url')
    const link = screen.getByRole('link', { name: /API access docs/ })
    expect(link).toHaveAttribute('href', '//bot_scanner/api-access')
  })
})
