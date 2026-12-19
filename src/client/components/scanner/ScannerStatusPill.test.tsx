// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ScannerStatusPill } from './ScannerStatusPill.tsx'

describe('ScannerStatusPill', () => {
  it('is plain text without onClick', () => {
    render(<ScannerStatusPill scanning={false} enabled />)
    expect(screen.getByText('Running')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('is a toggle button with onClick, in every state', () => {
    const onClick = vi.fn()
    const { rerender } = render(<ScannerStatusPill scanning={false} enabled={false} onClick={onClick} pressed={false} />)
    const stopped = screen.getByRole('button', { name: 'Stopped' })
    expect(stopped).toHaveAttribute('aria-pressed', 'false')
    expect(stopped).toHaveAttribute('title', 'Show recent runs')
    fireEvent.click(stopped)
    expect(onClick).toHaveBeenCalledOnce()

    rerender(<ScannerStatusPill scanning enabled onClick={onClick} pressed />)
    expect(screen.getByRole('button', { name: 'Scanning…' })).toHaveAttribute('title', 'Hide recent runs')
  })
})
