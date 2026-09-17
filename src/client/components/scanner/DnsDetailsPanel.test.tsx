// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DnsDetailsPanel } from './DnsDetailsPanel.tsx'
import type { DomainDnsResult, DomainRdapData } from '../../../shared/scanner-dns-types.ts'

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString()
}

function rdap(overrides: Partial<DomainRdapData> = {}): DomainRdapData {
  return {
    registration_date: daysAgoIso(10),
    expiration_date: null,
    last_changed_date: null,
    registrar: null,
    status: [],
    dnssec: false,
    ...overrides,
  }
}

function dns(overrides: Partial<DomainDnsResult> = {}): DomainDnsResult {
  return {
    domain: 'example.com',
    hasMx: true,
    delegatesToDisposable: false,
    records: [{ exchange: 'mx.example.com', priority: 10, isDisposable: false }],
    spf: 'strict',
    dmarc: 'strict',
    rdap: rdap(),
    ...overrides,
  }
}

describe('DnsDetailsPanel', () => {
  it('renders nothing when dns is null', () => {
    const { container } = render(<DnsDetailsPanel dns={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows a collapsed summary line with domain, MX count, SPF, and DMARC', () => {
    render(<DnsDetailsPanel dns={dns({ domain: 'spammer.test' })} />)
    expect(screen.getByText(/DNS for spammer\.test/)).toBeInTheDocument()
    expect(screen.getByText(/MX \(1\)/)).toBeInTheDocument()
    expect(screen.getByText(/SPF strict/)).toBeInTheDocument()
    expect(screen.getByText(/DMARC strict/)).toBeInTheDocument()
  })

  it('shows "—" for MX count when hasMx is false', () => {
    render(<DnsDetailsPanel dns={dns({ hasMx: false, records: [] })} />)
    expect(screen.getByText(/MX —/)).toBeInTheDocument()
  })

  it('does not show the detail body until expanded', () => {
    render(<DnsDetailsPanel dns={dns()} />)
    expect(screen.queryByText('MX records')).not.toBeInTheDocument()
  })

  it('expands to show MX records, SPF/DMARC, and registration on click', async () => {
    render(<DnsDetailsPanel dns={dns()} />)
    await userEvent.click(screen.getByRole('button'))
    expect(screen.getByText('MX records')).toBeInTheDocument()
    expect(screen.getByText('mx.example.com')).toBeInTheDocument()
    expect(screen.getByText('Registration')).toBeInTheDocument()
  })

  it('collapses again on a second click', async () => {
    render(<DnsDetailsPanel dns={dns()} />)
    const button = screen.getByRole('button')
    await userEvent.click(button)
    await userEvent.click(button)
    expect(screen.queryByText('MX records')).not.toBeInTheDocument()
  })

  it('flags a disposable MX exchange', async () => {
    render(<DnsDetailsPanel dns={dns({ records: [{ exchange: 'mx.mailinator.com', priority: 5, isDisposable: true }] })} />)
    await userEvent.click(screen.getByRole('button'))
    expect(screen.getByText('disposable')).toBeInTheDocument()
    expect(screen.getByText('mx.mailinator.com')).toHaveClass('text-red-700')
  })

  it('shows a no-MX-records message when there are none', async () => {
    render(<DnsDetailsPanel dns={dns({ hasMx: false, records: [] })} />)
    await userEvent.click(screen.getByRole('button'))
    expect(screen.getByText('No MX records (cannot receive email)')).toBeInTheDocument()
  })

  it('shows age "n/a" in the summary when there is no rdap data', () => {
    render(<DnsDetailsPanel dns={dns({ rdap: null })} />)
    expect(screen.getByText('age n/a')).toBeInTheDocument()
  })

  it('shows the age summary when RDAP registration data is present', () => {
    render(<DnsDetailsPanel dns={dns({ rdap: rdap({ registration_date: daysAgoIso(10) }) })} />)
    expect(screen.getByText('10d')).toBeInTheDocument()
  })

  it('shows "today" for a registration date within the last day', () => {
    render(<DnsDetailsPanel dns={dns({ rdap: rdap({ registration_date: daysAgoIso(0) }) })} />)
    expect(screen.getByText('today')).toBeInTheDocument()
  })

  it('shows a months label for a registration older than 30 days', () => {
    render(<DnsDetailsPanel dns={dns({ rdap: rdap({ registration_date: daysAgoIso(90) }) })} />)
    expect(screen.getByText('3mo')).toBeInTheDocument()
  })

  it('shows a years label for a registration older than 365 days', () => {
    render(<DnsDetailsPanel dns={dns({ rdap: rdap({ registration_date: daysAgoIso(730) }) })} />)
    expect(screen.getByText('2.0y')).toBeInTheDocument()
  })

  it('shows "Registration" as n/a when RDAP exists but has no registration date', async () => {
    render(<DnsDetailsPanel dns={dns({ rdap: rdap({ registration_date: null }) })} />)
    await userEvent.click(screen.getByRole('button'))
    expect(screen.getByText('n/a')).toBeInTheDocument()
  })

  it('explains "not published" when there is no RDAP data at all', async () => {
    render(<DnsDetailsPanel dns={dns({ rdap: null })} />)
    await userEvent.click(screen.getByRole('button'))
    expect(screen.getByText(/No RDAP registration data is published/)).toBeInTheDocument()
  })

  it('explains "RDAP returned no registration date" via a tooltip when RDAP exists but lacks one', async () => {
    render(<DnsDetailsPanel dns={dns({ rdap: rdap({ registration_date: null }) })} />)
    await userEvent.click(screen.getByRole('button'))
    // Shown both in the collapsed-summary "age n/a" span and the expanded
    // Registration row's "n/a" value — assert on the latter specifically.
    expect(screen.getByText('n/a')).toHaveAttribute('title', 'RDAP returned no registration date for this domain')
  })

  it('shows expiration, last-changed, registrar, and status when present', async () => {
    render(<DnsDetailsPanel dns={dns({
      rdap: rdap({
        expiration_date: daysAgoIso(-30),
        last_changed_date: daysAgoIso(5),
        registrar: 'Example Registrar Inc.',
        status: ['client transfer prohibited', 'active'],
      }),
    })} />)
    await userEvent.click(screen.getByRole('button'))
    expect(screen.getByText('expires')).toBeInTheDocument()
    expect(screen.getByText('last changed')).toBeInTheDocument()
    expect(screen.getByText('Example Registrar Inc.')).toBeInTheDocument()
    expect(screen.getByText('client transfer prohibited, active')).toBeInTheDocument()
  })

  it('shows DNSSEC enabled/disabled based on rdap.dnssec', async () => {
    render(<DnsDetailsPanel dns={dns({ rdap: rdap({ dnssec: true }) })} />)
    await userEvent.click(screen.getByRole('button'))
    expect(screen.getByText('enabled')).toBeInTheDocument()
  })

  it('applies the compact wrapper styling when compact=true', () => {
    const { container } = render(<DnsDetailsPanel dns={dns()} compact />)
    expect(container.firstChild).toHaveClass('border', 'rounded-md')
  })
})
