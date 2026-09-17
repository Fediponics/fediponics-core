// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IpqsConfigSection } from './IpqsConfigSection.tsx'
import type { IpqsEmailState, IpqsIpState } from './types.ts'

function emailState(overrides: Partial<IpqsEmailState> = {}): IpqsEmailState {
  return {
    honeypotEnabled: false, honeypotScore: 10,
    spamTrapEnabled: false, spamTrapScore: 10,
    disposableEnabled: false, disposableScore: 10,
    fraudEnabled: false, fraudBands: [],
    recentAbuseEnabled: false, recentAbuseScore: 10,
    leakedEnabled: false, leakedScore: 10,
    ...overrides,
  }
}

function ipState(overrides: Partial<IpqsIpState> = {}): IpqsIpState {
  return {
    botEnabled: false, botScore: 10,
    fraudEnabled: false, fraudBands: [],
    proxyEnabled: false, proxyScore: 10,
    vpnEnabled: false, vpnScore: 10,
    recentAbuseEnabled: false, recentAbuseScore: 10,
    countryEnabled: false, countryEntries: [], countryDefaultScore: null,
    ...overrides,
  }
}

function renderSection(overrides: Record<string, unknown> = {}) {
  const props = {
    ipVendor: 'ipqs' as const,
    setIpVendor: vi.fn(),
    ipqsHasKey: false,
    ipqsMaskedKey: null,
    ipqsEnabled: false,
    setIpqsEnabled: vi.fn(),
    ipqsKeyInput: '',
    setIpqsKeyInput: vi.fn(),
    ipqsSaving: false,
    ipqsError: null,
    saveIpqsKey: vi.fn(),
    removeIpqsKey: vi.fn(),
    abuseipdbHasKey: false,
    abuseipdbMaskedKey: null,
    abuseipdbEnabled: false,
    setAbuseipdbEnabled: vi.fn(),
    abuseipdbKeyInput: '',
    setAbuseipdbKeyInput: vi.fn(),
    abuseipdbSaving: false,
    abuseipdbError: null,
    saveAbuseipdbKey: vi.fn(),
    removeAbuseipdbKey: vi.fn(),
    ipqsEmail: emailState(),
    setIpqsEmail: vi.fn(),
    ipqsIp: ipState(),
    setIpqsIp: vi.fn(),
    ...overrides,
  }
  const utils = render(<IpqsConfigSection {...props} />)
  return { ...utils, ...props }
}

describe('IpqsConfigSection — vendor selector', () => {
  it('switches vendor when AbuseIPDB is clicked', async () => {
    const { setIpVendor } = renderSection()
    await userEvent.click(screen.getByRole('button', { name: 'AbuseIPDB' }))
    expect(setIpVendor).toHaveBeenCalledWith('abuseipdb')
  })

  it('shows the IPQS panel by default', () => {
    renderSection()
    expect(screen.getByPlaceholderText('Paste API key here…')).toBeInTheDocument()
    expect(screen.getAllByText(/IPQualityScore/).length).toBeGreaterThan(0)
  })

  it('shows the AbuseIPDB panel when selected', () => {
    renderSection({ ipVendor: 'abuseipdb' })
    expect(screen.getByText(/Free accounts include 1,000 requests\/day/)).toBeInTheDocument()
  })
})

