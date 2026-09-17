import type { UnconfirmedEmailBand } from '../../../shared/scanner-defaults.ts'
import { Toggle, ScoreInput, Highlight } from './ScoringPrimitives.tsx'
import { UnconfirmedEmailRow } from './UnconfirmedEmailBands.tsx'
import { ACCOUNT_SIGNUP_SIGS } from './scoring-signal-defs.ts'

const [nightSignupSig, langCheckSig, noAvatarSig, emptyBioSig, noHeaderSig, noPostsSig, inviteChainSig, unconfirmedEmailSig] = ACCOUNT_SIGNUP_SIGS

interface Props {
  nightSignupEnabled: boolean; setNightSignupEnabled: (v: boolean) => void
  nightSignupScore: number; setNightSignupScore: (v: number) => void

  languageCheckEnabled: boolean; setLanguageCheckEnabled: (v: boolean) => void
  languageCheckScore: number; setLanguageCheckScore: (v: number) => void

  noAvatarEnabled: boolean; setNoAvatarEnabled: (v: boolean) => void
  noAvatarScore: number; setNoAvatarScore: (v: number) => void

  emptyBioEnabled: boolean; setEmptyBioEnabled: (v: boolean) => void
  emptyBioScore: number; setEmptyBioScore: (v: number) => void

  noHeaderEnabled: boolean; setNoHeaderEnabled: (v: boolean) => void
  noHeaderScore: number; setNoHeaderScore: (v: number) => void

  noPostsEnabled: boolean; setNoPostsEnabled: (v: boolean) => void
  noPostsScore: number; setNoPostsScore: (v: number) => void

  inviteChainEnabled: boolean; setInviteChainEnabled: (v: boolean) => void
  inviteChainScore: number; setInviteChainScore: (v: number) => void

  unconfirmedEmailEnabled: boolean; setUnconfirmedEmailEnabled: (v: boolean) => void
  unconfirmedEmailBands: UnconfirmedEmailBand[]; setUnconfirmedEmailBands: (v: UnconfirmedEmailBand[]) => void
  maxAccountAgeDays: number

  filterText: string
}

// Content of the "Account & signup checks" CollapsibleSection.
export function AccountSignupSection(p: Props) {
  return (
    <>
      <div className="px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.nightSignupEnabled} onToggle={() => p.setNightSignupEnabled(!p.nightSignupEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.nightSignupEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={nightSignupSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={nightSignupSig.desc} filter={p.filterText} /></span>
            </div>
            {p.nightSignupEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.nightSignupScore} onChange={p.setNightSignupScore} />
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.languageCheckEnabled} onToggle={() => p.setLanguageCheckEnabled(!p.languageCheckEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.languageCheckEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={langCheckSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={langCheckSig.desc} filter={p.filterText} /></span>
            </div>
            {p.languageCheckEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.languageCheckScore} onChange={p.setLanguageCheckScore} />
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.noAvatarEnabled} onToggle={() => p.setNoAvatarEnabled(!p.noAvatarEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.noAvatarEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={noAvatarSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={noAvatarSig.desc} filter={p.filterText} /></span>
            </div>
            {p.noAvatarEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.noAvatarScore} onChange={p.setNoAvatarScore} />
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.emptyBioEnabled} onToggle={() => p.setEmptyBioEnabled(!p.emptyBioEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.emptyBioEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={emptyBioSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={emptyBioSig.desc} filter={p.filterText} /></span>
            </div>
            {p.emptyBioEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.emptyBioScore} onChange={p.setEmptyBioScore} />
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.noHeaderEnabled} onToggle={() => p.setNoHeaderEnabled(!p.noHeaderEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.noHeaderEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={noHeaderSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={noHeaderSig.desc} filter={p.filterText} /></span>
            </div>
            {p.noHeaderEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.noHeaderScore} onChange={p.setNoHeaderScore} />
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.noPostsEnabled} onToggle={() => p.setNoPostsEnabled(!p.noPostsEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.noPostsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={noPostsSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={noPostsSig.desc} filter={p.filterText} /></span>
            </div>
            {p.noPostsEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.noPostsScore} onChange={p.setNoPostsScore} />
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.inviteChainEnabled} onToggle={() => p.setInviteChainEnabled(!p.inviteChainEnabled)} />
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
            <div>
              <span className={`text-sm font-medium ${p.inviteChainEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={inviteChainSig.label} filter={p.filterText} /></span>
              <span className="text-xs text-gray-400 ml-2"><Highlight text={inviteChainSig.desc} filter={p.filterText} /></span>
            </div>
            {p.inviteChainEnabled && (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs text-gray-500">Score</label>
                <ScoreInput value={p.inviteChainScore} onChange={p.setInviteChainScore} />
              </div>
            )}
          </div>
        </div>
      </div>

      <UnconfirmedEmailRow
        label={unconfirmedEmailSig.label}
        desc={unconfirmedEmailSig.desc}
        filterText={p.filterText}
        enabled={p.unconfirmedEmailEnabled}
        onToggle={() => p.setUnconfirmedEmailEnabled(!p.unconfirmedEmailEnabled)}
        bands={p.unconfirmedEmailBands}
        onChange={p.setUnconfirmedEmailBands}
        maxAccountAgeDays={p.maxAccountAgeDays}
      />
    </>
  )
}
