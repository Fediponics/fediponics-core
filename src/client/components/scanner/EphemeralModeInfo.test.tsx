// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { EphemeralModeInfo } from './EphemeralModeInfo.tsx'

function renderInfo() {
  return render(
    <MemoryRouter>
      <EphemeralModeInfo />
    </MemoryRouter>
  )
}

describe('EphemeralModeInfo', () => {
  it('renders the ephemeral mode heading', () => {
    renderInfo()
    expect(screen.getByText('Ephemeral mode is on')).toBeInTheDocument()
  })

  it('links to the public API docs page', () => {
    renderInfo()
    const link = screen.getByRole('link', { name: /API access docs/ })
    expect(link).toHaveAttribute('href', '/bot-scanner-api')
  })
})
