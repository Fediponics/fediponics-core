// Signal metadata — single source of truth for labels/descriptions used in
// both rendering and search across ScoringTestsSection and its section
// subcomponents.
import type { UsernameSignalsConfig, EmailSignalsConfig, AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig, IpSignalsConfig } from '../../../shared/scanner-signal-configs.ts'
import { DECORATIVE_MIN_LETTERS } from '../../../shared/scanner-text-normalize.ts'
import { MAX_COUNTRY_LOOKUP_IPS, MAX_COUNTRY_LOOKUPS_PER_RUN } from '../../../shared/scanner-defaults.ts'
import { getScannerExtraSearch } from '../../lib/scannerExtraSections.tsx'

export type SigDef = { label: string; desc: string; subtract?: boolean }
export type KeyedSigDef<K extends string> = SigDef & { key: K; link?: { href: string; label: string } }

export const HOMOGLYPH_SIG: SigDef = {
  label: 'Homoglyph matching',
  desc: 'Catches zero-width characters, fullwidth/math/script alphabets, ligatures, accented variants, and Cyrillic/Greek lookalikes used to evade keyword filters.',
}

export const DECORATIVE_SIG: SigDef = {
  label: 'Decorative Unicode font',
  desc: `Scores by how much of the display name, bio/posts, or signup reason is a stylized Unicode font (math/𝓯𝓪𝓷𝓬𝔂, ｆｕｌｌｗｉｄｔｈ, ꜱᴍᴀʟʟ ᴄᴀᴘꜱ, or syllabics faux-Latin) instead of plain text: a common bot/spam tell. Each is scored separately; needs ${DECORATIVE_MIN_LETTERS}+ letters; the highest matching tier wins. Native non-Latin scripts and flag emoji do not count.`,
}

export const MX_CUSTOM_PROVIDERS_SIG: SigDef = {
  label: 'Custom MX provider list',
  desc: 'Score by which MX exchange host the email domain resolves to, e.g. flag domains that route mail through a specific transactional/bulk sender (Mailgun, SendGrid…) or any other host you list. Each provider carries its own score; the highest match wins.',
}

export const DOMAIN_AGE_SIG: SigDef = {
  label: 'Email domain age',
  desc: 'Scores email domains registered recently, in tiers (younger = higher), using the registration date from RDAP. Skipped when the date is unavailable.',
}

export const MULTIPLE_IPS_SIG: SigDef = {
  label: 'Multiple IPs used',
  desc: 'Scores by how many different IPs the account has signed up and logged in from, in tiers, optionally within a time window. IPv6 addresses on the same /64 network count once. Real people move between home, work, and mobile networks, so a few IPs a day is normal; many IPs in a short time is the stronger signal.',
}

export const MULTIPLE_COUNTRIES_SIG: SigDef = {
  label: 'IPs from multiple countries',
  desc: `Scores by how many different countries the account's IPs are in, in tiers, optionally within a time window. Countries changing over weeks can be travel; within hours it points to proxy or VPN hopping. Needs the IP reputation vendor: besides the signup IP, up to ${MAX_COUNTRY_LOOKUP_IPS} of the account's most recent other IPs are looked up, each costing one vendor API call unless already cached (at most ${MAX_COUNTRY_LOOKUPS_PER_RUN} calls per scan).`,
}

export const EMAIL_TLD_SIGS: SigDef[] = [
  { label: 'Suspicious email TLD', desc: 'Flags accounts with email domains like .xyz, .tk, .top' },
  { label: 'Uncommon email TLD', desc: 'Adds score if the signup email TLD is not in the allowlist below' },
  { label: 'Email domain subdomains', desc: 'Score multiplied by number of subdomains' },
]

export const ACCOUNT_SIGNUP_SIGS: SigDef[] = [
  { label: 'Middle-of-night signup', desc: 'Flags accounts created 1am–6am (requires timezone)' },
  { label: 'Bio language check', desc: "Flags accounts whose bio or signup reason language doesn't match the instance language" },
  { label: 'No profile picture', desc: 'Full score after 24h, half after 20min' },
  { label: 'Empty bio', desc: 'Flags accounts with no bio after 20+ min' },
  { label: 'No header/banner image', desc: 'Flags accounts with no banner after 24h' },
  { label: 'Zero posts', desc: 'Flags accounts with no posts after 20+ min' },
  { label: 'Invite chain', desc: 'Flags accounts invited by a previously actioned account' },
  { label: 'Unconfirmed email', desc: 'Flags accounts whose email is still unconfirmed after a configurable period post-signup' },
]

