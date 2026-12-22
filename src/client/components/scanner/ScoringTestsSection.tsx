import { useState } from 'react'
import type { CommercialKeywordListConfig, CustomKeywordGroupConfig, UnconfirmedEmailBand, DecorativeBand, DomainAgeBand, IpCountBand, MxProviderEntry } from '../../../shared/scanner-defaults.ts'
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import { Toggle, SignalRow, signalAccessor, CollapsibleSection, Highlight } from './ScoringPrimitives.tsx'
import { SimilarUsernameOptions } from './SimilarUsernameOptions.tsx'
import { UsernameTemplateOptions } from './UsernameTemplateOptions.tsx'
import { MatchTierRow } from './MatchTierRow.tsx'
import { CustomGroupRow, AddGroupForm } from './CustomKeywordGroups.tsx'
import { HomoglyphDetails } from './HomoglyphTester.tsx'
import { DecorativeScriptRow } from './DecorativeBands.tsx'
import { EmailTldSection } from './EmailTldSection.tsx'
import { AccountSignupSection } from './AccountSignupSection.tsx'
import { CommercialFiltersSection } from './CommercialFiltersSection.tsx'
import { DisposableEmailSection } from './DisposableEmailSection.tsx'
import { EmailDomainSection } from './EmailDomainSection.tsx'
import { IpSignalsSection } from './IpSignalsSection.tsx'
import { LockableSection } from './LockableSection.tsx'
import { sectionMatchesFilter } from './scoringFilter.ts'
import {
  HOMOGLYPH_SIG, DECORATIVE_SIG, MX_CUSTOM_PROVIDERS_SIG, EMAIL_TLD_SIGS, ACCOUNT_SIGNUP_SIGS, COMMERCIAL_STATIC_SIGS,
  USERNAME_SIGS, DISPOSABLE_EMAIL_SIGS, EMAIL_DOMAIN_SIGS, DOMAIN_AGE_SIG, ACCOUNT_PROFILE_SIGS,
  ACTIVITY_SIGS, POST_SIGS, IP_SIGS, IP_SECTION_SIGS, SECTION_TITLES, ALL_STATIC_SIGS,
} from './scoring-signal-defs.ts'

interface Props {
  suspiciousTldsEnabled: boolean; setSuspiciousTldsEnabled: (v: boolean) => void
  suspiciousTldsScore: number; setSuspiciousTldsScore: (v: number) => void
  useCustomTlds: boolean; setUseCustomTlds: (v: boolean) => void
  tldListText: string; setTldListText: (v: string) => void

  commonTldsEnabled: boolean; setCommonTldsEnabled: (v: boolean) => void
  commonTldsScore: number; setCommonTldsScore: (v: number) => void
  useCustomCommonTlds: boolean; setUseCustomCommonTlds: (v: boolean) => void
  commonTldListText: string; setCommonTldListText: (v: string) => void

  nightSignupEnabled: boolean; setNightSignupEnabled: (v: boolean) => void
  nightSignupScore: number; setNightSignupScore: (v: number) => void

  subdomainEnabled: boolean; setSubdomainEnabled: (v: boolean) => void
  subdomainScore: number; setSubdomainScore: (v: number) => void

  paymentDomainsEnabled: boolean; setPaymentDomainsEnabled: (v: boolean) => void
  paymentDomainsScore: number; setPaymentDomainsScore: (v: number) => void
  useCustomPaymentDomains: boolean; setUseCustomPaymentDomains: (v: boolean) => void
  paymentDomainListText: string; setPaymentDomainListText: (v: string) => void

  commercialDomainsEnabled: boolean; setCommercialDomainsEnabled: (v: boolean) => void
  commercialDomainsScore: number; setCommercialDomainsScore: (v: number) => void
  useCustomCommercialDomains: boolean; setUseCustomCommercialDomains: (v: boolean) => void
  commercialDomainListText: string; setCommercialDomainListText: (v: string) => void