describe('IpqsConfigSection — IPQS key management', () => {
  it('shows a prompt placeholder with no key yet', () => {
    renderSection({ ipqsHasKey: false })
    expect(screen.getByPlaceholderText('Paste API key here…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument()
  })

  it('shows the masked key placeholder and a Remove button once a key exists', () => {
    renderSection({ ipqsHasKey: true, ipqsMaskedKey: 'sk-***abcd' })
    expect(screen.getByPlaceholderText('Current key: sk-***abcd')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
  })

  it('disables Save key until input is non-empty', async () => {
    renderSection({ ipqsKeyInput: '' })
    expect(screen.getByRole('button', { name: 'Save key' })).toBeDisabled()
  })

  it('calls saveIpqsKey when Save key is clicked', async () => {
    const { saveIpqsKey } = renderSection({ ipqsKeyInput: 'new-key' })
    await userEvent.click(screen.getByRole('button', { name: 'Save key' }))
    expect(saveIpqsKey).toHaveBeenCalledOnce()
  })

  it('shows "Saving…" while saving', () => {
    renderSection({ ipqsKeyInput: 'x', ipqsSaving: true })
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
  })

  it('surfaces a save error under the IPQS key input', () => {
    renderSection({ ipqsError: 'IPQS API key looks malformed' })
    expect(screen.getByRole('alert')).toHaveTextContent('IPQS API key looks malformed')
  })

  it('surfaces a save error under the AbuseIPDB key input', () => {
    renderSection({ ipVendor: 'abuseipdb', abuseipdbError: 'AbuseIPDB API key looks malformed (expected ~80 characters)' })
    expect(screen.getByRole('alert')).toHaveTextContent('AbuseIPDB API key looks malformed')
  })

  it('calls removeIpqsKey when Remove is clicked', async () => {
    const { removeIpqsKey } = renderSection({ ipqsHasKey: true, ipqsMaskedKey: 'x' })
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(removeIpqsKey).toHaveBeenCalledOnce()
  })

  it('calls setIpqsKeyInput as the user types', async () => {
    const { setIpqsKeyInput } = renderSection()
    await userEvent.type(screen.getByPlaceholderText('Paste API key here…'), 'x')
    expect(setIpqsKeyInput).toHaveBeenCalledWith('x')
  })
})

describe('IpqsConfigSection — IPQS enable toggle', () => {
  it('is hidden until a key is configured', () => {
    renderSection({ ipqsHasKey: false })
    expect(screen.queryByText(/scoring and IP reputation checks active/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Checks paused/)).not.toBeInTheDocument()
  })

  it('shows the active message when enabled', () => {
    renderSection({ ipqsHasKey: true, ipqsMaskedKey: 'x', ipqsEnabled: true })
    expect(screen.getByText('Email fraud scoring and IP reputation checks active.')).toBeInTheDocument()
  })

  it('shows the paused message when disabled', () => {
    renderSection({ ipqsHasKey: true, ipqsMaskedKey: 'x', ipqsEnabled: false })
    expect(screen.getByText('Checks paused — key stays saved, just not used.')).toBeInTheDocument()
  })

  it('calls setIpqsEnabled when toggled', async () => {
    const { setIpqsEnabled } = renderSection({ ipqsHasKey: true, ipqsMaskedKey: 'x', ipqsEnabled: false })
    const toggle = screen.getAllByRole('button', { name: '' })[0]
    await userEvent.click(toggle)
    expect(setIpqsEnabled).toHaveBeenCalledWith(true)
  })
})

describe('IpqsConfigSection — signal breakdown', () => {
  it('is hidden when there is no key', () => {
    renderSection({ ipqsHasKey: false, ipqsEnabled: false })
    expect(screen.queryByText('Composite fraud score')).not.toBeInTheDocument()
  })

  it('is hidden when the key is disabled', () => {
    renderSection({ ipqsHasKey: true, ipqsMaskedKey: 'x', ipqsEnabled: false })
    expect(screen.queryByText('Composite fraud score')).not.toBeInTheDocument()
  })

  it('shows the composite and individual signal groups when key + enabled', () => {
    renderSection({ ipqsHasKey: true, ipqsMaskedKey: 'x', ipqsEnabled: true })
    expect(screen.getByText('Composite fraud score')).toBeInTheDocument()
    expect(screen.getByText('Individual signals')).toBeInTheDocument()
  })

  it('shows IPQS-specific email checks for the ipqs vendor', async () => {
    renderSection({ ipqsHasKey: true, ipqsMaskedKey: 'x', ipqsEnabled: true })
    await userEvent.click(screen.getByText('Individual signals'))
    expect(screen.getByText('IPQS Email Checks')).toBeInTheDocument()
    expect(screen.getByText('IPQS IP Checks')).toBeInTheDocument()
  })

  it('omits email checks for the abuseipdb vendor', async () => {
    renderSection({ ipVendor: 'abuseipdb', abuseipdbHasKey: true, abuseipdbMaskedKey: 'x', abuseipdbEnabled: true })
    await userEvent.click(screen.getByText('Individual signals'))
    expect(screen.queryByText('IPQS Email Checks')).not.toBeInTheDocument()
    expect(screen.getByText('AbuseIPDB IP Checks')).toBeInTheDocument()
  })

  it('toggles a signal via setIpqsEmail', async () => {
    const setIpqsEmail = vi.fn()
    renderSection({ ipqsHasKey: true, ipqsMaskedKey: 'x', ipqsEnabled: true, setIpqsEmail })
    await userEvent.click(screen.getByText('Individual signals'))
    const row = screen.getByText('Honeypot / spam trap').closest('.px-3.py-2') as HTMLElement
    await userEvent.click(within(row).getByRole('button'))
    expect(setIpqsEmail).toHaveBeenCalled()
    const updater = setIpqsEmail.mock.calls[0][0]
    expect(typeof updater).toBe('function')
    expect(updater(emailState())).toEqual(expect.objectContaining({ honeypotEnabled: true }))
  })
})