export const COMMERCIAL_STATIC_SIGS: SigDef[] = [
  { label: 'Payment/fundraising links in profile fields', desc: 'Flags profiles linking to PayPal, Patreon, OnlyFans, etc.' },
  { label: 'Commercial platform links in profile fields', desc: 'Flags profiles linking to Shopify, Etsy, etc.' },
  { label: 'Commercial keyword lists', desc: 'Score per match × number of matches. Scans the display name, bio, posts, signup reason, and profile fields.' },
]

export const USERNAME_SIGS: KeyedSigDef<keyof UsernameSignalsConfig>[] = [
  { key: 'trailingDigits', label: 'Trailing digits', desc: '6+ trailing digits (full score), 4+ (×0.72), 2+ (×0.32)' },
  { key: 'digitRatio', label: 'High digit ratio', desc: '>50% digits in username (full score), >35% (×0.5)' },
  { key: 'vowelRatio', label: 'Low vowel ratio', desc: '<10% vowels in username (full score), <20% (×0.48)' },
  { key: 'hex', label: 'Hex/UUID-like', desc: 'Username looks like a UUID or hex string, including one behind a short prefix (e.g. ms7788a59ecb77be6d)' },
  { key: 'length', label: 'Very long username', desc: '>24 characters (full score), >18 (×0.5)' },
  { key: 'consonantRun', label: 'Long consonant run', desc: '5+ consecutive consonants in a row' },
  { key: 'botPattern', label: 'Bot name pattern', desc: 'Matches FirstName_LastName or Name+NNxx templates' },
  { key: 'similarUsername', label: 'Similar username in this batch', desc: 'Another account in this scan batch has a near-identical username (digits and underscores ignored; set the score per number of matching accounts, minimum length and strictness below)' },
  { key: 'usernameTemplate', label: 'Same username template in this batch', desc: 'Another account in this scan batch has a short prefix and a random tail of the same length and kind (hex characters or digits), e.g. ms7788a59ecb77be6d / bp0cf710b58930f48a. Set the score per number of matching accounts, tail and prefix lengths, prefix matching and tail kinds below. When a username also matches "Similar username" or "Numbered username series", only the highest score counts' },
  { key: 'numberedUsername', label: 'Numbered username series in this batch', desc: 'Another account in this scan batch has the same username apart from its numbers, e.g. namo35lotus / namo38lotus (underscores ignored, 6+ letters, and the numbers must differ). Set the score per number of matching accounts below. Only the highest of this, "Similar username" and "Same username template" counts' },
]

export const DISPOSABLE_EMAIL_SIGS: KeyedSigDef<keyof EmailSignalsConfig>[] = [
  { key: 'disposableLocal', label: 'Community blocklist', desc: 'Domain is in the community-maintained disposable email blocklist (refreshed every 12 hours).', link: { href: 'https://github.com/disposable-email-domains/disposable-email-domains', label: 'Source' } },
  { key: 'disposableAlt', label: 'Alternative blocklist', desc: 'Domain is in a second community-maintained disposable email list (refreshed every 12 hours).', link: { href: 'https://disposable.github.io/disposable-email-domains/', label: 'Source' } },
  { key: 'disposableCustom', label: 'Custom blocklist', desc: 'Domain is in your own custom list of disposable email providers.' },
  { key: 'disposableAlias', label: 'Alias/forwarding service', desc: 'Domain is a known personal email alias or forwarding service (Firefox Relay, Apple Hide My Email, SimpleLogin, addy.io, DuckDuckGo Email Protection). These are tied to a real account.' },
  { key: 'mxDisposable', label: 'MX delegates to disposable', desc: 'MX record points to a domain found in any enabled disposable email list (community, alternative, or custom)' },
]

