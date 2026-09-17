// @vitest-environment jsdom
import { useState } from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EmailTldSection } from './EmailTldSection.tsx'
import { DEFAULT_SUSPICIOUS_TLDS, DEFAULT_COMMON_TLDS } from '../../../shared/scanner-defaults.ts'

// The setters carry real behavior (the custom-list toggle is asymmetric: turning
// it ON preserves the text, turning it OFF resets it to the default list), so we
// drive the component through a stateful harness rather than bare spies.
function Harness(init: Partial<{
  suspiciousTldsEnabled: boolean; useCustomTlds: boolean; tldListText: string
  commonTldsEnabled: boolean; useCustomCommonTlds: boolean; commonTldListText: string
  subdomainEnabled: boolean
}> = {}) {
  const [suspiciousTldsEnabled, setSuspiciousTldsEnabled] = useState(init.suspiciousTldsEnabled ?? true)
  const [suspiciousTldsScore, setSuspiciousTldsScore] = useState(20)
  const [useCustomTlds, setUseCustomTlds] = useState(init.useCustomTlds ?? false)
  const [tldListText, setTldListText] = useState(init.tldListText ?? '')

  const [commonTldsEnabled, setCommonTldsEnabled] = useState(init.commonTldsEnabled ?? false)
  const [commonTldsScore, setCommonTldsScore] = useState(15)
  const [useCustomCommonTlds, setUseCustomCommonTlds] = useState(init.useCustomCommonTlds ?? false)
  const [commonTldListText, setCommonTldListText] = useState(init.commonTldListText ?? '')

  const [subdomainEnabled, setSubdomainEnabled] = useState(init.subdomainEnabled ?? false)
  const [subdomainScore, setSubdomainScore] = useState(5)

  return (
    <EmailTldSection
      suspiciousTldsEnabled={suspiciousTldsEnabled} setSuspiciousTldsEnabled={setSuspiciousTldsEnabled}
      suspiciousTldsScore={suspiciousTldsScore} setSuspiciousTldsScore={setSuspiciousTldsScore}
      useCustomTlds={useCustomTlds} setUseCustomTlds={setUseCustomTlds}
      tldListText={tldListText} setTldListText={setTldListText}
      commonTldsEnabled={commonTldsEnabled} setCommonTldsEnabled={setCommonTldsEnabled}
      commonTldsScore={commonTldsScore} setCommonTldsScore={setCommonTldsScore}
      useCustomCommonTlds={useCustomCommonTlds} setUseCustomCommonTlds={setUseCustomCommonTlds}
      commonTldListText={commonTldListText} setCommonTldListText={setCommonTldListText}
      subdomainEnabled={subdomainEnabled} setSubdomainEnabled={setSubdomainEnabled}
      subdomainScore={subdomainScore} setSubdomainScore={setSubdomainScore}
      filterText=""
    />
  )
}

// The custom-list toggle sits in a flex row next to its status label; grab that
// row so we can click the (unlabeled) toggle button unambiguously.
function toggleRowFor(labelRe: RegExp): HTMLElement {
  const label = screen.getByText(labelRe)
  return label.parentElement as HTMLElement
}

describe('EmailTldSection — suspicious TLD custom list', () => {
  it('shows the default-list summary and no textarea when custom is off', () => {
    render(<Harness />)
    expect(screen.getByText(`Default list (${DEFAULT_SUSPICIOUS_TLDS.length} TLDs)`)).toBeInTheDocument()
    expect(screen.queryByPlaceholderText(/Space or comma separated TLDs, e.g: tk/)).not.toBeInTheDocument()
  })

  it('turning custom on preserves existing text and reveals the textarea', async () => {
    render(<Harness tldListText="preserved xyz" />)
    const row = toggleRowFor(/Default list \(/)
    await userEvent.click(within(row).getByRole('button'))

    expect(screen.getByText('Custom TLD list')).toBeInTheDocument()
    const textarea = screen.getByPlaceholderText(/Space or comma separated TLDs, e.g: tk/) as HTMLTextAreaElement
    // ON must NOT clobber whatever text was already there.
    expect(textarea.value).toBe('preserved xyz')
  })

  it('turning custom off resets the text to the full default list', async () => {
    render(<Harness useCustomTlds tldListText="tk" />)
    const row = toggleRowFor(/Custom TLD list/)
    // Two buttons in the row when custom is on (toggle + Reset); the toggle is the unnamed one.
    const toggle = within(row).getAllByRole('button').find((b) => !b.textContent?.trim())!
    await userEvent.click(toggle)

    expect(screen.getByText(`Default list (${DEFAULT_SUSPICIOUS_TLDS.length} TLDs)`)).toBeInTheDocument()
    expect(screen.queryByPlaceholderText(/Space or comma separated TLDs, e.g: tk/)).not.toBeInTheDocument()
  })

  it('the Reset to default button turns custom off and restores the default text', async () => {
    render(<Harness useCustomTlds tldListText="tk ml" />)
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(screen.getByText(`Default list (${DEFAULT_SUSPICIOUS_TLDS.length} TLDs)`)).toBeInTheDocument()
  })

  it('edits to the textarea are reflected back', async () => {
    render(<Harness useCustomTlds tldListText="" />)
    const textarea = screen.getByPlaceholderText(/Space or comma separated TLDs, e.g: tk/) as HTMLTextAreaElement
    await userEvent.type(textarea, 'aaa')
    expect(textarea.value).toBe('aaa')
  })

  it('hides the score input and custom controls when the signal is disabled', () => {
    render(<Harness suspiciousTldsEnabled={false} />)
    // No default-list summary at all when the whole signal is off.
    expect(screen.queryByText(`Default list (${DEFAULT_SUSPICIOUS_TLDS.length} TLDs)`)).not.toBeInTheDocument()
  })
})

describe('EmailTldSection — common TLD allowlist', () => {
  it('shows the default-allowlist summary when enabled and custom is off', () => {
    render(<Harness commonTldsEnabled />)
    expect(screen.getByText(`Default allowlist (${DEFAULT_COMMON_TLDS.length} TLDs)`)).toBeInTheDocument()
  })

  it('Reset to default restores the allowlist default and turns custom off', async () => {
    render(<Harness commonTldsEnabled useCustomCommonTlds commonTldListText="io" />)
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(screen.getByText(`Default allowlist (${DEFAULT_COMMON_TLDS.length} TLDs)`)).toBeInTheDocument()
  })
})
