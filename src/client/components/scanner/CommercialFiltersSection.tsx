import { DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS } from '../../../shared/scanner-defaults.ts'
import type { CommercialKeywordListConfig } from '../../../shared/scanner-defaults.ts'
import { Toggle, ScoreInput, Highlight } from './ScoringPrimitives.tsx'
import { KeywordListRow, AddLanguageForm } from './CommercialKeywordLists.tsx'
import { COMMERCIAL_STATIC_SIGS } from './scoring-signal-defs.ts'
import { LockableSection } from './LockableSection.tsx'
import { CustomListOverride } from './CustomListOverride.tsx'

const [paymentSig, commercialSig] = COMMERCIAL_STATIC_SIGS

interface Props {
  paymentDomainsEnabled: boolean; setPaymentDomainsEnabled: (v: boolean) => void
  paymentDomainsScore: number; setPaymentDomainsScore: (v: number) => void
  useCustomPaymentDomains: boolean; setUseCustomPaymentDomains: (v: boolean) => void
  paymentDomainListText: string; setPaymentDomainListText: (v: string) => void

  commercialDomainsEnabled: boolean; setCommercialDomainsEnabled: (v: boolean) => void
  commercialDomainsScore: number; setCommercialDomainsScore: (v: number) => void
  useCustomCommercialDomains: boolean; setUseCustomCommercialDomains: (v: boolean) => void
  commercialDomainListText: string; setCommercialDomainListText: (v: string) => void

  keywordLists: CommercialKeywordListConfig[]
  setKeywordLists: (v: CommercialKeywordListConfig[]) => void

  filterText: string
  // Locks the payment/commercial custom domain-list overrides (toggles stay
  // editable). For keyword lists, see KeywordListRow: built-in languages
  // stay toggle/score-editable, adding a new one is locked in full.
  customListsLocked?: boolean
}

// Content of the "Commercial & spam filters" CollapsibleSection.
export function CommercialFiltersSection(p: Props) {
  const updateList = (index: number, updated: CommercialKeywordListConfig) => {
    const next = [...p.keywordLists]
    next[index] = updated
    p.setKeywordLists(next)
  }

  const removeList = (index: number) => {
    p.setKeywordLists(p.keywordLists.filter((_, i) => i !== index))
  }

  return (
    <>
      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.paymentDomainsEnabled} onToggle={() => p.setPaymentDomainsEnabled(!p.paymentDomainsEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.paymentDomainsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={paymentSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={paymentSig.desc} filter={p.filterText} /></span>
            </div>
            {p.paymentDomainsEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.paymentDomainsScore} onChange={p.setPaymentDomainsScore} />
              </div>
            )}
          </div>
        </div>
        {p.paymentDomainsEnabled && (
          <div className="pl-10">
            <CustomListOverride
              useCustom={p.useCustomPaymentDomains} setUseCustom={p.setUseCustomPaymentDomains}
              text={p.paymentDomainListText} setText={p.setPaymentDomainListText}
              defaultList={DEFAULT_PAYMENT_DOMAINS} unitLabel="domains" customLabel="Custom domain list"
              placeholder="Space or comma separated domains, e.g: paypal.com ko-fi.com" rows={3}
              locked={p.customListsLocked}
            />
          </div>
        )}
      </div>

      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.commercialDomainsEnabled} onToggle={() => p.setCommercialDomainsEnabled(!p.commercialDomainsEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.commercialDomainsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={commercialSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={commercialSig.desc} filter={p.filterText} /></span>
            </div>
            {p.commercialDomainsEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.commercialDomainsScore} onChange={p.setCommercialDomainsScore} />
              </div>
            )}
          </div>
        </div>
        {p.commercialDomainsEnabled && (
          <div className="pl-10">
            <CustomListOverride
              useCustom={p.useCustomCommercialDomains} setUseCustom={p.setUseCustomCommercialDomains}
              text={p.commercialDomainListText} setText={p.setCommercialDomainListText}
              defaultList={DEFAULT_COMMERCIAL_DOMAINS} unitLabel="domains" customLabel="Custom domain list"
              placeholder="Space or comma separated domains, e.g: linktr.ee shopify.com" rows={2}
              locked={p.customListsLocked}
            />
          </div>
        )}
      </div>

      <div className="px-3 py-2.5 space-y-2">
        <div>
          <p className="text-sm font-medium text-gray-800">Commercial keyword lists</p>
          <p className="text-xs text-gray-400 mt-0.5">Score per match × number of matches. Each language can use its default word list or a custom one.</p>
        </div>
        <div className="border border-gray-100 rounded-lg divide-y divide-gray-100">
          {p.keywordLists.map((list, i) => (
            <KeywordListRow
              key={list.code + i}
              list={list}
              onChange={(updated) => updateList(i, updated)}
              onRemove={() => removeList(i)}
              locked={p.customListsLocked}
            />
          ))}
          {/* A new language has no default words, so always fully locked. */}
          <LockableSection locked={p.customListsLocked}>
            <AddLanguageForm
              onAdd={(newList) => p.setKeywordLists([...p.keywordLists, newList])}
            />
          </LockableSection>
        </div>
      </div>
    </>
  )
}
