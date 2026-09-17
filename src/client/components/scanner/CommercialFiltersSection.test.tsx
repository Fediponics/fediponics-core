// @vitest-environment jsdom
import { useState } from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CommercialFiltersSection } from './CommercialFiltersSection.tsx'
import type { CommercialKeywordListConfig } from '../../../shared/scanner-defaults.ts'
import { DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS } from '../../../shared/scanner-defaults.ts'

function list(overrides: Partial<CommercialKeywordListConfig> = {}): CommercialKeywordListConfig {
  return { code: 'en', label: 'English', enabled: true, score: 12, custom: null, ...overrides }
}

function Harness(init: Partial<{
  paymentDomainsEnabled: boolean; useCustomPaymentDomains: boolean; paymentDomainListText: string
  commercialDomainsEnabled: boolean
  keywordLists: CommercialKeywordListConfig[]
}> = {}) {
  const [paymentDomainsEnabled, setPaymentDomainsEnabled] = useState(init.paymentDomainsEnabled ?? true)
  const [paymentDomainsScore, setPaymentDomainsScore] = useState(20)
  const [useCustomPaymentDomains, setUseCustomPaymentDomains] = useState(init.useCustomPaymentDomains ?? false)
  const [paymentDomainListText, setPaymentDomainListText] = useState(init.paymentDomainListText ?? '')

  const [commercialDomainsEnabled, setCommercialDomainsEnabled] = useState(init.commercialDomainsEnabled ?? false)
  const [commercialDomainsScore, setCommercialDomainsScore] = useState(15)
  const [useCustomCommercialDomains, setUseCustomCommercialDomains] = useState(false)
  const [commercialDomainListText, setCommercialDomainListText] = useState('')

  const [keywordLists, setKeywordLists] = useState<CommercialKeywordListConfig[]>(init.keywordLists ?? [])

  return (
    <CommercialFiltersSection
      paymentDomainsEnabled={paymentDomainsEnabled} setPaymentDomainsEnabled={setPaymentDomainsEnabled}
      paymentDomainsScore={paymentDomainsScore} setPaymentDomainsScore={setPaymentDomainsScore}
      useCustomPaymentDomains={useCustomPaymentDomains} setUseCustomPaymentDomains={setUseCustomPaymentDomains}
      paymentDomainListText={paymentDomainListText} setPaymentDomainListText={setPaymentDomainListText}
      commercialDomainsEnabled={commercialDomainsEnabled} setCommercialDomainsEnabled={setCommercialDomainsEnabled}
      commercialDomainsScore={commercialDomainsScore} setCommercialDomainsScore={setCommercialDomainsScore}
      useCustomCommercialDomains={useCustomCommercialDomains} setUseCustomCommercialDomains={setUseCustomCommercialDomains}
      commercialDomainListText={commercialDomainListText} setCommercialDomainListText={setCommercialDomainListText}
      keywordLists={keywordLists} setKeywordLists={setKeywordLists}
      filterText=""
    />
  )
}

describe('CommercialFiltersSection — payment domain custom list', () => {
  it('shows the default-list summary and no textarea when custom is off', () => {
    render(<Harness />)
    expect(screen.getByText(`Default list (${DEFAULT_PAYMENT_DOMAINS.length} domains)`)).toBeInTheDocument()
    expect(screen.queryByPlaceholderText(/paypal.com/)).not.toBeInTheDocument()
  })

  it('turning custom on preserves the existing text and reveals the textarea', async () => {
    render(<Harness paymentDomainListText="preserved.com" />)
    const row = (screen.getByText(/Default list \(/) as HTMLElement).parentElement as HTMLElement
    await userEvent.click(within(row).getByRole('button'))
    const textarea = screen.getByPlaceholderText(/paypal.com/) as HTMLTextAreaElement
    expect(textarea.value).toBe('preserved.com')
  })

  it('Reset to default restores the default list and turns custom off', async () => {
    render(<Harness useCustomPaymentDomains paymentDomainListText="only-one.com" />)
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(screen.getByText(`Default list (${DEFAULT_PAYMENT_DOMAINS.length} domains)`)).toBeInTheDocument()
  })
})

describe('CommercialFiltersSection — commercial domain list', () => {
  it('shows the default-list summary when the signal is enabled', () => {
    render(<Harness commercialDomainsEnabled />)
    expect(screen.getByText(`Default list (${DEFAULT_COMMERCIAL_DOMAINS.length} domains)`)).toBeInTheDocument()
  })
})

describe('CommercialFiltersSection — keyword lists', () => {
  // Custom (non-built-in) codes so each row exposes a remove control.
  const custom = (code: string, label: string) => list({ code, label, custom: ['word'] })

  it('renders a row per configured keyword list', () => {
    render(<Harness keywordLists={[custom('c1', 'Alpha'), custom('c2', 'Beta')]} />)
    expect(screen.getByText('Alpha commercial keywords')).toBeInTheDocument()
    expect(screen.getByText('Beta commercial keywords')).toBeInTheDocument()
  })

  it('removes exactly the keyword list whose ✕ is clicked (index-correct filter)', async () => {
    render(<Harness keywordLists={[custom('c1', 'Alpha'), custom('c2', 'Beta')]} />)
    // Rows render in order; the first remove control belongs to the Alpha row.
    const removeButtons = screen.getAllByTitle('Remove this list')
    expect(removeButtons).toHaveLength(2)
    await userEvent.click(removeButtons[0])

    expect(screen.queryByText('Alpha commercial keywords')).not.toBeInTheDocument()
    expect(screen.getByText('Beta commercial keywords')).toBeInTheDocument()
  })
})
