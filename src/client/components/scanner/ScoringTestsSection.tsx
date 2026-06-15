import { useState } from 'react'
import { DEFAULT_COMMON_TLDS, DEFAULT_SUSPICIOUS_TLDS, DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS, DEFAULT_COMMON_PROVIDERS } from '../../../shared/scanner-defaults.ts'
import type { CommercialKeywordListConfig, CustomKeywordGroupConfig } from '../../../shared/scanner-defaults.ts'
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import { Toggle, ScoreInput, SignalRow, signalAccessor, CollapsibleSection, Highlight } from './ScoringPrimitives.tsx'
import { KeywordListRow, AddLanguageForm } from './CommercialKeywordLists.tsx'
import { CustomGroupRow, AddGroupForm } from './CustomKeywordGroups.tsx'
import { HomoglyphDetails } from './HomoglyphTester.tsx'

// Signal metadata — single source of truth for labels/descriptions used in both rendering and search.
type SigDef = { label: string; desc: string }
type KeyedSigDef<K extends string> = SigDef & { key: K; link?: { href: string; label: string } }

const HOMOGLYPH_SIG: SigDef = {
  label: 'Homoglyph matching',
  desc: 'Catches zero-width characters, fullwidth/math/script alphabets, ligatures, accented variants, and Cyrillic/Greek lookalikes used to evade keyword filters.',
}

const EMAIL_TLD_SIGS: SigDef[] = [
  { label: 'Suspicious email TLD', desc: 'Flags accounts with email domains like .xyz, .tk, .top' },
  { label: 'Uncommon email TLD', desc: 'Adds score if the signup email TLD is not in the allowlist below' },
  { label: 'Email domain subdomains', desc: 'Score multiplied by number of subdomains' },
]

const ACCOUNT_SIGNUP_SIGS: SigDef[] = [
  { label: 'Middle-of-night signup', desc: 'Flags accounts created 1am–6am (requires timezone)' },
  { label: 'Bio language check', desc: "Flags bios whose language doesn't match the instance language" },
  { label: 'No profile picture', desc: 'Full score after 24h, half after 20min' },
  { label: 'Empty bio', desc: 'Flags accounts with no bio after 20+ min' },
  { label: 'No header/banner image', desc: 'Flags accounts with no banner after 24h' },
  { label: 'Zero posts', desc: 'Flags accounts with no posts after 20+ min' },
  { label: 'Invite chain', desc: 'Flags accounts invited by a previously actioned account' },
]

const COMMERCIAL_STATIC_SIGS: SigDef[] = [
  { label: 'Payment/fundraising links in profile fields', desc: 'Flags profiles linking to PayPal, Patreon, OnlyFans, etc.' },
  { label: 'Commercial platform links in profile fields', desc: 'Flags profiles linking to Shopify, Etsy, etc.' },
  { label: 'Commercial keyword lists', desc: 'Score per match × number of matches.' },
]

const USERNAME_SIGS: KeyedSigDef<keyof UsernameSignalsConfig>[] = [
  { key: 'trailingDigits', label: 'Trailing digits', desc: '6+ trailing digits (full score), 4+ (×0.72), 2+ (×0.32)' },
  { key: 'digitRatio', label: 'High digit ratio', desc: '>50% digits in username (full score), >35% (×0.5)' },
  { key: 'vowelRatio', label: 'Low vowel ratio', desc: '<10% vowels in username (full score), <20% (×0.48)' },
  { key: 'hex', label: 'Hex/UUID-like', desc: 'Username looks like a UUID or hex string' },
  { key: 'length', label: 'Very long username', desc: '>24 characters (full score), >18 (×0.5)' },
  { key: 'consonantRun', label: 'Long consonant run', desc: '5+ consecutive consonants in a row' },
  { key: 'botPattern', label: 'Bot name pattern', desc: 'Matches FirstName_LastName or Name+NNxx templates' },
]