  languageCheckEnabled: boolean; setLanguageCheckEnabled: (v: boolean) => void
  languageCheckScore: number; setLanguageCheckScore: (v: number) => void
  homoglyphMatchingEnabled: boolean; setHomoglyphMatchingEnabled: (v: boolean) => void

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
  decorativeScriptEnabled: boolean; setDecorativeScriptEnabled: (v: boolean) => void
  decorativeScriptBands: DecorativeBand[]; setDecorativeScriptBands: (v: DecorativeBand[]) => void
  maxAccountAgeDays: number

  keywordLists: CommercialKeywordListConfig[]
  setKeywordLists: (v: CommercialKeywordListConfig[]) => void
  customKeywordGroups: CustomKeywordGroupConfig[]
  setCustomKeywordGroups: (v: CustomKeywordGroupConfig[]) => void
  useCustomCommonProviders: boolean; setUseCustomCommonProviders: (v: boolean) => void
  commonProviderListText: string; setCommonProviderListText: (v: string) => void
  customDisposableListText: string; setCustomDisposableListText: (v: string) => void
  domainAgeEnabled: boolean; setDomainAgeEnabled: (v: boolean) => void
  domainAgeBands: DomainAgeBand[]; setDomainAgeBands: (v: DomainAgeBand[]) => void
  multipleIpsEnabled: boolean; setMultipleIpsEnabled: (v: boolean) => void
  multipleIpsBands: IpCountBand[]; setMultipleIpsBands: (v: IpCountBand[]) => void
  multipleCountriesEnabled: boolean; setMultipleCountriesEnabled: (v: boolean) => void
  multipleCountriesBands: IpCountBand[]; setMultipleCountriesBands: (v: IpCountBand[]) => void
  mxCustomProvidersEnabled: boolean; setMxCustomProvidersEnabled: (v: boolean) => void
  mxCustomProviderEntries: MxProviderEntry[]; setMxCustomProviderEntries: (v: MxProviderEntry[]) => void
  useCustomVpsHostKeywords: boolean; setUseCustomVpsHostKeywords: (v: boolean) => void
  vpsHostKeywordListText: string; setVpsHostKeywordListText: (v: string) => void
  asnBlocklistText: string; setAsnBlocklistText: (v: string) => void

  usernameSignals: UsernameSignalsConfig; setUsernameSignals: (v: UsernameSignalsConfig) => void
  emailSignals: EmailSignalsConfig; setEmailSignals: (v: EmailSignalsConfig) => void
  sfsRegion: 'global' | 'eu'; setSfsRegion: (v: 'global' | 'eu') => void
  accountSignals: AccountSignalsConfig; setAccountSignals: (v: AccountSignalsConfig) => void
  activitySignals: ActivitySignalsConfig; setActivitySignals: (v: ActivitySignalsConfig) => void
  postSignals: PostSignalsConfig; setPostSignals: (v: PostSignalsConfig) => void
  ipSignals: IpSignalsConfig; setIpSignals: (v: IpSignalsConfig) => void
  ipqsCount: number
  // True when the caller's plan doesn't include custom keyword/list
  // overrides — the sections below that edit custom lists
  // are visually locked and show default values only.
  customListsLocked?: boolean
  // Filter query, owned by the parent so sections rendered outside this one
  // (vendor reputation, deployment extras) follow the same box. Falls back
  // to local state when omitted.
  filterText?: string; setFilterText?: (v: string) => void
  // Checks living in those outside sections, for the "No checks match" note.
  extraSearch?: Array<{ title: string; signals: Array<{ label: string; desc: string }> }>
}