export const EMAIL_DOMAIN_SIGS: KeyedSigDef<keyof EmailSignalsConfig>[] = [
  { key: 'notCommonProvider', label: 'Not a common provider', desc: "Email domain isn't on your common email providers list (above)" },
  { key: 'noMx', label: 'No MX record', desc: 'Email domain has no mail exchange records' },
  { key: 'stopForumSpam', label: 'Stop Forum Spam', desc: "Email found in the Stop Forum Spam database. Turning this on sends a hash of each registrant's email address (or the address itself, if you choose) to Stop Forum Spam, an independent project with no data processing agreement.", link: { href: 'https://www.stopforumspam.com/', label: 'via stopforumspam.org API' } },
  { key: 'gravatar', label: 'Has Gravatar (good signal)', desc: "Subtracted from score: account has an established Gravatar. Turning this on sends a SHA-256 hash of each registrant's email address to Gravatar.", subtract: true, link: { href: 'https://docs.gravatar.com/api/avatars/images/', label: 'via Gravatar API' } },
  { key: 'spfMissing', label: 'No Sender Policy Framework record', desc: 'Email domain has no SPF (Sender Policy Framework) record' },
  { key: 'spfPermissive', label: 'Permissive Sender Policy Framework', desc: "SPF record doesn't restrict who can send email for this domain" },
  { key: 'dmarcMissing', label: 'No DMARC policy', desc: 'Email domain has no DMARC (Domain-based Message Authentication, Reporting, and Conformance) record' },
  { key: 'dmarcPolicyNone', label: 'DMARC monitoring only', desc: 'DMARC (Domain-based Message Authentication, Reporting, and Conformance) policy is p=none (monitoring, not enforcement)' },
  { key: 'domainUnreachable', label: 'Domain unreachable', desc: 'Email domain does not respond on HTTPS' },
  { key: 'domainNumbers', label: 'Digits in domain', desc: 'Email domain base contains 2+ consecutive digits' },
  { key: 'localDigits', label: 'Digits in local part', desc: '6+ digits in email local part (full score), 4+ (×0.67), 2+ (×0.33)' },
  { key: 'localVowelRatio', label: 'Low vowels in local part', desc: '<10% vowels in the local part of the email address' },
  { key: 'sharedMailbox', label: 'Same inbox as other new accounts', desc: 'Another account in this scan batch uses an address that delivers to the same inbox, ignoring case, +tags and Gmail dots (j.smith+a@gmail.com and jsmith@googlemail.com match); set the score per number of matching accounts below' },
  { key: 'sharedEmailDomain', label: 'Uncommon email domain shared with other new accounts', desc: "Several different inboxes in this scan batch use the same email domain, the sign of a spammer's catch-all domain. Domains on your common email providers list (above), alias services like Firefox Relay and domains already scored as disposable never count, so add any provider your members share. +tag variants of one address count as one inbox. Set the score per number of other inboxes below" },
]

export const ACCOUNT_PROFILE_SIGS: KeyedSigDef<keyof AccountSignalsConfig>[] = [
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
  { key: 'sharedDisplayName', label: 'Display name shared with other new accounts', desc: 'Same display name used by other accounts in this scan batch; set the score per number of matching accounts below' },
  { key: 'noDisplayName', label: 'No display name', desc: 'Account has not set a display name' },
  { key: 'profilePrice', label: 'Price/currency in profile', desc: 'Profile, first post, signup reason, or profile fields contain a price or currency pattern' },
  { key: 'profilePhone', label: 'Phone number in profile', desc: 'Profile, first post, or signup reason contains a phone number (including separator-less runs that start with + or 0, like a 10-digit mobile)' },
  { key: 'profileBusinessEmoji', label: 'Business emoji in profile', desc: 'Profile, first post, signup reason, or profile fields contain: 💰 💸 🛒 🛍 📦 📈 📊 💼 🏪 🏬 🏢' },
  { key: 'bioContactInfo', label: 'Contact block in bio', desc: 'Bio bundles 2 or more of website, email, and phone number — the classic self-promoting-business/advertiser pattern' },
  { key: 'profilePaymentLink', label: 'Payment link in profile text', desc: 'Payment/fundraising link (PayPal, Patreon, Ko-fi, OnlyFans…) anywhere in the bio, display name, posts, or signup reason — not just the profile fields. Off by default, since creators often link these legitimately.' },
  { key: 'invisibleChars', label: 'Invisible/zero-width chars', desc: 'Bio, display name, posts, signup reason, or profile fields contain zero-width spaces, bidi overrides, or other invisible characters (often used to obfuscate keywords)' },
]