const EMAIL_DOMAIN_SIGS: KeyedSigDef<keyof EmailSignalsConfig>[] = [
  { key: 'disposableLocal', label: 'Disposable email (local list)', desc: 'Domain is in the built-in list of 5,438 disposable providers.', link: { href: 'https://github.com/disposable-email-domains/disposable-email-domains', label: 'Source' } },
  { key: 'notCommonProvider', label: 'Not a common provider', desc: 'Domain is not a well-known email provider' },
  { key: 'noMx', label: 'No MX record', desc: 'Email domain has no mail exchange records' },
  { key: 'mxDisposable', label: 'MX delegates to disposable', desc: 'MX record points to a known disposable email provider' },
  { key: 'stopForumSpam', label: 'Stop Forum Spam', desc: 'Email found in the Stop Forum Spam database', link: { href: 'https://www.stopforumspam.com/', label: 'via stopforumspam.org API' } },
  { key: 'gravatar', label: 'Has Gravatar (good signal)', desc: 'Subtracted from score — account has an established Gravatar', link: { href: 'https://docs.gravatar.com/api/avatars/images/', label: 'via Gravatar API' } },
  { key: 'spfMissing', label: 'No Sender Policy Framework record', desc: 'Email domain has no SPF (Sender Policy Framework) record' },
  { key: 'spfPermissive', label: 'Permissive Sender Policy Framework', desc: "SPF record doesn't restrict who can send email for this domain" },
  { key: 'dmarcMissing', label: 'No DMARC policy', desc: 'Email domain has no DMARC (Domain-based Message Authentication, Reporting, and Conformance) record' },
  { key: 'dmarcPolicyNone', label: 'DMARC monitoring only', desc: 'DMARC (Domain-based Message Authentication, Reporting, and Conformance) policy is p=none (monitoring, not enforcement)' },
  { key: 'domainUnreachable', label: 'Domain unreachable', desc: 'Email domain does not respond on HTTPS' },
  { key: 'domainNumbers', label: 'Digits in domain', desc: 'Email domain base contains 2+ consecutive digits' },
  { key: 'localDigits', label: 'Digits in local part', desc: '6+ digits in email local part (full score), 4+ (×0.67), 2+ (×0.33)' },
  { key: 'localVowelRatio', label: 'Low vowels in local part', desc: '<10% vowels in the local part of the email address' },
]

const ACCOUNT_PROFILE_SIGS: KeyedSigDef<keyof AccountSignalsConfig>[] = [
  { key: 'earlyAvatar', label: 'Avatar set immediately', desc: 'Profile picture uploaded within 1 minute of account creation' },
  { key: 'earlyLinks', label: 'Links added immediately', desc: 'Profile links added within 1 min (score per link; 4 min = ×0.42)' },
  { key: 'earlyBio', label: 'Bio added immediately', desc: 'Bio filled in within 1 minute of account creation' },
  { key: 'bioRandomChars', label: 'Bio looks random', desc: 'Bio has <10% vowels — likely machine-generated text' },
  { key: 'bioConsonantRun', label: 'Bio consonant run', desc: 'Bio contains 6+ consecutive consonants' },
  { key: 'botSelfReport', label: 'Bot self-report', desc: 'Account identifies itself as a bot in the profile' },
  { key: 'displayNameUrl', label: 'URL in display name', desc: 'Display name contains a URL' },
  { key: 'displayNameCaps', label: 'All-caps display name', desc: 'Display name is entirely uppercase' },
  { key: 'displayNameEmoji', label: 'Emoji-heavy display name', desc: 'Display name contains 5 or more emoji' },
  { key: 'displayNameBusiness', label: 'Business entity in name', desc: 'Display name contains a corporate suffix (Ltd, LLC, GmbH, Inc…)' },
  { key: 'sharedDisplayName', label: 'Display name shared with other new accounts', desc: 'Same display name used by ≥2 accounts in this scan batch — 1 other: ×0.5 score, 2+ others: full score' },
  { key: 'noDisplayName', label: 'No display name', desc: 'Account has not set a display name' },
  { key: 'profilePrice', label: 'Price/currency in profile', desc: 'Profile or first post contains a price or currency pattern' },
  { key: 'profilePhone', label: 'Phone number in profile', desc: 'Profile or first post contains a phone number' },
  { key: 'profileBusinessEmoji', label: 'Business emoji in profile', desc: 'Profile or first post contains: 💰 💸 🛒 🛍 📦 📈 📊 💼 🏪 🏬 🏢' },
  { key: 'invisibleChars', label: 'Invisible/zero-width chars', desc: 'Bio, display name, or posts contain zero-width spaces, bidi overrides, or other invisible characters (often used to obfuscate keywords)' },
]

