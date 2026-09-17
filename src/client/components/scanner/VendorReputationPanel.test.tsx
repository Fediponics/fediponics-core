// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IpReputationPanel, EmailReputationPanel } from './VendorReputationPanel.tsx'
import type { IpReputationResult, EmailReputationResult } from './types.ts'

function ipRep(overrides: Partial<IpReputationResult> = {}): IpReputationResult {
  return {
    vendor: 'ipqs', fraud_score: 10, proxy: false, vpn: false, tor: false,
    bot_status: false, recent_abuse: false, country_code: null, isp: null, domain: null,
    ...overrides,
  }
}

function emailRep(overrides: Partial<EmailReputationResult> = {}): EmailReputationResult {
  return {
    fraud_score: 10, disposable: false, honeypot: false, spam_trap_score: 0,
    recent_abuse: false, leaked: false, valid: true,
    ...overrides,
  }
}

async function expand(nameRe: RegExp) {
  await userEvent.click(screen.getByRole('button', { name: nameRe }))
}

describe('IpReputationPanel', () => {
  it('renders nothing when reputation is null', () => {
    const { container } = render(<IpReputationPanel reputation={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('labels the vendor IPQualityScore for vendor "ipqs"', () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'ipqs' })} />)
    expect(screen.getByText('IPQualityScore IP reputation')).toBeInTheDocument()
  })

  it('labels the vendor AbuseIPDB for vendor "abuseipdb"', () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'abuseipdb' })} />)
    expect(screen.getByText('AbuseIPDB IP reputation')).toBeInTheDocument()
  })

  it('summarizes as clean when no flags fired and fraud score is low', () => {
    render(<IpReputationPanel reputation={ipRep({ fraud_score: 10 })} />)
    expect(screen.getByText(/clean/)).toBeInTheDocument()
  })

  it('does not summarize as clean when fraud score alone crosses the threshold', () => {
    // No boolean flags active, but a high fraud score is itself a red flag.
    render(<IpReputationPanel reputation={ipRep({ fraud_score: 40 })} />)
    expect(screen.queryByText(/clean/)).not.toBeInTheDocument()
  })

  it('lists active flags in the summary', () => {
    render(<IpReputationPanel reputation={ipRep({ proxy: true, vpn: true })} />)
    expect(screen.getByText(/proxy, vpn/)).toBeInTheDocument()
  })

  it('shows the fraud score and flag chips when expanded', async () => {
    render(<IpReputationPanel reputation={ipRep({ fraud_score: 77, bot_status: true })} />)
    await expand(/IP reputation/)
    expect(screen.getByText('77/100')).toBeInTheDocument()
    expect(screen.getByText('bot')).toBeInTheDocument()
    expect(screen.getByText('proxy')).toBeInTheDocument()
  })

  it('shows the country flag and code when present', async () => {
    render(<IpReputationPanel reputation={ipRep({ country_code: 'US' })} />)
    await expand(/IP reputation/)
    expect(screen.getByText(/US/)).toBeInTheDocument()
  })

  it('falls back to "unknown" for country when absent', async () => {
    // isp given so the only "unknown" on screen is the country fallback.
    render(<IpReputationPanel reputation={ipRep({ country_code: null, isp: 'Some ISP' })} />)
    await expand(/IP reputation/)
    expect(screen.getByText('unknown')).toBeInTheDocument()
  })

  it('prefers isp over domain, falling back to "unknown"', async () => {
    render(<IpReputationPanel reputation={ipRep({ isp: 'Some ISP', domain: 'example.net' })} />)
    await expand(/IP reputation/)
    expect(screen.getByText('Some ISP')).toBeInTheDocument()
    expect(screen.queryByText('example.net')).not.toBeInTheDocument()
  })

  it('falls back to domain when isp is absent', async () => {
    render(<IpReputationPanel reputation={ipRep({ isp: null, domain: 'example.net' })} />)
    await expand(/IP reputation/)
    expect(screen.getByText('example.net')).toBeInTheDocument()
  })

  it('shows the usage type row when present (AbuseIPDB)', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'abuseipdb', usage_type: 'Data Center/Web Hosting/Transit' })} />)
    await expand(/IP reputation/)
    expect(screen.getByText('usage')).toBeInTheDocument()
    expect(screen.getByText('Data Center/Web Hosting/Transit')).toBeInTheDocument()
  })

  it('omits the usage type row when absent (IPQS)', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'ipqs' })} />)
    await expand(/IP reputation/)
    expect(screen.queryByText('usage')).not.toBeInTheDocument()
  })

  it('shows abuse velocity when present (IPQS)', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'ipqs', abuse_velocity: 'high' })} />)
    await expand(/IP reputation/)
    expect(screen.getByText('abuse velocity')).toBeInTheDocument()
    expect(screen.getByText('high')).toBeInTheDocument()
  })

  it('shows report volume when present (AbuseIPDB)', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'abuseipdb', total_reports: 12, distinct_reporters: 4 })} />)
    await expand(/IP reputation/)
    expect(screen.getByText('reports')).toBeInTheDocument()
    expect(screen.getByText('12 from 4 users')).toBeInTheDocument()
  })

  it('shows mobile/crawler as neutral network context, not a red flag, and stays clean', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'ipqs', mobile: true, is_crawler: true, fraud_score: 0 })} />)
    // Neutral context, not a suspicious flag: the summary still reads "clean".
    expect(screen.getByText(/clean/)).toBeInTheDocument()
    await expand(/IP reputation/)
    expect(screen.getByText('network')).toBeInTheDocument()
    expect(screen.getByText('mobile')).toBeInTheDocument()
    expect(screen.getByText('crawler')).toBeInTheDocument()
  })

  it('omits the abuse rows when the fields are absent', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'ipqs' })} />)
    await expand(/IP reputation/)
    expect(screen.queryByText('abuse velocity')).not.toBeInTheDocument()
    expect(screen.queryByText('reports')).not.toBeInTheDocument()
  })

  it('shows the IP under an "IPs" row as an AbuseIPDB lookup link, labeled with the IP', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'abuseipdb' })} ip="203.0.113.7" />)
    await expand(/IP reputation/)
    expect(screen.getByText('IPs')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: '203.0.113.7' })
    expect(link).toHaveAttribute('href', 'https://www.abuseipdb.com/check/203.0.113.7')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('shows the IP under "IPs" as an IPQualityScore lookup link', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'ipqs' })} ip="203.0.113.7" />)
    await expand(/IP reputation/)
    const link = screen.getByRole('link', { name: '203.0.113.7' })
    expect(link).toHaveAttribute('href', 'https://www.ipqualityscore.com/free-ip-lookup-proxy-vpn-test/lookup/203.0.113.7')
  })

  it('explains via a tooltip that these are the account\'s current IPs, fetched live', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'abuseipdb' })} ip="203.0.113.7" />)
    await expand(/IP reputation/)
    expect(screen.getByLabelText(/currently stored on the Mastodon account/i)).toBeInTheDocument()
  })

  it('renders no IPs row when no IP is available', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'abuseipdb' })} />)
    await expand(/IP reputation/)
    expect(screen.queryByText('IPs')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('lists every IP in a single "IPs" row, most recent first, de-duplicated', async () => {
    render(<IpReputationPanel
      reputation={ipRep({ vendor: 'abuseipdb' })}
      ip="203.0.113.7"
      ips={['203.0.113.7', '198.51.100.9', '192.0.2.5']}
    />)
    await expand(/IP reputation/)
    expect(screen.getByText('IPs')).toBeInTheDocument()
    // Most-recent IP appears once (not duplicated).
    expect(screen.getAllByRole('link', { name: '203.0.113.7' })).toHaveLength(1)
    const other = screen.getByRole('link', { name: '198.51.100.9' })
    expect(other).toHaveAttribute('href', 'https://www.abuseipdb.com/check/198.51.100.9')
    expect(screen.getByRole('link', { name: '192.0.2.5' })).toBeInTheDocument()
  })

  it('shows the single IP in the "IPs" row when there is only one', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'ipqs' })} ip="203.0.113.7" ips={['203.0.113.7']} />)
    await expand(/IP reputation/)
    expect(screen.getByText('IPs')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: '203.0.113.7' })).toHaveLength(1)
  })

  it('lazily loads IPs via fetchAccountIps when the panel is opened', async () => {
    let calls = 0
    const fetchAccountIps = () => { calls++; return Promise.resolve({ ip: '198.51.100.9', ips: ['198.51.100.9', '192.0.2.5'] }) }
    render(<IpReputationPanel reputation={ipRep({ vendor: 'abuseipdb' })} fetchAccountIps={fetchAccountIps} />)
    // No fetch before the panel is opened.
    expect(calls).toBe(0)
    await expand(/IP reputation/)
    const link = await screen.findByRole('link', { name: '198.51.100.9' })
    expect(link).toHaveAttribute('href', 'https://www.abuseipdb.com/check/198.51.100.9')
    expect(await screen.findByRole('link', { name: '192.0.2.5' })).toBeInTheDocument()
    expect(calls).toBe(1)
    // Re-opening does not fetch again.
    await expand(/IP reputation/)
    await expand(/IP reputation/)
    expect(calls).toBe(1)
  })

  it('shows no IPs row when fetchAccountIps resolves to nothing', async () => {
    render(<IpReputationPanel reputation={ipRep({ vendor: 'ipqs' })} fetchAccountIps={() => Promise.resolve({ ip: null, ips: [] })} />)
    await expand(/IP reputation/)
    expect(screen.queryByText('IPs')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('renders fetched history when given an empty ips array (empty counts as no history)', async () => {
    const fetchAccountIps = () => Promise.resolve({ ip: '198.51.100.9', ips: ['198.51.100.9', '192.0.2.5'] })
    render(<IpReputationPanel reputation={ipRep({ vendor: 'abuseipdb' })} ips={[]} fetchAccountIps={fetchAccountIps} />)
    await expand(/IP reputation/)
    // The empty ips array must not suppress the fetched history links.
    expect(await screen.findByRole('link', { name: '198.51.100.9' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: '192.0.2.5' })).toBeInTheDocument()
  })
})

describe('EmailReputationPanel', () => {
  it('renders nothing when reputation is null', () => {
    const { container } = render(<EmailReputationPanel reputation={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('summarizes as clean when no flags and both scores are low', () => {
    render(<EmailReputationPanel reputation={emailRep({ fraud_score: 5, spam_trap_score: 5 })} />)
    expect(screen.getByText(/clean/)).toBeInTheDocument()
  })

  it('does not summarize as clean when only the spam trap score crosses the threshold', () => {
    render(<EmailReputationPanel reputation={emailRep({ fraud_score: 5, spam_trap_score: 40 })} />)
    expect(screen.queryByText(/clean/)).not.toBeInTheDocument()
  })

  it('lists active flags in the summary', () => {
    render(<EmailReputationPanel reputation={emailRep({ honeypot: true, leaked: true })} />)
    expect(screen.getByText(/honeypot, leaked/)).toBeInTheDocument()
  })

  it('shows both fraud score and spam trap score when expanded', async () => {
    render(<EmailReputationPanel reputation={emailRep({ fraud_score: 62, spam_trap_score: 33 })} />)
    await expand(/email reputation/)
    expect(screen.getByText('62/100')).toBeInTheDocument()
    expect(screen.getByText('33/100')).toBeInTheDocument()
  })
})
