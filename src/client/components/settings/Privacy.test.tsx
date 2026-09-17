// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Privacy from './Privacy.tsx'

beforeEach(() => localStorage.clear())

describe('Privacy', () => {
  it('defaults to demo mode off', () => {
    render(<Privacy />)
    expect(screen.getByRole('button', { name: 'Blur email mode: OFF' })).toBeInTheDocument()
  })

  it('reads an existing demoMode value from localStorage on mount', () => {
    localStorage.setItem('demoMode', '1')
    render(<Privacy />)
    expect(screen.getByRole('button', { name: 'Blur email mode: ON' })).toBeInTheDocument()
  })

  it('toggles demo mode on click and persists it to localStorage', async () => {
    render(<Privacy />)
    await userEvent.click(screen.getByRole('button', { name: 'Blur email mode: OFF' }))
    expect(screen.getByRole('button', { name: 'Blur email mode: ON' })).toBeInTheDocument()
    expect(localStorage.getItem('demoMode')).toBe('1')
  })

  it('toggles back off on a second click', async () => {
    localStorage.setItem('demoMode', '1')
    render(<Privacy />)
    await userEvent.click(screen.getByRole('button', { name: 'Blur email mode: ON' }))
    expect(screen.getByRole('button', { name: 'Blur email mode: OFF' })).toBeInTheDocument()
    expect(localStorage.getItem('demoMode')).toBe('0')
  })
})
