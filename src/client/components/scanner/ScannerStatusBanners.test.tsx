// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ScannerStatusBanners } from './ScannerStatusBanners.tsx'

const baseProps = {
  scannerNotice: null,
  scannerHasWrite: null as boolean | null,
  tokenUsername: null as string | null,
  currentUsername: null as string | null,
  configEnabled: true,
  writeCapableAvailable: false,
  isRateLimited: false,
  rateLimitedUntil: null as Date | null,
  onClearAlerts: vi.fn(),
}

describe('ScannerStatusBanners', () => {
  it('renders nothing when everything is healthy', () => {
    const { container } = render(<ScannerStatusBanners {...baseProps} />)
    expect(container).toBeEmptyDOMElement()
  })

  describe('scanner-disabled notice', () => {
    it('shows the disabled banner with the admin message', () => {
      render(<ScannerStatusBanners {...baseProps} scannerNotice={{ disabled: true, message: 'Under maintenance' }} />)
      expect(screen.getByText('Bot scanning is currently disabled')).toBeInTheDocument()
      expect(screen.getByText('Under maintenance')).toBeInTheDocument()
    })

    it('omits the message paragraph when message is empty', () => {
      render(<ScannerStatusBanners {...baseProps} scannerNotice={{ disabled: true, message: '' }} />)
      expect(screen.getByText('Bot scanning is currently disabled')).toBeInTheDocument()
    })

    it('does not show the banner when disabled is false', () => {
      render(<ScannerStatusBanners {...baseProps} scannerNotice={{ disabled: false, message: '' }} />)
      expect(screen.queryByText('Bot scanning is currently disabled')).not.toBeInTheDocument()
    })
  })

  describe('read-only token banner', () => {
    it('shows "Scanner is using" phrasing when config is already enabled', () => {
      render(<ScannerStatusBanners {...baseProps} scannerHasWrite={false} configEnabled={true} />)
      expect(screen.getByText(/Scanner is using a read-only token/)).toBeInTheDocument()
    })

    it('shows "Scanner is set to use" phrasing when config is not yet enabled', () => {
      render(<ScannerStatusBanners {...baseProps} scannerHasWrite={false} configEnabled={false} />)
      expect(screen.getByText(/Scanner is set to use a read-only token/)).toBeInTheDocument()
    })

    it('includes the token username when provided', () => {
      render(<ScannerStatusBanners {...baseProps} scannerHasWrite={false} tokenUsername="alice" />)
      expect(screen.getByText(/@alice/)).toBeInTheDocument()
    })

    it('links to the elevation flow when no write-capable token is available', () => {
      render(<ScannerStatusBanners {...baseProps} scannerHasWrite={false} writeCapableAvailable={false} />)
      const link = screen.getByRole('link', { name: 'Grant write access →' })
      expect(link).toHaveAttribute('href', expect.stringContaining('/auth/elevate'))
    })

    it('names the logged-in account in the elevation link when it matches the scanner token', () => {
      render(<ScannerStatusBanners {...baseProps} scannerHasWrite={false} tokenUsername="alice" currentUsername="alice" />)
      expect(screen.getByRole('link', { name: 'Grant write access to @alice →' })).toBeInTheDocument()
      expect(screen.queryByText(/a different account/)).not.toBeInTheDocument()
    })

    it('warns when the logged-in account differs from the scanner token', () => {
      render(<ScannerStatusBanners {...baseProps} scannerHasWrite={false} tokenUsername="alice" currentUsername="bob" />)
      expect(screen.getByText(/You're logged in as/)).toBeInTheDocument()
      expect(screen.getAllByText('@bob').length).toBeGreaterThan(0)
      expect(screen.getByRole('link', { name: 'Grant write access to @bob →' })).toBeInTheDocument()
    })

    it('points to API key settings instead of the elevation link when a write-capable token exists', () => {
      render(<ScannerStatusBanners {...baseProps} scannerHasWrite={false} writeCapableAvailable={true} />)
      expect(screen.queryByRole('link', { name: 'Grant write access →' })).not.toBeInTheDocument()
      expect(screen.getByText('API key settings')).toBeInTheDocument()
    })

    it('does not render when scannerHasWrite is true', () => {
      render(<ScannerStatusBanners {...baseProps} scannerHasWrite={true} />)
      expect(screen.queryByText(/read-only token/)).not.toBeInTheDocument()
    })

    it('does not render when scannerHasWrite is null (unknown)', () => {
      render(<ScannerStatusBanners {...baseProps} scannerHasWrite={null} />)
      expect(screen.queryByText(/read-only token/)).not.toBeInTheDocument()
    })
  })

  describe('rate-limit banner', () => {
    it('shows the paused message and time remaining', () => {
      vi.useFakeTimers({ now: Date.parse('2026-10-17T12:00:00Z') })
      // Unmount before restoring real timers, so the countdown's interval is
      // cleared by the fake clock that created it.
      const { unmount } = render(<ScannerStatusBanners {...baseProps} isRateLimited rateLimitedUntil={new Date(Date.now() + 90_000)} />)
      try {
        expect(screen.getByText('Scanner paused — rate limit')).toBeInTheDocument()
        expect(screen.getByText(/Resumes in 1m 30s/)).toBeInTheDocument()
      } finally {
        unmount()
        vi.useRealTimers()
      }
    })

    it('does not render when isRateLimited is true but rateLimitedUntil is null', () => {
      render(<ScannerStatusBanners {...baseProps} isRateLimited rateLimitedUntil={null} />)
      expect(screen.queryByText('Scanner paused — rate limit')).not.toBeInTheDocument()
    })

    it('calls onClearAlerts when Dismiss is clicked', async () => {
      const onClearAlerts = vi.fn()
      render(<ScannerStatusBanners {...baseProps} isRateLimited rateLimitedUntil={new Date(Date.now() + 5000)} onClearAlerts={onClearAlerts} />)
      await userEvent.click(screen.getByRole('button', { name: '✕ Dismiss' }))
      expect(onClearAlerts).toHaveBeenCalledOnce()
    })
  })

  it('renders multiple banners simultaneously when multiple conditions are true', () => {
    render(
      <ScannerStatusBanners
        {...baseProps}
        scannerNotice={{ disabled: true, message: '' }}
        scannerHasWrite={false}
        isRateLimited
        rateLimitedUntil={new Date(Date.now() + 5000)}
      />
    )
    expect(screen.getByText('Bot scanning is currently disabled')).toBeInTheDocument()
    expect(screen.getByText(/read-only token/)).toBeInTheDocument()
    expect(screen.getByText('Scanner paused — rate limit')).toBeInTheDocument()
  })
})
