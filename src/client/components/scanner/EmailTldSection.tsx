import { DEFAULT_COMMON_TLDS, DEFAULT_SUSPICIOUS_TLDS } from '../../../shared/scanner-defaults.ts'
import { Toggle, ScoreInput, Highlight } from './ScoringPrimitives.tsx'
import { EMAIL_TLD_SIGS } from './scoring-signal-defs.ts'
import { CustomListOverride } from './CustomListOverride.tsx'

const [suspTldSig, commonTldSig, subdomainSig] = EMAIL_TLD_SIGS

interface Props {
  suspiciousTldsEnabled: boolean; setSuspiciousTldsEnabled: (v: boolean) => void
  suspiciousTldsScore: number; setSuspiciousTldsScore: (v: number) => void
  useCustomTlds: boolean; setUseCustomTlds: (v: boolean) => void
  tldListText: string; setTldListText: (v: string) => void

  commonTldsEnabled: boolean; setCommonTldsEnabled: (v: boolean) => void
  commonTldsScore: number; setCommonTldsScore: (v: number) => void
  useCustomCommonTlds: boolean; setUseCustomCommonTlds: (v: boolean) => void
  commonTldListText: string; setCommonTldListText: (v: string) => void

  subdomainEnabled: boolean; setSubdomainEnabled: (v: boolean) => void
  subdomainScore: number; setSubdomainScore: (v: number) => void

  filterText: string
  // Locks only the suspicious/common-TLD custom-list overrides, not their enable/score toggles.
  customListsLocked?: boolean
}

// Content of the "Email TLD & subdomain" CollapsibleSection — suspicious TLD
// list, common-TLD allowlist, and the per-subdomain score, each with their own
// custom-list toggle.
export function EmailTldSection(p: Props) {
  return (
    <>
      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.suspiciousTldsEnabled} onToggle={() => p.setSuspiciousTldsEnabled(!p.suspiciousTldsEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.suspiciousTldsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={suspTldSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={suspTldSig.desc} filter={p.filterText} /></span>
            </div>
            {p.suspiciousTldsEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.suspiciousTldsScore} onChange={p.setSuspiciousTldsScore} />
              </div>
            )}
          </div>
        </div>
        {p.suspiciousTldsEnabled && (
          <div className="pl-10">
            <CustomListOverride
              useCustom={p.useCustomTlds} setUseCustom={p.setUseCustomTlds}
              text={p.tldListText} setText={p.setTldListText}
              defaultList={DEFAULT_SUSPICIOUS_TLDS} unitLabel="TLDs" customLabel="Custom TLD list"
              placeholder="Space or comma separated TLDs, e.g: tk ml xyz top" rows={3}
              locked={p.customListsLocked}
            />
          </div>
        )}
      </div>

      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.commonTldsEnabled} onToggle={() => p.setCommonTldsEnabled(!p.commonTldsEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.commonTldsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={commonTldSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={commonTldSig.desc} filter={p.filterText} /></span>
            </div>
            {p.commonTldsEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.commonTldsScore} onChange={p.setCommonTldsScore} />
              </div>
            )}
          </div>
        </div>
        {p.commonTldsEnabled && (
          <div className="pl-10">
            <CustomListOverride
              useCustom={p.useCustomCommonTlds} setUseCustom={p.setUseCustomCommonTlds}
              text={p.commonTldListText} setText={p.setCommonTldListText}
              defaultList={DEFAULT_COMMON_TLDS} unitLabel="TLDs" defaultPrefix="Default allowlist" customLabel="Custom allowlist"
              extraNote={<span className="text-gray-400"> (TLDs in this list are safe; any other TLD adds the penalty score)</span>}
              placeholder="Space or comma separated TLDs, e.g: com net org" rows={2}
              locked={p.customListsLocked}
            />
          </div>
        )}
      </div>

      <div className="px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.subdomainEnabled} onToggle={() => p.setSubdomainEnabled(!p.subdomainEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.subdomainEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={subdomainSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={subdomainSig.desc} filter={p.filterText} /></span>
            </div>
            {p.subdomainEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score per subdomain</label>
                <ScoreInput value={p.subdomainScore} onChange={p.setSubdomainScore} />
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
