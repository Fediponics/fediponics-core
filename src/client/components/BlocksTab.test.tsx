// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import BlocksTab from './BlocksTab.tsx'
import { blockSection } from '../lib/blockSections.ts'

vi.mock('./FederationTab.tsx', () => ({ default: () => <p>domain blocks</p> }))
vi.mock('./EmailDomainBlocksTab.tsx', () => ({ default: () => <p>email blocks</p> }))
vi.mock('./IpBlocksTab.tsx', () => ({ default: () => <p>ip blocks</p> }))

const renderAt = (section: ReturnType<typeof blockSection>) =>
  render(<MemoryRouter><BlocksTab instanceHost="mastodon.example" section={section} /></MemoryRouter>)

describe('BlocksTab', () => {
  it('shows the chosen list and marks its section current', () => {
    renderAt('email')
    expect(screen.getByText('email blocks')).toBeInTheDocument()
    expect(screen.queryByText('domain blocks')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Email domains' })).toHaveAttribute('aria-current', 'page')
  })

  it('links each section under the instance', () => {
    renderAt('domains')
    expect(screen.getByRole('link', { name: 'IP addresses' })).toHaveAttribute('href', '/mastodon.example/blocks/ip')
  })

  it('falls back to domains for a missing or unknown section', () => {
    expect(blockSection(undefined)).toBe('domains')
    expect(blockSection('nope')).toBe('domains')
    expect(blockSection('ip')).toBe('ip')
  })
})