export const ACTIVITY_SIGS: KeyedSigDef<keyof ActivitySignalsConfig>[] = [
  { key: 'followingFast', label: 'Following fast', desc: '>=40 follows in 1h (full score), >300 in 24h (×0.75)' },
  { key: 'earlyPost', label: 'Early first post', desc: 'First post within 2 minutes of signup (full score), <10 min (×0.48)' },
  { key: 'postRate', label: 'High post rate', desc: '>10 posts in first hour (full score), >20/hr (×0.71), >10/hr (×0.34)' },
  { key: 'fastConfirmation', label: 'Instant confirmation', desc: 'Account confirmed <5s (full), <15s (×0.48), <30s (×0.24), <60s (×0.08)' },
  { key: 'inviteRequestShort', label: 'Short invite request', desc: 'Invite request text is under 10 characters' },
  { key: 'inviteRequestTooShort', label: 'Low-effort invite request', desc: 'Invite request text is 10–24 characters (too short to be a real reason)' },
  { key: 'inviteRequestEmpty', label: 'Empty invite request', desc: 'No reason given even though the instance requires approval for signups' },
  { key: 'inviteRequestNoField', label: 'Reason with no reason field', desc: 'Reason submitted while registrations are open or closed, where the signup form has no reason field, so it came via the API. Skips pending accounts. Off by default: approved accounts from before a switch away from approval mode also match.' },
  { key: 'inviteRequestPromoKeywords', label: 'Promo/link in invite request', desc: 'Invite request contains promotional keywords or a link' },
  { key: 'inviteRequestRepeats', label: 'Repeated chars in invite', desc: 'Invite request contains repeated character sequences' },
  { key: 'inviteRequestEqualsUsername', label: 'Invite request matches username', desc: "Invite request text is identical to the account's username (low-effort signup)" },
  { key: 'inviteRequestDuplicate', label: 'Duplicate invite request', desc: 'Identical invite request reused across this scan batch; set the score per number of matching accounts below' },
  { key: 'inviteRequestNearDuplicate', label: 'Near-duplicate invite request', desc: 'Same invite-request template (word-order/number variant) across the batch; set the score per number of matching accounts below. Identical requests match this too, so only the higher of the two duplicate scores counts' },
  { key: 'inviteRequestBurst', label: 'Invite request from signup burst', desc: 'Identical invite request from 3+ accounts created within 30 minutes (stacks with duplicate)' },
  { key: 'firstFollowBskyBridgy', label: 'First follow is Bluesky bridge', desc: 'First account followed is @bsky.brid.gy@bsky.brid.gy (Bluesky bridge bot)' },
]

export const POST_SIGS: KeyedSigDef<keyof PostSignalsConfig>[] = [
  { key: 'duplicatePosts', label: 'Duplicate posts', desc: '>50% of sampled posts are identical or near-identical (5 or fewer sampled: any exact repeat counts)' },
  { key: 'hashtagSpam', label: 'Hashtag spam', desc: 'Average >10 hashtags/post (full score), >5 (×0.48)' },
  { key: 'mentionSpam', label: 'Mention spam', desc: 'Average >5 mentions/post (full score), >2 (×0.48)' },
  { key: 'paymentLink', label: 'Payment link in posts', desc: 'Post body contains a link to: PayPal, Venmo, Cash App, Stripe, Ko-fi, Patreon, Buy Me a Coffee, GoFundMe, OnlyFans, GitHub Sponsors, Kickstarter, Indiegogo, Open Collective, or Square' },
  { key: 'urlOnly', label: 'URL-only posts', desc: '>70% of posts contain only a URL with no other text' },
  { key: 'burstPosting', label: 'Burst posting', desc: '5+ posts in <2 minutes (full score), <10 min (×0.48)' },
  { key: 'strangerReplies', label: 'Reply-only activity, zero follows', desc: "Follows nobody but replies into 3+ distinct accounts' threads: all sampled posts are replies (full score), majority replies (×0.5)" },
  { key: 'appNamedAfterUsername', label: 'App named after username', desc: "A sampled post was sent from an app whose name is the account's own username (ignoring case and _ . - separators), a sign of a bot script that registers one app per account. Usernames matching a well-known client (Web, Tusky, Ivory, …) are skipped. Can't fire when the account hides its posting app." },
]

