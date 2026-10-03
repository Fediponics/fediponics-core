import type React from 'react'
import { ipqsSigs } from './scoring-signal-defs.ts'
import { IpqsGroup, IpqsSection, IpqsRow, FraudBandTable, CountryTable } from './IpqsWidgets.tsx'
import type { IpqsEmailState, IpqsIpState } from './types.ts'

export function IpqsConfigSection({
  ipVendor, setIpVendor,
  ipqsHasKey, ipqsMaskedKey, ipqsEnabled, setIpqsEnabled,
  ipqsKeyInput, setIpqsKeyInput,
  ipqsSaving, ipqsError,
  saveIpqsKey, removeIpqsKey,
  abuseipdbHasKey, abuseipdbMaskedKey, abuseipdbEnabled, setAbuseipdbEnabled,
  abuseipdbKeyInput, setAbuseipdbKeyInput,
  abuseipdbSaving, abuseipdbError,
  saveAbuseipdbKey, removeAbuseipdbKey,
  ipqsEmail, setIpqsEmail,
  ipqsIp, setIpqsIp,
  filterText,
}: {
  ipVendor: 'ipqs' | 'abuseipdb'; setIpVendor: (v: 'ipqs' | 'abuseipdb') => void
  ipqsHasKey: boolean; ipqsMaskedKey: string | null
  ipqsEnabled: boolean; setIpqsEnabled: (v: boolean) => void
  ipqsKeyInput: string; setIpqsKeyInput: (v: string) => void
  ipqsSaving: boolean; ipqsError: string | null
  saveIpqsKey: () => void; removeIpqsKey: () => void
  abuseipdbHasKey: boolean; abuseipdbMaskedKey: string | null
  abuseipdbEnabled: boolean; setAbuseipdbEnabled: (v: boolean) => void
  abuseipdbKeyInput: string; setAbuseipdbKeyInput: (v: string) => void
  abuseipdbSaving: boolean; abuseipdbError: string | null
  saveAbuseipdbKey: () => void; removeAbuseipdbKey: () => void
  ipqsEmail: IpqsEmailState; setIpqsEmail: React.Dispatch<React.SetStateAction<IpqsEmailState>>
  ipqsIp: IpqsIpState; setIpqsIp: React.Dispatch<React.SetStateAction<IpqsIpState>>
  filterText?: string
}) {
  const setEmail = <K extends keyof IpqsEmailState>(k: K, v: IpqsEmailState[K]) =>
    setIpqsEmail(prev => ({ ...prev, [k]: v }))
  const setIp = <K extends keyof IpqsIpState>(k: K, v: IpqsIpState[K]) =>
    setIpqsIp(prev => ({ ...prev, [k]: v }))
  const isIpqs = ipVendor === 'ipqs'
  const hasKey = isIpqs ? ipqsHasKey : abuseipdbHasKey
  const isEnabled = isIpqs ? ipqsEnabled : abuseipdbEnabled
  // Label/desc/filter props for one vendor check, by its scored-signal key.
  const sigs = ipqsSigs(ipVendor)
  const sig = (key: string) => {
    const d = sigs.find((s) => s.key === key)
    return { label: d?.label ?? key, desc: d?.desc ?? '', filterText, signalKey: key }
  }

  return (
    <div className="pt-3 border-t border-gray-100">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">IP reputation integration</p>
      <div className="border border-gray-100 rounded-lg px-3 py-2.5 space-y-2">

        {/* Vendor selector */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500 font-medium">Service:</span>
          <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs">
            {(['ipqs', 'abuseipdb'] as const).map((v) => (
              <button
                key={v}
                onClick={() => setIpVendor(v)}
                className={`px-3 py-1.5 font-medium transition-colors ${
                  ipVendor === v
                    ? 'bg-indigo-600 text-white'
                    : 'bg-white text-gray-600 hover:bg-gray-50'
                }`}
              >
                {v === 'ipqs' ? 'IPQualityScore' : 'AbuseIPDB'}
              </button>
            ))}
          </div>
        </div>

        {isIpqs ? (
          <>
            <p className="text-xs text-gray-500">
              Optionally provide your own{' '}
              <a href="https://www.ipqualityscore.com" target="_blank" rel="noopener noreferrer" className="text-indigo-500 hover:text-indigo-700 underline">
                IPQualityScore
              </a>{' '}
              API key to enable email fraud scoring and IP reputation checks. Free accounts include 1,000 requests/month.
              {' '}( <a
                href="https://www.ipqualityscore.com/user/api-keys"
                target="_blank" rel="noopener noreferrer"
                className="text-indigo-500 hover:text-indigo-700 underline"
              >
                API key page
              </a> )
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={ipqsKeyInput}
                onChange={(e) => setIpqsKeyInput(e.target.value)}
                placeholder={ipqsHasKey ? `Current key: ${ipqsMaskedKey ?? ''}` : 'Paste API key here…'}
                className="flex-1 min-w-0 px-3 py-1.5 border border-gray-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                onClick={saveIpqsKey}
                disabled={ipqsSaving || ipqsKeyInput.trim() === ''}
                className="px-3 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
              >
                {ipqsSaving ? 'Saving…' : 'Save key'}
              </button>
              {ipqsHasKey && (
                <button
                  onClick={removeIpqsKey}
                  disabled={ipqsSaving}
                  className="px-3 py-1.5 border border-gray-200 text-sm rounded-lg text-gray-500 hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap"
                >
                  Remove
                </button>
              )}
            </div>
            {ipqsError && (
              <p role="alert" className="text-xs text-red-600">{ipqsError}</p>
            )}
            {ipqsHasKey && (
              <div className="flex items-center gap-2.5">
                <button
                  onClick={() => setIpqsEnabled(!ipqsEnabled)}
                  className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 ${ipqsEnabled ? 'bg-indigo-500' : 'bg-gray-200'}`}
                >
                  <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${ipqsEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
                </button>
                <p className={`text-xs ${ipqsEnabled ? 'text-green-600' : 'text-gray-400'}`}>
                  {ipqsEnabled
                    ? 'Email fraud scoring and IP reputation checks active.'
                    : 'Checks paused — key stays saved, just not used.'}
                </p>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="text-xs text-gray-500">
              Optionally provide your own{' '}
              <a href="https://www.abuseipdb.com" target="_blank" rel="noopener noreferrer" className="text-indigo-500 hover:text-indigo-700 underline">
                AbuseIPDB
              </a>{' '}
              API key to enable IP reputation checks. Free accounts include 1,000 requests/day.
              {' '}( <a
                href="https://www.abuseipdb.com/account/api/keys"
                target="_blank" rel="noopener noreferrer"
                className="text-indigo-500 hover:text-indigo-700 underline"
              >
                API key page
              </a> )
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={abuseipdbKeyInput}
                onChange={(e) => setAbuseipdbKeyInput(e.target.value)}
                placeholder={abuseipdbHasKey ? `Current key: ${abuseipdbMaskedKey ?? ''}` : 'Paste API key here…'}
                className="flex-1 min-w-0 px-3 py-1.5 border border-gray-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                onClick={saveAbuseipdbKey}
                disabled={abuseipdbSaving || abuseipdbKeyInput.trim() === ''}
                className="px-3 py-1.5 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
              >
                {abuseipdbSaving ? 'Saving…' : 'Save key'}
              </button>
              {abuseipdbHasKey && (
                <button
                  onClick={removeAbuseipdbKey}
                  disabled={abuseipdbSaving}
                  className="px-3 py-1.5 border border-gray-200 text-sm rounded-lg text-gray-500 hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap"
                >
                  Remove
                </button>
              )}
            </div>
            {abuseipdbError && (
              <p role="alert" className="text-xs text-red-600">{abuseipdbError}</p>
            )}
            {abuseipdbHasKey && (
              <div className="flex items-center gap-2.5">
                <button
                  onClick={() => setAbuseipdbEnabled(!abuseipdbEnabled)}
                  className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 ${abuseipdbEnabled ? 'bg-indigo-500' : 'bg-gray-200'}`}
                >
                  <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${abuseipdbEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
                </button>
                <p className={`text-xs ${abuseipdbEnabled ? 'text-green-600' : 'text-gray-400'}`}>
                  {abuseipdbEnabled
                    ? 'IP reputation checks active.'
                    : 'Checks paused — key stays saved, just not used.'}
                </p>
              </div>
            )}
          </>
        )}

        {hasKey && isEnabled && (
          <div className="space-y-2 pt-1">
            <IpqsGroup label="Composite fraud score" filterText={filterText} signals={ipqsSigs(ipVendor, 'composite')} note="A single black-box score computed from many signals. Use this as a quick all-in-one signal.">
              {isIpqs && (
                <IpqsSection title="IPQS Email Checks" count={1}>
                  <FraudBandTable
                    {...sig('ipqsFraudScore')}
                    enabled={ipqsEmail.fraudEnabled}
                    onToggle={() => setEmail('fraudEnabled', !ipqsEmail.fraudEnabled)}
                    bands={ipqsEmail.fraudBands}
                    onChange={(v) => setEmail('fraudBands', v)}
                  />
                </IpqsSection>
              )}
              <IpqsSection title={isIpqs ? 'IPQS IP Checks' : 'AbuseIPDB IP Checks'} count={1}>
                <FraudBandTable
                  {...sig('ipqsIpFraudScore')}
                  enabled={ipqsIp.fraudEnabled}
                  onToggle={() => setIp('fraudEnabled', !ipqsIp.fraudEnabled)}
                  bands={ipqsIp.fraudBands}
                  onChange={(v) => setIp('fraudBands', v)}
                />
              </IpqsSection>
            </IpqsGroup>
            <IpqsGroup
              label="Individual signals"
              filterText={filterText}
              signals={ipqsSigs(ipVendor, 'individual')}
              note={isIpqs
                ? 'Discrete signals returned by IPQS. Use these as an alternative to the above composite fraud score for fine-grained control.'
                : 'Discrete signals derived from AbuseIPDB data.'}
            >
              {isIpqs && (
                <IpqsSection title="IPQS Email Checks" count={5}>
                  <IpqsRow
                    {...sig('ipqsHoneypot')}
                    enabled={ipqsEmail.honeypotEnabled}
                    onToggle={() => setEmail('honeypotEnabled', !ipqsEmail.honeypotEnabled)}
                    score={ipqsEmail.honeypotScore}
                    onScore={(v) => setEmail('honeypotScore', v)}
                  />
                  <IpqsRow
                    {...sig('ipqsSpamTrap')}
                    enabled={ipqsEmail.spamTrapEnabled}
                    onToggle={() => setEmail('spamTrapEnabled', !ipqsEmail.spamTrapEnabled)}
                    score={ipqsEmail.spamTrapScore}
                    onScore={(v) => setEmail('spamTrapScore', v)}
                  />
                  <IpqsRow
                    {...sig('ipqsDisposable')}
                    enabled={ipqsEmail.disposableEnabled}
                    onToggle={() => setEmail('disposableEnabled', !ipqsEmail.disposableEnabled)}
                    score={ipqsEmail.disposableScore}
                    onScore={(v) => setEmail('disposableScore', v)}
                  />
                  <IpqsRow
                    {...sig('ipqsRecentAbuse')}
                    enabled={ipqsEmail.recentAbuseEnabled}
                    onToggle={() => setEmail('recentAbuseEnabled', !ipqsEmail.recentAbuseEnabled)}
                    score={ipqsEmail.recentAbuseScore}
                    onScore={(v) => setEmail('recentAbuseScore', v)}
                  />
                  <IpqsRow
                    {...sig('ipqsLeaked')}
                    enabled={ipqsEmail.leakedEnabled}
                    onToggle={() => setEmail('leakedEnabled', !ipqsEmail.leakedEnabled)}
                    score={ipqsEmail.leakedScore}
                    onScore={(v) => setEmail('leakedScore', v)}
                  />
                </IpqsSection>
              )}
              <IpqsSection title={isIpqs ? 'IPQS IP Checks' : 'AbuseIPDB IP Checks'} count={isIpqs ? 5 : 2}>
                {isIpqs && (
                  <>
                    <IpqsRow
                      {...sig('ipqsBot')}
                      enabled={ipqsIp.botEnabled}
                      onToggle={() => setIp('botEnabled', !ipqsIp.botEnabled)}
                      score={ipqsIp.botScore}
                      onScore={(v) => setIp('botScore', v)}
                    />
                    <IpqsRow
                      {...sig('ipqsProxy')}
                      enabled={ipqsIp.proxyEnabled}
                      onToggle={() => setIp('proxyEnabled', !ipqsIp.proxyEnabled)}
                      score={ipqsIp.proxyScore}
                      onScore={(v) => setIp('proxyScore', v)}
                    />
                    <IpqsRow
                      {...sig('ipqsVpn')}
                      enabled={ipqsIp.vpnEnabled}
                      onToggle={() => setIp('vpnEnabled', !ipqsIp.vpnEnabled)}
                      score={ipqsIp.vpnScore}
                      onScore={(v) => setIp('vpnScore', v)}
                    />
                  </>
                )}
                <IpqsRow
                  {...sig('ipqsIpRecentAbuse')}
                  enabled={ipqsIp.recentAbuseEnabled}
                  onToggle={() => setIp('recentAbuseEnabled', !ipqsIp.recentAbuseEnabled)}
                  score={ipqsIp.recentAbuseScore}
                  onScore={(v) => setIp('recentAbuseScore', v)}
                />
                <CountryTable
                  {...sig('ipqsCountry')}
                  enabled={ipqsIp.countryEnabled}
                  onToggle={() => setIp('countryEnabled', !ipqsIp.countryEnabled)}
                  entries={ipqsIp.countryEntries}
                  onChange={(v) => setIp('countryEntries', v)}
                  defaultScore={ipqsIp.countryDefaultScore}
                  onDefaultScoreChange={(v) => setIp('countryDefaultScore', v)}
                />
              </IpqsSection>
            </IpqsGroup>
          </div>
        )}
      </div>
    </div>
  )
}
