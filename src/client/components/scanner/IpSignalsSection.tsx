import { DEFAULT_VPS_HOST_KEYWORDS, type IpCountBand } from '../../../shared/scanner-defaults.ts'
import type { IpSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import { SignalRow, signalAccessor } from './ScoringPrimitives.tsx'
import { IP_SIGS, MULTIPLE_IPS_SIG, MULTIPLE_COUNTRIES_SIG } from './scoring-signal-defs.ts'
import { IpCountRow } from './IpCountBands.tsx'
import { CustomListOverride } from './CustomListOverride.tsx'
import { MatchTierRow } from './MatchTierRow.tsx'

interface Props {
  ipSignals: IpSignalsConfig; setIpSignals: (v: IpSignalsConfig) => void
  useCustomVpsHostKeywords: boolean; setUseCustomVpsHostKeywords: (v: boolean) => void
  vpsHostKeywordListText: string; setVpsHostKeywordListText: (v: string) => void
  asnBlocklistText: string; setAsnBlocklistText: (v: string) => void
  multipleIpsEnabled: boolean; setMultipleIpsEnabled: (v: boolean) => void
  multipleIpsBands: IpCountBand[]; setMultipleIpsBands: (v: IpCountBand[]) => void
  multipleCountriesEnabled: boolean; setMultipleCountriesEnabled: (v: boolean) => void
  multipleCountriesBands: IpCountBand[]; setMultipleCountriesBands: (v: IpCountBand[]) => void
  filterText: string
  // Locks the VPS keyword override and the ASN blocklist (no default, always
  // locked), not the knownVpsHost enabled/score toggle above them.
  customListsLocked?: boolean
}

// Content of the "IP signals" CollapsibleSection. knownVpsHost carries an
// extra inline custom-keyword-list control.
export function IpSignalsSection(p: Props) {
  const ipSig = signalAccessor(p.ipSignals, p.setIpSignals)

  return (
    <>
      {IP_SIGS.map(def => {
        if (def.key === 'sharedSubnet') return (
          <MatchTierRow
            key={def.key} signalKey="sharedSubnet" label={def.label} desc={def.desc} filterText={p.filterText}
            check={p.ipSignals.sharedSubnet}
            onChange={(sharedSubnet) => p.setIpSignals({ ...p.ipSignals, sharedSubnet })}
          />
        )
        if (def.key === 'knownVpsHost') return (
          <div key={def.key}>
            <SignalRow label={def.label} desc={def.desc} link={def.link} subtract={def.subtract} {...ipSig(def.key)} filterText={p.filterText} />
            {p.ipSignals.knownVpsHost.enabled && (
              <div className="pl-[46px] pr-3 py-2 space-y-2 border-t border-gray-100">
                <CustomListOverride
                  useCustom={p.useCustomVpsHostKeywords} setUseCustom={p.setUseCustomVpsHostKeywords}
                  text={p.vpsHostKeywordListText} setText={p.setVpsHostKeywordListText}
                  defaultList={DEFAULT_VPS_HOST_KEYWORDS} unitLabel="keywords" customLabel="Custom keyword list"
                  placeholder="Comma or newline separated ISP/hosting name fragments, e.g: DigitalOcean, Hetzner, OVH"
                  rows={3} joinSeparator=", "
                  locked={p.customListsLocked}
                  lockedWith={
                    // No default ASN blocklist; bundled via lockedWith to share one lock note.
                    <div className="pt-1">
                      <label className="text-xs text-gray-500">ASN blocklist (optional)</label>
                      <textarea
                        value={p.asnBlocklistText}
                        onChange={(e) => p.setAsnBlocklistText(e.target.value)}
                        rows={2}
                        placeholder="Comma or newline separated AS numbers to treat as hosting, e.g: 14061, AS63949, 16509"
                        spellCheck={false}
                        className="mt-1 w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                      />
                      <p className="text-[11px] text-gray-400 mt-1">
                        Fires this signal when a signup IP&apos;s ASN is listed. Requires the IPQualityScore vendor
                        (AbuseIPDB does not report ASNs). Empty means no ASN is blocked.
                      </p>
                    </div>
                  }
                />
              </div>
            )}
          </div>
        )
        return (
          <SignalRow
            key={def.key} label={def.label} desc={def.desc} link={def.link} subtract={def.subtract}
            {...ipSig(def.key)} filterText={p.filterText}
          />
        )
      })}
      <IpCountRow
        label={MULTIPLE_IPS_SIG.label} desc={MULTIPLE_IPS_SIG.desc} filterText={p.filterText}
        enabled={p.multipleIpsEnabled} onToggle={() => p.setMultipleIpsEnabled(!p.multipleIpsEnabled)}
        bands={p.multipleIpsBands} onChange={p.setMultipleIpsBands}
      />
      <IpCountRow
        label={MULTIPLE_COUNTRIES_SIG.label} desc={MULTIPLE_COUNTRIES_SIG.desc} filterText={p.filterText} unit="countries"
        enabled={p.multipleCountriesEnabled} onToggle={() => p.setMultipleCountriesEnabled(!p.multipleCountriesEnabled)}
        bands={p.multipleCountriesBands} onChange={p.setMultipleCountriesBands}
      />
    </>
  )
}
