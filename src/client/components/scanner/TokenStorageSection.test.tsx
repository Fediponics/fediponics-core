// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TokenStorageSection } from './TokenStorageSection.tsx'

describe('TokenStorageSection', () => {
  it('checks the "Store OAuth token" radio when ephemeralTokenMode is false', () => {
    render(<TokenStorageSection ephemeralTokenMode={false} setEphemeralTokenMode={vi.fn()} />)
    expect(screen.getByRole('radio', { name: /Store OAuth token/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Ephemeral/ })).not.toBeChecked()
  })

  it('checks the "Ephemeral" radio when ephemeralTokenMode is true', () => {
    render(<TokenStorageSection ephemeralTokenMode={true} setEphemeralTokenMode={vi.fn()} />)
    expect(screen.getByRole('radio', { name: /Ephemeral/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Store OAuth token/ })).not.toBeChecked()
  })

  it('calls setEphemeralTokenMode(true) when the Ephemeral option is selected', async () => {
    const setEphemeralTokenMode = vi.fn()
    render(<TokenStorageSection ephemeralTokenMode={false} setEphemeralTokenMode={setEphemeralTokenMode} />)
    await userEvent.click(screen.getByRole('radio', { name: /Ephemeral/ }))
    expect(setEphemeralTokenMode).toHaveBeenCalledWith(true)
  })

  it('calls setEphemeralTokenMode(false) when the Store option is selected', async () => {
    const setEphemeralTokenMode = vi.fn()
    render(<TokenStorageSection ephemeralTokenMode={true} setEphemeralTokenMode={setEphemeralTokenMode} />)
    await userEvent.click(screen.getByRole('radio', { name: /Store OAuth token/ }))
    expect(setEphemeralTokenMode).toHaveBeenCalledWith(false)
  })
})