export function ScoringTestsSection(p: Props) {
  const [localFilter, setLocalFilter] = useState('')
  const filterText = p.filterText ?? localFilter
  const setFilterText = p.setFilterText ?? setLocalFilter

  const uSig = signalAccessor(p.usernameSignals, p.setUsernameSignals)
  const aSig = signalAccessor(p.accountSignals, p.setAccountSignals)
  const actSig = signalAccessor(p.activitySignals, p.setActivitySignals)
  const postSig = signalAccessor(p.postSignals, p.setPostSignals)

  const q = filterText.trim().toLowerCase()
  const anyMatch = q.length < 2 || (
    SECTION_TITLES.some(t => t.toLowerCase().includes(q)) ||
    ALL_STATIC_SIGS.some(s => s.label.toLowerCase().includes(q) || s.desc.toLowerCase().includes(q)) ||
    p.keywordLists.some(l => l.label.toLowerCase().includes(q)) ||
    p.customKeywordGroups.some(g => g.label.toLowerCase().includes(q)) ||
    (p.extraSearch ?? []).some(s => sectionMatchesFilter(s.title, s.signals, filterText))
  )

  // The section counts below, plus the vendor reputation checks.
  const totalChecks = EMAIL_TLD_SIGS.length + ACCOUNT_SIGNUP_SIGS.length + (2 + p.keywordLists.length) +
    p.customKeywordGroups.length + USERNAME_SIGS.length + (DISPOSABLE_EMAIL_SIGS.length + 1) + (EMAIL_DOMAIN_SIGS.length + 1) +
    (ACCOUNT_PROFILE_SIGS.length + 1) + ACTIVITY_SIGS.length + POST_SIGS.length + IP_SECTION_SIGS.length + p.ipqsCount

  // How many checks in each section are on, for the section headers.
  const onCount = (...flags: boolean[]) => flags.filter(Boolean).length
  const keysOn = <T extends object>(cfg: T, defs: { key: keyof T }[]) =>
    defs.filter((d) => (cfg[d.key] as { enabled: boolean }).enabled).length
  const on = {
    emailTld: onCount(p.suspiciousTldsEnabled, p.commonTldsEnabled, p.subdomainEnabled),
    accountSignup: onCount(p.nightSignupEnabled, p.languageCheckEnabled, p.noAvatarEnabled, p.emptyBioEnabled,
      p.noHeaderEnabled, p.noPostsEnabled, p.inviteChainEnabled, p.unconfirmedEmailEnabled),
    commercial: onCount(p.paymentDomainsEnabled, p.commercialDomainsEnabled, ...p.keywordLists.map((l) => l.enabled)),
    customGroups: onCount(...p.customKeywordGroups.map((g) => g.enabled)),
    username: keysOn(p.usernameSignals, USERNAME_SIGS),
    disposable: keysOn(p.emailSignals, DISPOSABLE_EMAIL_SIGS) + onCount(p.mxCustomProvidersEnabled),
    emailDomain: keysOn(p.emailSignals, EMAIL_DOMAIN_SIGS) + onCount(p.domainAgeEnabled),
    accountProfile: keysOn(p.accountSignals, ACCOUNT_PROFILE_SIGS) + onCount(p.decorativeScriptEnabled),
    activity: keysOn(p.activitySignals, ACTIVITY_SIGS),
    post: keysOn(p.postSignals, POST_SIGS),
    ip: keysOn(p.ipSignals, IP_SIGS) + onCount(p.multipleIpsEnabled, p.multipleCountriesEnabled),
  }

  return (
    <div className="pt-3 border-t border-gray-100">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">
        Scoring checks
        <span className="text-gray-300 font-normal normal-case tracking-normal ml-1.5">{totalChecks}</span>
      </p>
      <div className="relative mb-3">
        <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-indigo-400 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" />
        </svg>
        <input
          type="text"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="Filter checks…"
          className="w-full pl-8 pr-8 py-2 text-sm border-2 border-indigo-200 rounded-lg bg-indigo-50 placeholder:text-indigo-300 text-gray-700 focus:outline-none focus:border-indigo-400 focus:bg-white transition-colors"
        />
        {filterText && (
          <button
            onClick={() => setFilterText('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-indigo-300 hover:text-indigo-500 transition-colors"
            aria-label="Clear filter"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>
      {!filterText && <p className="text-xs text-gray-400 mb-2">Click a section to expand and configure its checks.</p>}

      <div className="px-3 py-2.5 border border-gray-200 rounded-lg">
        <div className="flex items-start gap-2.5">
          <Toggle on={p.homoglyphMatchingEnabled} onToggle={() => p.setHomoglyphMatchingEnabled(!p.homoglyphMatchingEnabled)} />
          <div>
            <span className={`text-sm font-medium ${p.homoglyphMatchingEnabled ? 'text-gray-800' : 'text-gray-400'}`}>
              <Highlight text={HOMOGLYPH_SIG.label} filter={filterText} />
            </span>
            <p className="text-xs text-gray-400 mt-0.5">
              <Highlight text={HOMOGLYPH_SIG.desc} filter={filterText} />
            </p>
            <HomoglyphDetails />
          </div>
        </div>
      </div>

      {/* Email TLD & subdomain */}
      <CollapsibleSection title="Email TLD & subdomain" count={EMAIL_TLD_SIGS.length} on={on.emailTld} filterText={filterText} signals={EMAIL_TLD_SIGS}>
        <EmailTldSection
          suspiciousTldsEnabled={p.suspiciousTldsEnabled} setSuspiciousTldsEnabled={p.setSuspiciousTldsEnabled}
          suspiciousTldsScore={p.suspiciousTldsScore} setSuspiciousTldsScore={p.setSuspiciousTldsScore}
          useCustomTlds={p.useCustomTlds} setUseCustomTlds={p.setUseCustomTlds}
          tldListText={p.tldListText} setTldListText={p.setTldListText}
          commonTldsEnabled={p.commonTldsEnabled} setCommonTldsEnabled={p.setCommonTldsEnabled}
          commonTldsScore={p.commonTldsScore} setCommonTldsScore={p.setCommonTldsScore}
          useCustomCommonTlds={p.useCustomCommonTlds} setUseCustomCommonTlds={p.setUseCustomCommonTlds}
          commonTldListText={p.commonTldListText} setCommonTldListText={p.setCommonTldListText}
          subdomainEnabled={p.subdomainEnabled} setSubdomainEnabled={p.setSubdomainEnabled}
          subdomainScore={p.subdomainScore} setSubdomainScore={p.setSubdomainScore}
          filterText={filterText}
          customListsLocked={p.customListsLocked}
        />
      </CollapsibleSection>

      {/* Account & signup checks */}
      <CollapsibleSection title="Account & signup checks" count={ACCOUNT_SIGNUP_SIGS.length} on={on.accountSignup} filterText={filterText} signals={ACCOUNT_SIGNUP_SIGS}>
        <AccountSignupSection
          nightSignupEnabled={p.nightSignupEnabled} setNightSignupEnabled={p.setNightSignupEnabled}
          nightSignupScore={p.nightSignupScore} setNightSignupScore={p.setNightSignupScore}
          languageCheckEnabled={p.languageCheckEnabled} setLanguageCheckEnabled={p.setLanguageCheckEnabled}
          languageCheckScore={p.languageCheckScore} setLanguageCheckScore={p.setLanguageCheckScore}
          noAvatarEnabled={p.noAvatarEnabled} setNoAvatarEnabled={p.setNoAvatarEnabled}
          noAvatarScore={p.noAvatarScore} setNoAvatarScore={p.setNoAvatarScore}
          emptyBioEnabled={p.emptyBioEnabled} setEmptyBioEnabled={p.setEmptyBioEnabled}
          emptyBioScore={p.emptyBioScore} setEmptyBioScore={p.setEmptyBioScore}
          noHeaderEnabled={p.noHeaderEnabled} setNoHeaderEnabled={p.setNoHeaderEnabled}
          noHeaderScore={p.noHeaderScore} setNoHeaderScore={p.setNoHeaderScore}
          noPostsEnabled={p.noPostsEnabled} setNoPostsEnabled={p.setNoPostsEnabled}
          noPostsScore={p.noPostsScore} setNoPostsScore={p.setNoPostsScore}
          inviteChainEnabled={p.inviteChainEnabled} setInviteChainEnabled={p.setInviteChainEnabled}
          inviteChainScore={p.inviteChainScore} setInviteChainScore={p.setInviteChainScore}
          unconfirmedEmailEnabled={p.unconfirmedEmailEnabled} setUnconfirmedEmailEnabled={p.setUnconfirmedEmailEnabled}
          unconfirmedEmailBands={p.unconfirmedEmailBands} setUnconfirmedEmailBands={p.setUnconfirmedEmailBands}
          maxAccountAgeDays={p.maxAccountAgeDays}
          filterText={filterText}
        />
      </CollapsibleSection>

      {/* Commercial & spam filters */}
      <CollapsibleSection
        title="Commercial & spam filters"
        count={2 + p.keywordLists.length}
        on={on.commercial}
        filterText={filterText}
        signals={[...COMMERCIAL_STATIC_SIGS, ...p.keywordLists.map(l => ({ label: l.label, desc: '' }))]}
      >
        <CommercialFiltersSection
          paymentDomainsEnabled={p.paymentDomainsEnabled} setPaymentDomainsEnabled={p.setPaymentDomainsEnabled}
          paymentDomainsScore={p.paymentDomainsScore} setPaymentDomainsScore={p.setPaymentDomainsScore}
          useCustomPaymentDomains={p.useCustomPaymentDomains} setUseCustomPaymentDomains={p.setUseCustomPaymentDomains}
          paymentDomainListText={p.paymentDomainListText} setPaymentDomainListText={p.setPaymentDomainListText}
          commercialDomainsEnabled={p.commercialDomainsEnabled} setCommercialDomainsEnabled={p.setCommercialDomainsEnabled}
          commercialDomainsScore={p.commercialDomainsScore} setCommercialDomainsScore={p.setCommercialDomainsScore}
          useCustomCommercialDomains={p.useCustomCommercialDomains} setUseCustomCommercialDomains={p.setUseCustomCommercialDomains}
          commercialDomainListText={p.commercialDomainListText} setCommercialDomainListText={p.setCommercialDomainListText}
          keywordLists={p.keywordLists} setKeywordLists={p.setKeywordLists}
          filterText={filterText}
          customListsLocked={p.customListsLocked}
        />
      </CollapsibleSection>

      {/* Custom keyword groups */}
      <CollapsibleSection
        title="Custom keyword groups"
        count={p.customKeywordGroups.length}
        on={on.customGroups}
        filterText={filterText}
        signals={p.customKeywordGroups.map(g => ({ label: g.label }))}
      >
        <LockableSection locked={p.customListsLocked}>
          <div className="divide-y divide-gray-100">
            {p.customKeywordGroups.length === 0 && (
              <p className="px-3 py-2.5 text-xs text-gray-400">No groups yet. Add one below to flag accounts whose bio, display name, or posts contain specific words or phrases.</p>
            )}
            {p.customKeywordGroups.map((group, i) => (
              <CustomGroupRow
                key={group.id}
                group={group}
                onChange={(updated) => {
                  const next = [...p.customKeywordGroups]; next[i] = updated; p.setCustomKeywordGroups(next)
                }}
                onRemove={() => p.setCustomKeywordGroups(p.customKeywordGroups.filter((_, j) => j !== i))}
              />
            ))}
            <AddGroupForm onAdd={(g) => p.setCustomKeywordGroups([...p.customKeywordGroups, g])} />
          </div>
        </LockableSection>
      </CollapsibleSection>

      {/* Username pattern signals */}
      <CollapsibleSection title="Username pattern signals" count={USERNAME_SIGS.length} on={on.username} filterText={filterText} signals={USERNAME_SIGS}>
        {USERNAME_SIGS.map(def => def.key === 'similarUsername' ? (
          <div key={def.key}>
            <MatchTierRow
              signalKey="similarUsername" label={def.label} desc={def.desc} filterText={filterText}
              check={p.usernameSignals.similarUsername}
              onChange={(similarUsername) => p.setUsernameSignals({ ...p.usernameSignals, similarUsername })}
            />
            {p.usernameSignals.similarUsername.enabled && (
              <SimilarUsernameOptions
                check={p.usernameSignals.similarUsername}
                onChange={(similarUsername) => p.setUsernameSignals({ ...p.usernameSignals, similarUsername })}
              />
            )}
          </div>
        ) : def.key === 'usernameTemplate' ? (
          <div key={def.key}>
            <MatchTierRow
              signalKey="usernameTemplate" label={def.label} desc={def.desc} filterText={filterText}
              check={p.usernameSignals.usernameTemplate}
              onChange={(usernameTemplate) => p.setUsernameSignals({ ...p.usernameSignals, usernameTemplate })}
            />
            {p.usernameSignals.usernameTemplate.enabled && (
              <UsernameTemplateOptions
                check={p.usernameSignals.usernameTemplate}
                onChange={(usernameTemplate) => p.setUsernameSignals({ ...p.usernameSignals, usernameTemplate })}
              />
            )}
          </div>
        ) : def.key === 'numberedUsername' ? (
          <MatchTierRow
            key={def.key} signalKey="numberedUsername" label={def.label} desc={def.desc} filterText={filterText}
            check={p.usernameSignals.numberedUsername}
            onChange={(numberedUsername) => p.setUsernameSignals({ ...p.usernameSignals, numberedUsername })}
          />
        ) : (
          <SignalRow key={def.key} label={def.label} desc={def.desc} subtract={def.subtract} {...uSig(def.key)} filterText={filterText} />
        ))}
      </CollapsibleSection>

      {/* Disposable email (MX_CUSTOM_PROVIDERS_SIG is rendered here via MxProviderListRow, so include it in the section's search/count) */}
      <CollapsibleSection title="Disposable email" count={DISPOSABLE_EMAIL_SIGS.length + 1} on={on.disposable} filterText={filterText} signals={[...DISPOSABLE_EMAIL_SIGS, MX_CUSTOM_PROVIDERS_SIG]}>
        <DisposableEmailSection
          emailSignals={p.emailSignals} setEmailSignals={p.setEmailSignals}
          customDisposableListText={p.customDisposableListText} setCustomDisposableListText={p.setCustomDisposableListText}
          mxCustomProvidersEnabled={p.mxCustomProvidersEnabled} setMxCustomProvidersEnabled={p.setMxCustomProvidersEnabled}
          mxCustomProviderEntries={p.mxCustomProviderEntries} setMxCustomProviderEntries={p.setMxCustomProviderEntries}
          filterText={filterText}
          customListsLocked={p.customListsLocked}
        />
      </CollapsibleSection>

      {/* Email domain signals */}
      <CollapsibleSection title="Email domain signals" count={EMAIL_DOMAIN_SIGS.length + 1} on={on.emailDomain} filterText={filterText} signals={[...EMAIL_DOMAIN_SIGS, DOMAIN_AGE_SIG]}>
        <EmailDomainSection
          emailSignals={p.emailSignals} setEmailSignals={p.setEmailSignals}
          useCustomCommonProviders={p.useCustomCommonProviders} setUseCustomCommonProviders={p.setUseCustomCommonProviders}
          commonProviderListText={p.commonProviderListText} setCommonProviderListText={p.setCommonProviderListText}
          domainAgeEnabled={p.domainAgeEnabled} setDomainAgeEnabled={p.setDomainAgeEnabled}
          domainAgeBands={p.domainAgeBands} setDomainAgeBands={p.setDomainAgeBands}
          sfsRegion={p.sfsRegion} setSfsRegion={p.setSfsRegion}
          filterText={filterText}
          customListsLocked={p.customListsLocked}
        />
      </CollapsibleSection>

      {/* Account & profile signals (DECORATIVE_SIG is rendered here via DecorativeScriptRow, so include it in the section's search/count) */}
      <CollapsibleSection title="Account & profile signals" count={ACCOUNT_PROFILE_SIGS.length + 1} on={on.accountProfile} filterText={filterText} signals={[...ACCOUNT_PROFILE_SIGS, DECORATIVE_SIG]}>
        {ACCOUNT_PROFILE_SIGS.map(def => def.key === 'sharedDisplayName' ? (
          <MatchTierRow
            key={def.key} signalKey="sharedDisplayName" label={def.label} desc={def.desc} filterText={filterText}
            check={p.accountSignals.sharedDisplayName}
            onChange={(sharedDisplayName) => p.setAccountSignals({ ...p.accountSignals, sharedDisplayName })}
          />
        ) : (
          <SignalRow key={def.key} label={def.label} desc={def.desc} subtract={def.subtract} {...aSig(def.key)} filterText={filterText} />
        ))}
        <DecorativeScriptRow
          label={DECORATIVE_SIG.label} desc={DECORATIVE_SIG.desc} filterText={filterText}
          enabled={p.decorativeScriptEnabled} onToggle={() => p.setDecorativeScriptEnabled(!p.decorativeScriptEnabled)}
          bands={p.decorativeScriptBands} onChange={p.setDecorativeScriptBands}
        />
      </CollapsibleSection>

      {/* Activity & timing signals */}
      <CollapsibleSection title="Activity & timing signals" count={ACTIVITY_SIGS.length} on={on.activity} filterText={filterText} signals={ACTIVITY_SIGS}>
        {ACTIVITY_SIGS.map(def => def.key === 'inviteRequestDuplicate' || def.key === 'inviteRequestNearDuplicate' ? (
          <MatchTierRow
            key={def.key} signalKey={def.key} label={def.label} desc={def.desc} filterText={filterText}
            check={p.activitySignals[def.key]}
            onChange={(check) => p.setActivitySignals({ ...p.activitySignals, [def.key]: check })}
          />
        ) : (
          <SignalRow key={def.key} label={def.label} desc={def.desc} subtract={def.subtract} {...actSig(def.key)} filterText={filterText} />
        ))}
      </CollapsibleSection>

      {/* Post content signals */}
      <CollapsibleSection title="Post content signals" count={POST_SIGS.length} on={on.post} filterText={filterText} signals={POST_SIGS}>
        {POST_SIGS.map(def => (
          <SignalRow key={def.key} label={def.label} desc={def.desc} subtract={def.subtract} {...postSig(def.key)} filterText={filterText} />
        ))}
      </CollapsibleSection>

      {/* IP signals */}
      <CollapsibleSection title="IP signals" count={IP_SECTION_SIGS.length} on={on.ip} filterText={filterText} signals={IP_SECTION_SIGS}>
        <IpSignalsSection
          ipSignals={p.ipSignals} setIpSignals={p.setIpSignals}
          useCustomVpsHostKeywords={p.useCustomVpsHostKeywords} setUseCustomVpsHostKeywords={p.setUseCustomVpsHostKeywords}
          vpsHostKeywordListText={p.vpsHostKeywordListText} setVpsHostKeywordListText={p.setVpsHostKeywordListText}
          asnBlocklistText={p.asnBlocklistText} setAsnBlocklistText={p.setAsnBlocklistText}
          multipleIpsEnabled={p.multipleIpsEnabled} setMultipleIpsEnabled={p.setMultipleIpsEnabled}
          multipleIpsBands={p.multipleIpsBands} setMultipleIpsBands={p.setMultipleIpsBands}
          multipleCountriesEnabled={p.multipleCountriesEnabled} setMultipleCountriesEnabled={p.setMultipleCountriesEnabled}
          multipleCountriesBands={p.multipleCountriesBands} setMultipleCountriesBands={p.setMultipleCountriesBands}
          filterText={filterText}
          customListsLocked={p.customListsLocked}
        />
      </CollapsibleSection>

      {filterText.length >= 2 && !anyMatch && (
        <p className="text-xs text-gray-400 py-4 text-center">No checks match "{filterText}"</p>
      )}

    </div>
  )
}