const ACTIVITY_SIGS: KeyedSigDef<keyof ActivitySignalsConfig>[] = [
  { key: 'followingFast', label: 'Following fast', desc: '>=40 follows in 1h (full score), >300 in 24h (×0.75)' },
  { key: 'earlyPost', label: 'Early first post', desc: 'First post within 2 minutes of signup (full score), <10 min (×0.48)' },
  { key: 'postRate', label: 'High post rate', desc: '>10 posts in first hour (full score), >10/hr (×0.71), >3/hr (×0.34)' },
  { key: 'fastConfirmation', label: 'Instant confirmation', desc: 'Account confirmed <5s (full), <15s (×0.48), <30s (×0.24), <60s (×0.08)' },
  { key: 'inviteRequestShort', label: 'Short invite request', desc: 'Invite request text is under 10 characters' },
  { key: 'inviteRequestRepeats', label: 'Repeated chars in invite', desc: 'Invite request contains repeated character sequences' },
  { key: 'inviteRequestEqualsUsername', label: 'Invite request matches username', desc: "Invite request text is identical to the account's username (low-effort signup)" },
  { key: 'firstFollowBskyBridgy', label: 'First follow is Bluesky bridge', desc: 'First account followed is @bsky.brid.gy@bsky.brid.gy (Bluesky bridge bot)' },
]

const POST_SIGS: KeyedSigDef<keyof PostSignalsConfig>[] = [
  { key: 'duplicatePosts', label: 'Duplicate posts', desc: '>50% of sampled posts are identical or near-identical' },
  { key: 'hashtagSpam', label: 'Hashtag spam', desc: 'Average >10 hashtags/post (full score), >5 (×0.48)' },
  { key: 'mentionSpam', label: 'Mention spam', desc: 'Average >5 mentions/post (full score), >2 (×0.48)' },
  { key: 'paymentLink', label: 'Payment link in posts', desc: 'Post body contains a link to: PayPal, Venmo, Cash App, Stripe, Ko-fi, Patreon, Buy Me a Coffee, GoFundMe, OnlyFans, GitHub Sponsors, Kickstarter, Indiegogo, Open Collective, or Square' },
  { key: 'urlOnly', label: 'URL-only posts', desc: '>70% of posts contain only a URL with no other text' },
  { key: 'burstPosting', label: 'Burst posting', desc: '5+ posts in <2 minutes (full score), <10 min (×0.48)' },
]

const IP_SIGS: KeyedSigDef<keyof IpSignalsConfig>[] = [
  { key: 'torExit', label: 'Tor exit node', desc: 'Signup IP is a known Tor exit node', link: { href: 'https://2019.www.torproject.org/projects/tordnsel.html.en', label: 'via Tor Project DNS exit list' } },
  { key: 'sharedIp', label: 'IP shared with other new accounts', desc: 'Signup IP used by ≥2 other recent accounts (full score), 1 other (×0.67)' },
]

// All static searchable text — used for "no results" detection. Section titles are included
// so that searching e.g. "activity" correctly reports a match even if no signal label matches.
const SECTION_TITLES = [
  'Email TLD & subdomain', 'Account & signup checks', 'Commercial & spam filters',
  'Custom keyword groups', 'Username pattern signals', 'Email domain signals',
  'Account & profile signals', 'Activity & timing signals', 'Post content signals', 'IP signals',
]
const ALL_STATIC_SIGS: SigDef[] = [
  HOMOGLYPH_SIG,
  ...EMAIL_TLD_SIGS, ...ACCOUNT_SIGNUP_SIGS, ...COMMERCIAL_STATIC_SIGS,
  ...USERNAME_SIGS, ...EMAIL_DOMAIN_SIGS, ...ACCOUNT_PROFILE_SIGS,
  ...ACTIVITY_SIGS, ...POST_SIGS, ...IP_SIGS,
]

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

  keywordLists: CommercialKeywordListConfig[]
  setKeywordLists: (v: CommercialKeywordListConfig[]) => void
  customKeywordGroups: CustomKeywordGroupConfig[]
  setCustomKeywordGroups: (v: CustomKeywordGroupConfig[]) => void
  useCustomCommonProviders: boolean; setUseCustomCommonProviders: (v: boolean) => void
  commonProviderListText: string; setCommonProviderListText: (v: string) => void

  usernameSignals: UsernameSignalsConfig; setUsernameSignals: (v: UsernameSignalsConfig) => void
  emailSignals: EmailSignalsConfig; setEmailSignals: (v: EmailSignalsConfig) => void
  accountSignals: AccountSignalsConfig; setAccountSignals: (v: AccountSignalsConfig) => void
  activitySignals: ActivitySignalsConfig; setActivitySignals: (v: ActivitySignalsConfig) => void
  postSignals: PostSignalsConfig; setPostSignals: (v: PostSignalsConfig) => void
  ipSignals: IpSignalsConfig; setIpSignals: (v: IpSignalsConfig) => void
  ipqsCount: number
}