export const IP_SIGS: KeyedSigDef<keyof IpSignalsConfig>[] = [
  { key: 'torExit', label: 'Tor exit node', desc: "Signup IP is a known Tor exit node. Turning this on sends each registrant's signup IP address, in a DNS query, to the Tor Project's public exit list.", link: { href: 'https://2019.www.torproject.org/projects/tordnsel.html.en', label: 'via Tor Project DNS exit list' } },
  { key: 'sharedIp', label: 'IP shared with other new accounts', desc: 'Power-law score based on how many new accounts share this signup IP: 1 other account (×0.4), 3 others (×1.17), 6 others (×2.67), 8+ others (×3.33, capped).' },
  { key: 'sharedSubnet', label: 'IP subnet shared with other new accounts', desc: 'Other accounts in this scan batch signed up or logged in from a different address in the same network (IPv4 /24 or IPv6 /48), the sign of a proxy pool that rotates addresses. An account that shares any exact IP with this one counts toward "IP shared with other new accounts" instead. Customers of one local internet provider can share a network too, so the score starts at several accounts; set the score per number of matching accounts below' },
  { key: 'knownVpsHost', label: 'Known VPS/hosting provider', desc: 'Signup IP is a datacenter/hosting address: ISP, reverse-DNS domain, or hostname (per IPQS/AbuseIPDB) matches a well-known cloud/VPS host (DigitalOcean, AWS, Hetzner, OVH, etc.), the vendor classifies its usage/connection type as Data Center/Web Hosting, or its ASN is on your blocklist' },
  { key: 'mobileNetwork', label: 'Mobile network (good signal)', desc: 'Subtracted from score: signup IP is a mobile carrier network per IPQS/AbuseIPDB. Bot/spam infrastructure runs on cheap VPS, proxy, or Tor hosts, not real mobile connections, so this is weak evidence of a real person. An assumption, not measured data, so off by default', subtract: true },
]

// Everything the IP signals section renders, keyed and band signals alike.
export const IP_SECTION_SIGS: SigDef[] = [...IP_SIGS, MULTIPLE_IPS_SIG, MULTIPLE_COUNTRIES_SIG]

// All static searchable text — used for "no results" detection. Section titles are included
// so that searching e.g. "activity" correctly reports a match even if no signal label matches.
export const SECTION_TITLES = [
  'Email TLD & subdomain', 'Account & signup checks', 'Commercial & spam filters',
  'Custom keyword groups', 'Username pattern signals', 'Disposable email',
  'Email domain signals', 'Account & profile signals', 'Activity & timing signals',
  'Post content signals', 'IP signals',
]

export const ALL_STATIC_SIGS: SigDef[] = [
  HOMOGLYPH_SIG, DECORATIVE_SIG, MX_CUSTOM_PROVIDERS_SIG, DOMAIN_AGE_SIG, MULTIPLE_IPS_SIG, MULTIPLE_COUNTRIES_SIG,
  ...EMAIL_TLD_SIGS, ...ACCOUNT_SIGNUP_SIGS, ...COMMERCIAL_STATIC_SIGS,
  ...USERNAME_SIGS, ...DISPOSABLE_EMAIL_SIGS, ...EMAIL_DOMAIN_SIGS, ...ACCOUNT_PROFILE_SIGS,
  ...ACTIVITY_SIGS, ...POST_SIGS, ...IP_SIGS,
]

// Vendor reputation checks (IpqsConfigSection), keyed by scored-signal key.
// `ipqsOnly` rows don't exist for AbuseIPDB; `abuseipdbDesc` swaps the wording.
export type IpVendor = 'ipqs' | 'abuseipdb'
type IpqsSigDef = KeyedSigDef<string> & { group: 'composite' | 'individual'; ipqsOnly?: boolean; abuseipdbDesc?: string }

