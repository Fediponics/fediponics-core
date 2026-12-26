// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ScanAlertsPanel } from './ScanAlertsPanel.tsx'
import { formatDateTime } from '../../lib/formatDate.ts'
import type { ScannerConfig } from './types.ts'

const SUCCESS_AT = '2026-12-19T08:00:00.000Z'
const ERROR_AT = '2026-12-19T08:13:00.000Z'
const at = (iso: string) => formatDateTime(new Date(iso))

function renderPanel(overrides: Partial<ScannerConfig>, isRateLimited = false) {
  const config = { last_run_at: SUCCESS_AT, last_run_error: null, last_run_service_errors: null, last_run_warnings: null, ...overrides } as ScannerConfig
  return render(<ScanAlertsPanel config={config} isRateLimited={isRateLimited} onClear={() => {}} />)
}

describe('ScanAlertsPanel', () => {
  it('dates a run error by the failed run, not the last successful one', () => {
    renderPanel({ last_run_error: 'Mastodon API timed out after 20s', last_run_error_at: ERROR_AT })
    expect(screen.getByText(`Scanner error (${at(ERROR_AT)}):`)).toBeInTheDocument()
    expect(screen.getByText('From last scan')).toBeInTheDocument()
    expect(screen.queryByText(new RegExp(at(SUCCESS_AT)))).not.toBeInTheDocument()
  })

  it('keeps older warnings under the successful run they came from', () => {
    renderPanel({ last_run_error: 'timed out', last_run_error_at: ERROR_AT, last_run_service_errors: ['IPQS unavailable'] })
    expect(screen.getByText(`From scan on ${at(SUCCESS_AT)}`)).toBeInTheDocument()
    expect(screen.getByText(`Scanner error (${at(ERROR_AT)}):`)).toBeInTheDocument()
  })

  it('shows the error without a time when none was recorded', () => {
    renderPanel({ last_run_error: 'boom' })
    expect(screen.getByText('Scanner error:')).toBeInTheDocument()
  })
})
