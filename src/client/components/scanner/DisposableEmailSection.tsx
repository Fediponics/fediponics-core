import type { EmailSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import type { MxProviderEntry } from '../../../shared/scanner-defaults.ts'
import { SignalRow, signalAccessor } from './ScoringPrimitives.tsx'
import { AliasSignalRow } from './AliasProviders.tsx'
import { MxProviderListRow } from './MxProviderList.tsx'
import { DISPOSABLE_EMAIL_SIGS, MX_CUSTOM_PROVIDERS_SIG } from './scoring-signal-defs.ts'
import { LockableSection } from './LockableSection.tsx'

interface Props {
  emailSignals: EmailSignalsConfig; setEmailSignals: (v: EmailSignalsConfig) => void
  customDisposableListText: string; setCustomDisposableListText: (v: string) => void
  mxCustomProvidersEnabled: boolean; setMxCustomProvidersEnabled: (v: boolean) => void
  mxCustomProviderEntries: MxProviderEntry[]; setMxCustomProviderEntries: (v: MxProviderEntry[]) => void
  filterText: string
  // Locks disposableCustom and MX custom providers in full (toggle
  // included), since neither has a default list to fall back on.
  customListsLocked?: boolean
}

// Content of the "Disposable email" CollapsibleSection: the three
// mutually-exclusive blocklist toggles, plus the alias-service and
// MX-delegates-to-disposable signals below them.
export function DisposableEmailSection(p: Props) {
  const eSig = signalAccessor(p.emailSignals, p.setEmailSignals)

  return (
    <>
      <div className="m-3 border border-indigo-200 rounded-lg overflow-hidden">
        <div className="px-3 py-2 bg-indigo-50 border-b border-indigo-200">
          <p className="text-xs font-medium text-indigo-700">Mutually exclusive — highest score wins</p>
          <p className="text-xs text-indigo-600 mt-0.5">
            A domain can appear on more than one of these three lists. Only the single
            highest-scoring match is counted, points are never added together for the same
            domain.
          </p>
        </div>
        <div className="divide-y divide-indigo-100">
          {DISPOSABLE_EMAIL_SIGS.filter(def => def.key === 'disposableLocal' || def.key === 'disposableAlt' || def.key === 'disposableCustom').map(def => {
            if (def.key === 'disposableCustom') return (
              <LockableSection key={def.key} locked={p.customListsLocked}>
                <div>
                  <SignalRow label={def.label} desc={def.desc} {...eSig(def.key)} filterText={p.filterText} />
                  {p.emailSignals.disposableCustom.enabled && (
                    <div className="pl-[46px] pr-3 py-2 border-t border-indigo-100">
                      <textarea
                        value={p.customDisposableListText}
                        onChange={(e) => p.setCustomDisposableListText(e.target.value)}
                        rows={3}
                        placeholder="Space or comma separated domains, e.g: mailnull.com trashmail.com"
                        spellCheck={false}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                      />
                    </div>
                  )}
                </div>
              </LockableSection>
            )
            return <SignalRow key={def.key} label={def.label} desc={def.desc} link={def.link} {...eSig(def.key)} filterText={p.filterText} />
          })}
        </div>
      </div>
      {DISPOSABLE_EMAIL_SIGS.filter(def => def.key === 'disposableAlias' || def.key === 'mxDisposable').map(def => {
        if (def.key === 'disposableAlias') return (
          <AliasSignalRow key={def.key} label={def.label} desc={def.desc} {...eSig(def.key)} filterText={p.filterText} />
        )
        const noListsEnabled = !p.emailSignals.disposableLocal.enabled && !p.emailSignals.disposableAlt.enabled && !p.emailSignals.disposableCustom.enabled
        return (
          <div key={def.key}>
            <SignalRow label={def.label} desc={def.desc} link={def.link} {...eSig(def.key)} filterText={p.filterText} />
            {p.emailSignals.mxDisposable.enabled && noListsEnabled && (
              <div className="pl-[46px] pr-3 py-2 border-t border-gray-100">
                <p className="text-xs text-amber-600">No disposable lists are enabled — this signal will never fire. Enable at least one list above.</p>
              </div>
            )}
          </div>
        )
      })}
      <LockableSection locked={p.customListsLocked}>
        <MxProviderListRow
          label={MX_CUSTOM_PROVIDERS_SIG.label} desc={MX_CUSTOM_PROVIDERS_SIG.desc} filterText={p.filterText}
          enabled={p.mxCustomProvidersEnabled} onToggle={() => p.setMxCustomProvidersEnabled(!p.mxCustomProvidersEnabled)}
          entries={p.mxCustomProviderEntries} onChange={p.setMxCustomProviderEntries}
        />
      </LockableSection>
    </>
  )
}
