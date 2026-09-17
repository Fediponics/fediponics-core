// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PermissionBadge } from './PermissionBadge.tsx'

describe('PermissionBadge', () => {
  it('renders a "Read-only mode" link when the scope has no write access', () => {
    render(<PermissionBadge scope="read" onManage={vi.fn()} />)
    const link = screen.getByRole('link', { name: 'Read-only mode' })
    expect(link).toHaveAttribute('href', expect.stringContaining('/auth/elevate'))
  })

  it('renders a "Read + write mode" button when the scope has write access', () => {
    render(<PermissionBadge scope="read write" onManage={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Read + write mode' })).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('treats admin:write as write access', () => {
    render(<PermissionBadge scope="admin:read admin:write" onManage={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Read + write mode' })).toBeInTheDocument()
  })

  it('calls onManage when the write-mode button is clicked', async () => {
    const onManage = vi.fn()
    render(<PermissionBadge scope="write" onManage={onManage} />)
    await userEvent.click(screen.getByRole('button', { name: 'Read + write mode' }))
    expect(onManage).toHaveBeenCalledOnce()
  })

  it('does not render a button when read-only (nothing to click through onManage)', () => {
    render(<PermissionBadge scope="" onManage={vi.fn()} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