export const IPQS_SIGS: IpqsSigDef[] = [
  { key: 'ipqsFraudScore', group: 'composite', ipqsOnly: true, label: 'Email fraud score', desc: 'Score awarded when IPQS fraud_score meets a band threshold' },
  { key: 'ipqsIpFraudScore', group: 'composite', label: 'IP abuse score', desc: 'Score awarded when IPQS fraud_score meets a band threshold', abuseipdbDesc: 'Score awarded when AbuseIPDB abuseConfidenceScore meets a band threshold' },
  { key: 'ipqsHoneypot', group: 'individual', ipqsOnly: true, label: 'Honeypot / spam trap', desc: 'Email is a known honeypot or spam trap' },
  { key: 'ipqsSpamTrap', group: 'individual', ipqsOnly: true, label: 'Spam trap score ≥ 75', desc: 'High spam trap score (fires only if not honeypot)' },
  { key: 'ipqsDisposable', group: 'individual', ipqsOnly: true, label: 'Disposable address', desc: 'Temporary/throwaway email provider' },
  { key: 'ipqsRecentAbuse', group: 'individual', ipqsOnly: true, label: 'Recent abuse', desc: 'Email has recent abuse history' },
  { key: 'ipqsLeaked', group: 'individual', ipqsOnly: true, label: 'Data breach', desc: 'Email found in a known data breach' },
  { key: 'ipqsBot', group: 'individual', ipqsOnly: true, label: 'Bot activity', desc: 'IP is associated with automated bot activity' },
  { key: 'ipqsProxy', group: 'individual', ipqsOnly: true, label: 'Known proxy', desc: 'IP is a known proxy (skipped for Tor)' },
  { key: 'ipqsVpn', group: 'individual', ipqsOnly: true, label: 'VPN', desc: 'IP is a known VPN (skipped for Tor); VPNs IPQS reports as currently inactive score less' },
  { key: 'ipqsIpRecentAbuse', group: 'individual', label: 'Recent abuse', desc: 'IP has recent abuse history; score scales with abuse velocity (high/medium/low)', abuseipdbDesc: 'IP has abuse reports on AbuseIPDB; score scales with report volume and how many distinct users reported it' },
  { key: 'ipqsCountry', group: 'individual', label: 'Signup country', desc: 'Score accounts based on the country IPQS associates with the signup IP (use − to subtract points for lower-risk countries)', abuseipdbDesc: 'Score accounts based on the country AbuseIPDB associates with the signup IP (use − to subtract points for lower-risk countries)' },
]

// The vendor checks shown for `vendor`, with that vendor's wording.
export function ipqsSigs(vendor: IpVendor, group?: IpqsSigDef['group']): KeyedSigDef<string>[] {
  return IPQS_SIGS
    .filter((d) => (vendor === 'ipqs' || !d.ipqsOnly) && (!group || d.group === group))
    .map((d) => ({ key: d.key, label: d.label, desc: vendor === 'abuseipdb' && d.abuseipdbDesc ? d.abuseipdbDesc : d.desc }))
}

// "Filter checks" query that finds a scored signal (by its SIGNAL_LABELS
// key) on the scanner page; null when the signal has no check there.
export const SIGNAL_FOCUS_PARAM = 'signal'

// Signals whose check has no keyed def above (or a differently-named one).
const UNKEYED_FILTER_TEXT: Record<string, string> = {
  suspiciousTld: 'Suspicious email TLD',
  uncommonTld: 'Uncommon email TLD',
  subdomain: 'Email domain subdomains',
  nightSignup: 'Middle-of-night signup',
  languageMismatch: 'Bio language check',
  noAvatar: 'No profile picture',
  emptyBio: 'Empty bio',
  noHeader: 'No header/banner image',
  noPosts: 'Zero posts',
  inviteChain: 'Invite chain',
  unconfirmedEmail: 'Unconfirmed email',
  fieldsPaymentLink: 'Payment/fundraising links in profile fields',
  fieldsCommercialLink: 'Commercial platform links in profile fields',
  commercialKeyword: 'Commercial keyword lists',
  commercialPromo: 'Commercial keyword lists',
  customKeyword: 'Custom keyword groups',
  decorativeScript: DECORATIVE_SIG.label,
  domainAge: DOMAIN_AGE_SIG.label,
  multipleIps: MULTIPLE_IPS_SIG.label,
  multipleCountries: MULTIPLE_COUNTRIES_SIG.label,
  mxCustomProvider: MX_CUSTOM_PROVIDERS_SIG.label,
}

const KEYED_FILTER_TEXT = new Map<string, string>(
  [...USERNAME_SIGS, ...DISPOSABLE_EMAIL_SIGS, ...EMAIL_DOMAIN_SIGS, ...ACCOUNT_PROFILE_SIGS, ...ACTIVITY_SIGS, ...POST_SIGS, ...IP_SIGS, ...IPQS_SIGS]
    .map((d) => [d.key, d.label]),
)

export function signalFilterText(key: string): string | null {
  const core = KEYED_FILTER_TEXT.get(key) ?? UNKEYED_FILTER_TEXT[key]
  if (core) return core
  for (const section of getScannerExtraSearch()) {
    const hit = section.signals.find((sig) => sig.signalKey === key)
    if (hit) return hit.label
  }
  return null
}
