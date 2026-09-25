import { DEFAULT_COMMON_PROVIDERS, type DomainAgeBand } from '../../../shared/scanner-defaults.ts'
import type { EmailSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import { Toggle, SignalRow, signalAccessor } from './ScoringPrimitives.tsx'
import { EMAIL_DOMAIN_SIGS, DOMAIN_AGE_SIG } from './scoring-signal-defs.ts'
import { DomainAgeRow } from './DomainAgeBands.tsx'
import { CustomListOverride } from './CustomListOverride.tsx'

interface Props {
  emailSignals: EmailSignalsConfig; setEmailSignals: (v: EmailSignalsConfig) => void
  useCustomCommonProviders: boolean; setUseCustomCommonProviders: (v: boolean) => void
  commonProviderListText: string; setCommonProviderListText: (v: string) => void
  domainAgeEnabled: boolean; setDomainAgeEnabled: (v: boolean) => void
  domainAgeBands: DomainAgeBand[]; setDomainAgeBands: (v: DomainAgeBand[]) => void
  sfsRegion: 'global' | 'eu'; setSfsRegion: (v: 'global' | 'eu') => void
  filterText: string
  // Locks only notCommonProvider's custom allowlist; its toggle and
  // stopForumSpam below are unaffected.
  customListsLocked?: boolean
}

// Content of the "Email domain signals" CollapsibleSection. Two signals carry
// extra inline controls: notCommonProvider's custom allowlist, and
// stopForumSpam's auto-blacklist toggle.
export function EmailDomainSection(p: Props) {
  const eSig = signalAccessor(p.emailSignals, p.setEmailSignals)

  return (
    <>
      {EMAIL_DOMAIN_SIGS.map(def => {
        if (def.key === 'notCommonProvider') return (
          <div key={def.key}>
            <SignalRow label={def.label} desc={def.desc} subtract={def.subtract} {...eSig(def.key)} filterText={p.filterText} />
            {p.emailSignals.notCommonProvider.enabled && (
              <div className="pl-[46px] pr-3 py-2 border-t border-gray-100">
                <CustomListOverride
                  useCustom={p.useCustomCommonProviders} setUseCustom={p.setUseCustomCommonProviders}
                  text={p.commonProviderListText} setText={p.setCommonProviderListText}
                  defaultList={DEFAULT_COMMON_PROVIDERS} unitLabel="providers" customLabel="Custom provider list"
                  placeholder="Space or comma separated domains, e.g: gmail.com yahoo.com proton.me" rows={3}
                  locked={p.customListsLocked}
                />
              </div>
            )}
          </div>
        )
        if (def.key === 'stopForumSpam') return (
          <div key={def.key}>
            <SignalRow label={def.label} desc={def.desc} link={def.link} subtract={def.subtract} {...eSig(def.key)} filterText={p.filterText} />
            {p.emailSignals.stopForumSpam.enabled && (
              <div className="pl-[46px] pr-3 py-2 border-t border-gray-100 space-y-2">
                <div className="flex items-center gap-2.5">
                  <Toggle size="sm" on={p.emailSignals.stopForumSpam.useBlacklist} onToggle={() => p.setEmailSignals({ ...p.emailSignals, stopForumSpam: { ...p.emailSignals.stopForumSpam, useBlacklist: !p.emailSignals.stopForumSpam.useBlacklist } })} />
                  <span className="text-xs text-gray-500">Use <a href="https://www.stopforumspam.com/usage" target="_blank" rel="noopener noreferrer" className="underline hover:text-gray-700">auto-blacklist</a> results (frequency=255). Can be overly aggresssive</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500 font-medium">Query region:</span>
                  <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs">
                    {(['global', 'eu'] as const).map((region) => (
                      <button
                        key={region}
                        onClick={() => p.setSfsRegion(region)}
                        className={`px-2.5 py-1 font-medium transition-colors ${
                          p.sfsRegion === region
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white text-gray-600 hover:bg-gray-50'
                        }`}
                      >
                        {region === 'global' ? 'Global (nearest server)' : 'EU only'}
                      </button>
                    ))}
                  </div>
                </div>
                {p.sfsRegion === 'eu' && (
                  <p className="text-xs text-gray-500">
                    Registrant emails are sent only to Stop Forum Spam's EU-region server (europe.stopforumspam.org).
                  </p>
                )}
              </div>
            )}
          </div>
        )
        return (
          <SignalRow
            key={def.key} label={def.label} desc={def.desc} link={def.link} subtract={def.subtract}
            {...eSig(def.key)} filterText={p.filterText}
          />
        )
      })}
      <DomainAgeRow
        label={DOMAIN_AGE_SIG.label} desc={DOMAIN_AGE_SIG.desc} filterText={p.filterText}
        enabled={p.domainAgeEnabled} onToggle={() => p.setDomainAgeEnabled(!p.domainAgeEnabled)}
        bands={p.domainAgeBands} onChange={p.setDomainAgeBands}
      />
    </>
  )
}