export function ScoringTestsSection(p: Props) {
  const [filterText, setFilterText] = useState('')

  const uSig = signalAccessor(p.usernameSignals, p.setUsernameSignals)
  const eSig = signalAccessor(p.emailSignals, p.setEmailSignals)
  const aSig = signalAccessor(p.accountSignals, p.setAccountSignals)
  const actSig = signalAccessor(p.activitySignals, p.setActivitySignals)
  const postSig = signalAccessor(p.postSignals, p.setPostSignals)
  const ipSig = signalAccessor(p.ipSignals, p.setIpSignals)

  const updateList = (index: number, updated: CommercialKeywordListConfig) => {
    const next = [...p.keywordLists]
    next[index] = updated
    p.setKeywordLists(next)
  }

  const removeList = (index: number) => {
    p.setKeywordLists(p.keywordLists.filter((_, i) => i !== index))
  }

  const [suspTldSig, commonTldSig, subdomainSig] = EMAIL_TLD_SIGS
  const [nightSignupSig, langCheckSig, noAvatarSig, emptyBioSig, noHeaderSig, noPostsSig, inviteChainSig] = ACCOUNT_SIGNUP_SIGS
  const [paymentSig, commercialSig] = COMMERCIAL_STATIC_SIGS

  const q = filterText.trim().toLowerCase()
  const anyMatch = q.length < 2 || (
    SECTION_TITLES.some(t => t.toLowerCase().includes(q)) ||
    ALL_STATIC_SIGS.some(s => s.label.toLowerCase().includes(q) || s.desc.toLowerCase().includes(q)) ||
    p.keywordLists.some(l => l.label.toLowerCase().includes(q)) ||
    p.customKeywordGroups.some(g => g.label.toLowerCase().includes(q))
  )

  return (
    <div className="pt-3 border-t border-gray-100">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">
        Scoring checks
        {/* UPDATE THIS when adding new toggles:
            3 (TLD) + 7 (account/signup) + (2+keywords) (commercial) + 7 (username)
            + 14 (email domain) + 16 (account/profile) + 8 (activity) + 6 (post) + 2 (IP) + ipqsCount (11) */}
        <span className="text-gray-300 font-normal normal-case tracking-normal ml-1.5">
          {3 + 7 + (2 + p.keywordLists.length) + p.customKeywordGroups.length + 7 + 14 + 16 + 8 + 6 + 2 + p.ipqsCount}
        </span>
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
          className="w-full pl-8 pr-8 py-2 text-sm border-2 border-indigo-200 rounded-lg bg-indigo-50 placeholder-indigo-300 text-gray-700 focus:outline-none focus:border-indigo-400 focus:bg-white transition-colors"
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
      <CollapsibleSection title="Email TLD & subdomain" count={EMAIL_TLD_SIGS.length} filterText={filterText} signals={EMAIL_TLD_SIGS}>
        <div className="px-3 py-2.5 space-y-2">
          <div className="flex items-start gap-2.5">
            <Toggle on={p.suspiciousTldsEnabled} onToggle={() => p.setSuspiciousTldsEnabled(!p.suspiciousTldsEnabled)} />
            <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
              <div>
                <span className={`text-sm font-medium ${p.suspiciousTldsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={suspTldSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={suspTldSig.desc} filter={filterText} /></span>
              </div>
              {p.suspiciousTldsEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
                  <label className="text-xs text-gray-500">Score</label>
                  <ScoreInput value={p.suspiciousTldsScore} onChange={p.setSuspiciousTldsScore} />
                </div>
              )}
            </div>
          </div>
          {p.suspiciousTldsEnabled && (
            <div className="space-y-2 pl-10">
              <div className="flex items-center gap-3">
                <Toggle
                  size="sm"
                  on={p.useCustomTlds}
                  onToggle={() => {
                    if (!p.useCustomTlds) { p.setUseCustomTlds(true) }
                    else { p.setUseCustomTlds(false); p.setTldListText(DEFAULT_SUSPICIOUS_TLDS.join(' ')) }
                  }}
                />
                <span className="text-xs text-gray-500">
                  {p.useCustomTlds ? 'Custom TLD list' : `Default list (${DEFAULT_SUSPICIOUS_TLDS.length} TLDs)`}
                </span>
                {p.useCustomTlds && (
                  <button
                    onClick={() => { p.setUseCustomTlds(false); p.setTldListText(DEFAULT_SUSPICIOUS_TLDS.join(' ')) }}
                    className="text-xs text-indigo-500 hover:text-indigo-700"
                  >
                    Reset to default
                  </button>
                )}
              </div>
              {p.useCustomTlds && (
                <textarea
                  value={p.tldListText}
                  onChange={(e) => p.setTldListText(e.target.value)}
                  rows={3}
                  placeholder="Space or comma separated TLDs, e.g: tk ml xyz top"
                  spellCheck={false}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                />
              )}
            </div>
          )}
        </div>

        <div className="px-3 py-2.5 space-y-2">
          <div className="flex items-start gap-2.5">
            <Toggle on={p.commonTldsEnabled} onToggle={() => p.setCommonTldsEnabled(!p.commonTldsEnabled)} />
            <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
              <div>
                <span className={`text-sm font-medium ${p.commonTldsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={commonTldSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={commonTldSig.desc} filter={filterText} /></span>
              </div>
              {p.commonTldsEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
                  <label className="text-xs text-gray-500">Score</label>
                  <ScoreInput value={p.commonTldsScore} onChange={p.setCommonTldsScore} />
                </div>
              )}
            </div>
          </div>
          {p.commonTldsEnabled && (
            <div className="space-y-2 pl-10">
              <div className="flex items-center gap-3">
                <Toggle
                  size="sm"
                  on={p.useCustomCommonTlds}
                  onToggle={() => {
                    if (!p.useCustomCommonTlds) { p.setUseCustomCommonTlds(true) }
                    else { p.setUseCustomCommonTlds(false); p.setCommonTldListText(DEFAULT_COMMON_TLDS.join(' ')) }
                  }}
                />
                <span className="text-xs text-gray-500">
                  {p.useCustomCommonTlds ? 'Custom allowlist' : `Default allowlist (${DEFAULT_COMMON_TLDS.length} TLDs)`}
                  {' '}<span className="text-gray-400">— TLDs in this list are safe; any other TLD adds the penalty score</span>
                </span>
                {p.useCustomCommonTlds && (
                  <button
                    onClick={() => { p.setUseCustomCommonTlds(false); p.setCommonTldListText(DEFAULT_COMMON_TLDS.join(' ')) }}
                    className="text-xs text-indigo-500 hover:text-indigo-700"
                  >
                    Reset to default
                  </button>
                )}
              </div>
              {p.useCustomCommonTlds && (
                <textarea
                  value={p.commonTldListText}
                  onChange={(e) => p.setCommonTldListText(e.target.value)}
                  rows={2}
                  placeholder="Space or comma separated TLDs, e.g: com net org"
                  spellCheck={false}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                />
              )}
            </div>
          )}
        </div>

        <div className="px-3 py-2.5">
          <div className="flex items-start gap-2.5">
            <Toggle on={p.subdomainEnabled} onToggle={() => p.setSubdomainEnabled(!p.subdomainEnabled)} />
            <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
              <div>
                <span className={`text-sm font-medium ${p.subdomainEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={subdomainSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={subdomainSig.desc} filter={filterText} /></span>
              </div>
              {p.subdomainEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
                  <label className="text-xs text-gray-500">Score per subdomain</label>
                  <ScoreInput value={p.subdomainScore} onChange={p.setSubdomainScore} />
                </div>
              )}
            </div>
          </div>
        </div>
      </CollapsibleSection>

      {/* Account & signup checks */}
      <CollapsibleSection title="Account & signup checks" count={ACCOUNT_SIGNUP_SIGS.length} filterText={filterText} signals={ACCOUNT_SIGNUP_SIGS}>
        <div className="px-3 py-2.5">
          <div className="flex items-start gap-2.5">
            <Toggle on={p.nightSignupEnabled} onToggle={() => p.setNightSignupEnabled(!p.nightSignupEnabled)} />
            <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
              <div>
                <span className={`text-sm font-medium ${p.nightSignupEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={nightSignupSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={nightSignupSig.desc} filter={filterText} /></span>
              </div>
              {p.nightSignupEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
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
                <span className={`text-sm font-medium ${p.languageCheckEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={langCheckSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={langCheckSig.desc} filter={filterText} /></span>
              </div>
              {p.languageCheckEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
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
                <span className={`text-sm font-medium ${p.noAvatarEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={noAvatarSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={noAvatarSig.desc} filter={filterText} /></span>
              </div>
              {p.noAvatarEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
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
                <span className={`text-sm font-medium ${p.emptyBioEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={emptyBioSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={emptyBioSig.desc} filter={filterText} /></span>
              </div>
              {p.emptyBioEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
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
                <span className={`text-sm font-medium ${p.noHeaderEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={noHeaderSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={noHeaderSig.desc} filter={filterText} /></span>
              </div>
              {p.noHeaderEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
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
                <span className={`text-sm font-medium ${p.noPostsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={noPostsSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={noPostsSig.desc} filter={filterText} /></span>
              </div>
              {p.noPostsEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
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
                <span className={`text-sm font-medium ${p.inviteChainEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={inviteChainSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={inviteChainSig.desc} filter={filterText} /></span>
              </div>
              {p.inviteChainEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
                  <label className="text-xs text-gray-500">Score</label>
                  <ScoreInput value={p.inviteChainScore} onChange={p.setInviteChainScore} />
                </div>
              )}
            </div>
          </div>
        </div>
      </CollapsibleSection>

      {/* Commercial & spam filters */}
      <CollapsibleSection
        title="Commercial & spam filters"
        count={2 + p.keywordLists.length}
        filterText={filterText}
        signals={[...COMMERCIAL_STATIC_SIGS, ...p.keywordLists.map(l => ({ label: l.label, desc: '' }))]}
      >
        <div className="px-3 py-2.5 space-y-2">
          <div className="flex items-start gap-2.5">
            <Toggle on={p.paymentDomainsEnabled} onToggle={() => p.setPaymentDomainsEnabled(!p.paymentDomainsEnabled)} />
            <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
              <div>
                <span className={`text-sm font-medium ${p.paymentDomainsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={paymentSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={paymentSig.desc} filter={filterText} /></span>
              </div>
              {p.paymentDomainsEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
                  <label className="text-xs text-gray-500">Score</label>
                  <ScoreInput value={p.paymentDomainsScore} onChange={p.setPaymentDomainsScore} />
                </div>
              )}
            </div>
          </div>
          {p.paymentDomainsEnabled && (
            <div className="space-y-2 pl-10">
              <div className="flex items-center gap-3">
                <Toggle
                  size="sm"
                  on={p.useCustomPaymentDomains}
                  onToggle={() => {
                    if (!p.useCustomPaymentDomains) { p.setUseCustomPaymentDomains(true) }
                    else { p.setUseCustomPaymentDomains(false); p.setPaymentDomainListText(DEFAULT_PAYMENT_DOMAINS.join(' ')) }
                  }}
                />
                <span className="text-xs text-gray-500">
                  {p.useCustomPaymentDomains ? 'Custom domain list' : `Default list (${DEFAULT_PAYMENT_DOMAINS.length} domains)`}
                </span>
                {p.useCustomPaymentDomains && (
                  <button onClick={() => { p.setUseCustomPaymentDomains(false); p.setPaymentDomainListText(DEFAULT_PAYMENT_DOMAINS.join(' ')) }} className="text-xs text-indigo-500 hover:text-indigo-700">
                    Reset to default
                  </button>
                )}
              </div>
              {p.useCustomPaymentDomains && (
                <textarea
                  value={p.paymentDomainListText}
                  onChange={(e) => p.setPaymentDomainListText(e.target.value)}
                  rows={3}
                  placeholder="Space or comma separated domains, e.g: paypal.com ko-fi.com"
                  spellCheck={false}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                />
              )}
            </div>
          )}
        </div>

        <div className="px-3 py-2.5 space-y-2">
          <div className="flex items-start gap-2.5">
            <Toggle on={p.commercialDomainsEnabled} onToggle={() => p.setCommercialDomainsEnabled(!p.commercialDomainsEnabled)} />
            <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-4">
              <div>
                <span className={`text-sm font-medium ${p.commercialDomainsEnabled ? 'text-gray-800' : 'text-gray-400'}`}><Highlight text={commercialSig.label} filter={filterText} /></span>
                <span className="text-xs text-gray-400 ml-2"><Highlight text={commercialSig.desc} filter={filterText} /></span>
              </div>
              {p.commercialDomainsEnabled && (
                <div className="flex items-center gap-2 flex-shrink-0">
                  <label className="text-xs text-gray-500">Score</label>
                  <ScoreInput value={p.commercialDomainsScore} onChange={p.setCommercialDomainsScore} />
                </div>
              )}
            </div>
          </div>
          {p.commercialDomainsEnabled && (
            <div className="space-y-2 pl-10">
              <div className="flex items-center gap-3">
                <Toggle
                  size="sm"
                  on={p.useCustomCommercialDomains}
                  onToggle={() => {
                    if (!p.useCustomCommercialDomains) { p.setUseCustomCommercialDomains(true) }
                    else { p.setUseCustomCommercialDomains(false); p.setCommercialDomainListText(DEFAULT_COMMERCIAL_DOMAINS.join(' ')) }
                  }}
                />
                <span className="text-xs text-gray-500">
                  {p.useCustomCommercialDomains ? 'Custom domain list' : `Default list (${DEFAULT_COMMERCIAL_DOMAINS.length} domains)`}
                </span>
                {p.useCustomCommercialDomains && (
                  <button onClick={() => { p.setUseCustomCommercialDomains(false); p.setCommercialDomainListText(DEFAULT_COMMERCIAL_DOMAINS.join(' ')) }} className="text-xs text-indigo-500 hover:text-indigo-700">
                    Reset to default
                  </button>
                )}
              </div>
              {p.useCustomCommercialDomains && (
                <textarea
                  value={p.commercialDomainListText}
                  onChange={(e) => p.setCommercialDomainListText(e.target.value)}
                  rows={2}
                  placeholder="Space or comma separated domains, e.g: linktr.ee shopify.com"
                  spellCheck={false}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                />
              )}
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
              />
            ))}
            <AddLanguageForm
              onAdd={(newList) => p.setKeywordLists([...p.keywordLists, newList])}
            />
          </div>
        </div>
      </CollapsibleSection>

      {/* Custom keyword groups */}
      <CollapsibleSection
        title="Custom keyword groups"
        count={p.customKeywordGroups.length}
        filterText={filterText}
        signals={p.customKeywordGroups.map(g => ({ label: g.label }))}
      >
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
      </CollapsibleSection>

      {/* Username pattern signals */}
      <CollapsibleSection title="Username pattern signals" count={USERNAME_SIGS.length} filterText={filterText} signals={USERNAME_SIGS}>
        {USERNAME_SIGS.map(def => (
          <SignalRow key={def.key} label={def.label} desc={def.desc} {...uSig(def.key)} filterText={filterText} />
        ))}
      </CollapsibleSection>

      {/* Email domain signals */}
      <CollapsibleSection title="Email domain signals" count={EMAIL_DOMAIN_SIGS.length} filterText={filterText} signals={EMAIL_DOMAIN_SIGS}>
        {EMAIL_DOMAIN_SIGS.map(def => {
          if (def.key === 'notCommonProvider') return (
            <div key={def.key}>
              <SignalRow label={def.label} desc={def.desc} {...eSig(def.key)} filterText={filterText} />
              {p.emailSignals.notCommonProvider.enabled && (
                <div className="pl-[46px] pr-3 py-2 space-y-2 border-t border-gray-100">
                  <div className="flex items-center gap-3">
                    <Toggle
                      size="sm"
                      on={p.useCustomCommonProviders}
                      onToggle={() => {
                        if (!p.useCustomCommonProviders) { p.setUseCustomCommonProviders(true) }
                        else { p.setUseCustomCommonProviders(false); p.setCommonProviderListText(DEFAULT_COMMON_PROVIDERS.join(' ')) }
                      }}
                    />
                    <span className="text-xs text-gray-500">
                      {p.useCustomCommonProviders ? 'Custom provider list' : `Default list (${DEFAULT_COMMON_PROVIDERS.length} providers)`}
                    </span>
                    {p.useCustomCommonProviders && (
                      <button
                        onClick={() => { p.setUseCustomCommonProviders(false); p.setCommonProviderListText(DEFAULT_COMMON_PROVIDERS.join(' ')) }}
                        className="text-xs text-indigo-500 hover:text-indigo-700"
                      >
                        Reset to default
                      </button>
                    )}
                  </div>
                  {p.useCustomCommonProviders && (
                    <textarea
                      value={p.commonProviderListText}
                      onChange={(e) => p.setCommonProviderListText(e.target.value)}
                      rows={3}
                      placeholder="Space or comma separated domains, e.g: gmail.com yahoo.com proton.me"
                      spellCheck={false}
                      className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                    />
                  )}
                </div>
              )}
            </div>
          )
          if (def.key === 'stopForumSpam') return (
            <div key={def.key}>
              <SignalRow label={def.label} desc={def.desc} link={def.link} {...eSig(def.key)} filterText={filterText} />
              {p.emailSignals.stopForumSpam.enabled && (
                <div className="pl-[46px] pr-3 py-2 flex items-center gap-2.5 border-t border-gray-100">
                  <Toggle size="sm" on={p.emailSignals.stopForumSpam.useBlacklist} onToggle={() => p.setEmailSignals({ ...p.emailSignals, stopForumSpam: { ...p.emailSignals.stopForumSpam, useBlacklist: !p.emailSignals.stopForumSpam.useBlacklist } })} />
                  <span className="text-xs text-gray-500">Use <a href="https://www.stopforumspam.com/usage" target="_blank" rel="noopener noreferrer" className="underline hover:text-gray-700">auto-blacklist</a> results. Can be overly aggresssive</span>
                </div>
              )}
            </div>
          )
          return <SignalRow key={def.key} label={def.label} desc={def.desc} link={def.link} {...eSig(def.key)} filterText={filterText} />
        })}
      </CollapsibleSection>

      {/* Account & profile signals */}
      <CollapsibleSection title="Account & profile signals" count={ACCOUNT_PROFILE_SIGS.length} filterText={filterText} signals={ACCOUNT_PROFILE_SIGS}>
        {ACCOUNT_PROFILE_SIGS.map(def => (
          <SignalRow key={def.key} label={def.label} desc={def.desc} {...aSig(def.key)} filterText={filterText} />
        ))}
      </CollapsibleSection>

      {/* Activity & timing signals */}
      <CollapsibleSection title="Activity & timing signals" count={ACTIVITY_SIGS.length} filterText={filterText} signals={ACTIVITY_SIGS}>
        {ACTIVITY_SIGS.map(def => (
          <SignalRow key={def.key} label={def.label} desc={def.desc} {...actSig(def.key)} filterText={filterText} />
        ))}
      </CollapsibleSection>

      {/* Post content signals */}
      <CollapsibleSection title="Post content signals" count={POST_SIGS.length} filterText={filterText} signals={POST_SIGS}>
        {POST_SIGS.map(def => (
          <SignalRow key={def.key} label={def.label} desc={def.desc} {...postSig(def.key)} filterText={filterText} />
        ))}
      </CollapsibleSection>

      {/* IP signals */}
      <CollapsibleSection title="IP signals" count={IP_SIGS.length} filterText={filterText} signals={IP_SIGS}>
        {IP_SIGS.map(def => (
          <SignalRow key={def.key} label={def.label} desc={def.desc} link={def.link} {...ipSig(def.key)} filterText={filterText} />
        ))}
      </CollapsibleSection>

      {filterText.length >= 2 && !anyMatch && (
        <p className="text-xs text-gray-400 py-4 text-center">No checks match "{filterText}"</p>
      )}

    </div>
  )
}
