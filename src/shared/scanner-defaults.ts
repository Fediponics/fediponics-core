export interface FraudBand {
  threshold: number  // IPQS score cutoff (0–100); award score if actual >= this
  score: number      // points to add
}

export interface CountryEntry {
  code: string  // ISO 3166-1 alpha-2, uppercase
  score: number  // may be negative/zero: a country can be a real-person signal, not just a risk one
}

// Single source of truth for the country score range (per-entry and the
// signal's defaultScore) — shared by client validation, server sanitization,
// and the UI's input bounds, so a future range change can't update one and
// silently miss another.
export const COUNTRY_SCORE_MIN = -100
export const COUNTRY_SCORE_MAX = 100
// A custom keyword group scores 1..100 per match, or subtracts down to this.
export const CUSTOM_GROUP_SCORE_MIN = -1000

export function isCountryEntryArray(v: unknown): v is CountryEntry[] {
  return Array.isArray(v) && v.every((e) =>
    e !== null && typeof e === 'object' &&
    typeof (e as CountryEntry).code === 'string' &&
    /^[A-Z]{2}$/.test((e as CountryEntry).code) &&
    typeof (e as CountryEntry).score === 'number' &&
    (e as CountryEntry).score >= COUNTRY_SCORE_MIN && (e as CountryEntry).score <= COUNTRY_SCORE_MAX
  )
}

// A country/default score can be negative (real-person signal), so it needs
// an explicit sign rather than an assumed '+' — the negative case's '-' is
// already part of the number's own string form.
export function formatSignedScore(score: number): string {
  return score < 0 ? `${score}` : `+${score}`
}

// A single admin-defined MX exchange host with its own score, e.g. {
// host: 'mailgun.org', score: 20 }. Unlike the disposable-provider
// blocklists (one shared score), each provider here weights
// independently — a bulk sender is weaker evidence than a disposable MX.
export interface MxProviderEntry {
  host: string
  score: number
}

export const MAX_MX_PROVIDER_ENTRIES = 100

export function isMxProviderEntryArray(v: unknown): v is MxProviderEntry[] {
  return Array.isArray(v) && v.length <= MAX_MX_PROVIDER_ENTRIES && v.every((e) =>
    e !== null && typeof e === 'object' &&
    typeof (e as MxProviderEntry).host === 'string' &&
    (e as MxProviderEntry).host.trim().length > 0 && (e as MxProviderEntry).host.length <= 253 &&
    typeof (e as MxProviderEntry).score === 'number' &&
    (e as MxProviderEntry).score >= 1 && (e as MxProviderEntry).score <= 100
  )
}

// Default messages sent to the user when the scanner takes an action. May
// contain {{username}} (interpolated at action time). NULL in the config
// column = use these defaults.
export const DEFAULT_ACTION_MESSAGES = {
  silenced: 'Automated silence: elevated bot likelihood score - appeal after posting more to prove you are human',
  frozen: 'Automated freeze: high bot likelihood score - appeal if this seems like a mistake',
  suspended: 'Automated suspension: high bot likelihood score - appeal if this seems like a mistake',
} as const

// Substitutes {{username}} in a message template. Unknown {{tokens}} are left
// intact so future additions don't silently strip user-typed text.
export function interpolateActionMessage(
  template: string,
  vars: { username: string },
): string {
  return template.replace(/\{\{username\}\}/g, vars.username)
}

export const ACTION_MESSAGE_MAX_LENGTH = 1000

export const DEFAULT_EMAIL_FRAUD_BANDS: FraudBand[] = [
  { threshold: 85, score: 35 },
  { threshold: 75, score: 20 },
  { threshold: 60, score: 10 },
]

export const DEFAULT_IP_FRAUD_BANDS: FraudBand[] = [
  { threshold: 85, score: 30 },
  { threshold: 75, score: 15 },
]

export function isFraudBandArray(v: unknown): v is FraudBand[] {
  return Array.isArray(v) && v.every((b) =>
    b !== null && typeof b === 'object' &&
    typeof (b as FraudBand).threshold === 'number' &&
    typeof (b as FraudBand).score === 'number' &&
    (b as FraudBand).threshold >= 0 && (b as FraudBand).threshold <= 100 &&
    (b as FraudBand).score >= 0 && (b as FraudBand).score <= 100
  )
}

export interface UnconfirmedEmailBand {
  hours: number  // account age in hours; award score if still unconfirmed and age >= this
  score: number
}

export const DEFAULT_UNCONFIRMED_EMAIL_BANDS: UnconfirmedEmailBand[] = [
  { hours: 48, score: 15 },
]

export const MAX_UNCONFIRMED_EMAIL_BANDS = 10

export function isUnconfirmedEmailBandArray(v: unknown): v is UnconfirmedEmailBand[] {
  return Array.isArray(v) && v.length <= MAX_UNCONFIRMED_EMAIL_BANDS && v.every((b) =>
    b !== null && typeof b === 'object' &&
    typeof (b as UnconfirmedEmailBand).hours === 'number' &&
    typeof (b as UnconfirmedEmailBand).score === 'number' &&
    (b as UnconfirmedEmailBand).hours >= 1 && (b as UnconfirmedEmailBand).hours <= 720 &&
    (b as UnconfirmedEmailBand).score >= 1 && (b as UnconfirmedEmailBand).score <= 100
  )
}

export interface DomainAgeBand {
  days: number  // email domain age in days; award score if the domain is younger than this
  score: number
}

// Younger domains score higher. The scorer picks the tightest tier the domain
// still falls under (see buildScoringOptions, which sorts ascending by days).
export const DEFAULT_DOMAIN_AGE_BANDS: DomainAgeBand[] = [
  { days: 30, score: 25 },
  { days: 180, score: 10 },
]

export const MAX_DOMAIN_AGE_BANDS = 10
export const MAX_DOMAIN_AGE_DAYS = 3650

export function isDomainAgeBandArray(v: unknown): v is DomainAgeBand[] {
  return Array.isArray(v) && v.length <= MAX_DOMAIN_AGE_BANDS && v.every((b) =>
    b !== null && typeof b === 'object' &&
    typeof (b as DomainAgeBand).days === 'number' &&
    typeof (b as DomainAgeBand).score === 'number' &&
    (b as DomainAgeBand).days >= 1 && (b as DomainAgeBand).days <= MAX_DOMAIN_AGE_DAYS &&
    (b as DomainAgeBand).score >= 1 && (b as DomainAgeBand).score <= 100
  )
}

export interface IpCountBand {
  count: number  // distinct IPs (or countries); award score if actual >= this
  // only count IPs used in the last N hours before the scan; absent = any time
  withinHours?: number
  score: number
}

// A few IPs a day is normal (home, mobile, work), so the low tiers are
// windowed: speed is the signal. Re-sorted by the scorer (see
// buildScoringOptions), so an admin can enter tiers in any order.
export const DEFAULT_IP_COUNT_BANDS: IpCountBand[] = [
  { count: 4, withinHours: 1, score: 25 },
  { count: 6, withinHours: 24, score: 20 },
  { count: 10, score: 10 },
]

// Same band shape, counting distinct countries across the account's IPs.
// Two countries over weeks is travel; within hours it's proxy hopping.
export const DEFAULT_COUNTRY_COUNT_BANDS: IpCountBand[] = [
  { count: 3, withinHours: 24, score: 30 },
  { count: 2, withinHours: 6, score: 20 },
  { count: 4, score: 15 },
]

// multipleCountries vendor-call caps: extra IPs per account, and cache
// misses per scan run (later accounts fall back to cached countries only).
export const MAX_COUNTRY_LOOKUP_IPS = 5
export const MAX_COUNTRY_LOOKUPS_PER_RUN = 200

export const MAX_IP_COUNT_BANDS = 10
export const MAX_IP_COUNT = 100
export const MAX_IP_WINDOW_HOURS = 720
export const IP_WINDOW_PRESET_HOURS = [1, 6, 24, 72, 168, 720]

export function formatWindowHours(h: number): string {
  return h >= 48 && h % 24 === 0 ? `${h / 24}d` : `${h}h`
}

export function isIpCountBandArray(v: unknown): v is IpCountBand[] {
  return Array.isArray(v) && v.length <= MAX_IP_COUNT_BANDS && v.every((b) => {
    if (b === null || typeof b !== 'object') return false
    const { count, score, withinHours } = b as IpCountBand
    return typeof count === 'number' && typeof score === 'number' &&
      count >= 2 && count <= MAX_IP_COUNT &&
      score >= 1 && score <= 100 &&
      (withinHours === undefined ||
        (Number.isInteger(withinHours) && withinHours >= 1 && withinHours <= MAX_IP_WINDOW_HOURS))
  })
}

export interface DecorativeBand {
  threshold: number  // % of letters that are decorative (1–100); award score if actual >= this
  score: number
}

// Graduated tiers: the more of the text is a stylized/decorative font, the higher
// the score. Ordered high→low, but the scorer re-sorts defensively so an admin can
// enter tiers in any order (see buildScoringOptions).
export const DEFAULT_DECORATIVE_BANDS: DecorativeBand[] = [
  { threshold: 90, score: 16 },
  { threshold: 70, score: 12 },
  { threshold: 50, score: 8 },
  { threshold: 30, score: 4 },
]

export const MAX_DECORATIVE_BANDS = 10

export function isDecorativeBandArray(v: unknown): v is DecorativeBand[] {
  return Array.isArray(v) && v.length <= MAX_DECORATIVE_BANDS && v.every((b) =>
    b !== null && typeof b === 'object' &&
    typeof (b as DecorativeBand).threshold === 'number' &&
    typeof (b as DecorativeBand).score === 'number' &&
    (b as DecorativeBand).threshold >= 1 && (b as DecorativeBand).threshold <= 100 &&
    (b as DecorativeBand).score >= 1 && (b as DecorativeBand).score <= 100
  )
}

export const DEFAULT_COMMON_TLDS = [
  'ac.uk', 'at', 'be', 'ca', 'ch',
  'co.jp', 'co.nz', 'co.uk', 'co.za', 'com', 'com.au', 'com.br', 'com.mx', 'cz',
  'de', 'dk', 'edu', 'es', 'fi', 'fr', 'gov',
  'in', 'io', 'it',
  'me', 'net', 'net.au', 'nl', 'no',
  'org', 'org.au', 'org.uk', 'pl', 'pt', 'se', 'uk',
]

export interface DefaultCommercialKeywordList {
  code: string
  label: string
  words: string[]  // regex pattern strings (sorted alphabetically); may contain \s+, [abc], etc.
  wordBoundary: boolean
}

export interface CommercialKeywordListConfig {
  code: string
  label: string
  enabled: boolean
  score: number
  custom: string[] | null  // null = use default words for known code; required for unknown codes
}

export interface CustomKeywordGroupTargets {
  displayName: boolean
  bio: boolean
  posts: boolean
  username?: boolean  // default false; matches the account's local username (handle)
  email?: boolean     // default false; matches the account's email address (local accounts only)
  inviteRequest?: boolean  // default false for legacy groups (on for new groups); matches the signup "reason to join"
  fields?: boolean    // default false for legacy groups (on for new groups); matches the structured profile fields (metadata name/value rows)
}

export interface CustomKeywordGroupConfig {
  id: string
  label: string
  enabled: boolean
  score: number
  words: string[]
  targets: CustomKeywordGroupTargets
  wordBoundary?: boolean  // default true; false matches the word/phrase anywhere, including mid-word
  // default false (literal phrases); true treats each `words` entry as an RE2
  // regex pattern instead — see shared/scanner-regex.ts for compilation/validation.
  useRegex?: boolean
}

export const DEFAULT_COMMERCIAL_KEYWORD_LISTS: DefaultCommercialKeywordList[] = [
  {
    code: 'en',
    label: 'English',
    wordBoundary: true,
    words: [
      'achievable',
      'advertisers',
      'affordable',
      'affiliate',
      'bargain',
      'best deal',
      'best offer',
      'best price',
      'best value',
      'bitcoin',
      'blockchain',
      'booking',
      'businesses',
      'buy direct',
      'buy now',
      'buy online',
      'call girls',
      'casino',
      'cheap',
      'checkout',
      'clearance',
      'companions',
      'consultancy services',
      'consulting services',
      'convenience',
      'coupon',
      'crypto',
      'cryptocurrency',
      'defi',
      'digital marketing',
      'discount',
      'distinctive niche',
      'dm for',
      'dropship',
      'exclusive content',
      'exclusive offer',
      'express shipping',
      'fast delivery',
      'fast shipping',
      'free delivery',
      'free download',
      'free shipping',
      'free trial',
      'global shipping',
      'great deal',
      'great value',
      'guaranteed results',
      'high-end',
      'high-end fashion',
      'hot deals',
      'hotdeal',
      'instant access',
      'instant delivery',
      'investments',
      'learn more',
      'limited time offer',
      'link in bio',
      'listings',
      'lowprice',
      'luxury',
      'marketing agency',
      'money back guarantee',
      'more info',
      'nft',
      'official',
      'online store',
      'order now',
      'our collection',
      'our customers',
      'premier destination',
      'premium quality',
      'premium service',
      'premium services',
      'pro account',
      'pro plan',
      'professional quality',
      'professional services',
      'promo',
      'reliable',
      'sale',
      'save big',
      'save money',
      'save up to',
      'savings',
      'seo',
      'shop now',
      'shop online',
      'solutions worldwide',
      'staking',
      'subscription',
      'top quality',
      'top rated',
      'top seller',
      'trusted',
      'unlimited',
      'unparalleled',
      'unparalleled service',
      'wholesale',
      'worldwide shipping',
    ],
  },
  {
    code: 'vi',
    label: 'Vietnamese',
    // ASCII \b doesn't compose with Vietnamese diacritics, so disable boundary matching
    wordBoundary: false,
    // Unaccented forms only: homoglyph normalization folds diacritics to
    // base letters, so the accented spelling is caught via that pass.
    // Listing both would double-count when homoglyph matching is on.
    words: [
      'ban hang',
      'bao bi',
      'ca cuoc',
      'cam ket',
      'cao cap',
      'cham soc',
      'chat luong cao',
      'chiet khau',
      'cho thue',
      'chuyen nghiep',
      'cua hang',
      'dat hang',
      'dau tu',
      'dich vu',
      'gia re',
      'giam gia',
      'giao hang',
      'khuyen mai',
      'kiem tien',
      'lai suat',
      'lay ma',
      'lien he',
      'mua hang',
      'mua ngay',
      'nha cai',
      'nhan like',
      'si le',
      'tang sub',
      'thu hang',
      'tien ao',
      'tien dien tu',
      'tien ma hoa',
      'to roi',
      'tu van',
      'uy tin',
      'vay tien',
      'xuong in',
      'zalo',
    ],
  },
  {
    code: 'ru',
    label: 'Russian',
    wordBoundary: false,
    words: [
      'биткоин',
      'вайбер',
      'вотсап',
      'доставка',
      'доставки',
      'инвестиции',
      'криптовалюта',
      'купить',
      'магазин',
      'оптом',
      'продажа',
      'продажи',
      'продам',
      'распродажа',
      'распродажи',
      'скидка',
      'скидки',
      'цена',
      'цены',
    ],
  },
]

export const DEFAULT_SUSPICIOUS_TLDS = [
  'ac', 'accountant', 'bar', 'bid', 'buzz', 'cc', 'cfd', 'cf', 'click', 'club', 'cricket',
  'cyou', 'date', 'download', 'faith', 'fun', 'ga', 'gdn', 'gives', 'gq', 'hair',
  'host', 'icu', 'link', 'live', 'loan', 'makeup', 'ml', 'money', 'monster',
  'online', 'party', 'press', 'pw', 'racing', 'rest', 'review', 'sbs', 'science',
  'site', 'space', 'stream', 'su', 'tech', 'tk', 'to', 'top', 'trade', 'vu',
  'webcam', 'website', 'win', 'work', 'ws', 'wtf', 'xyz', 'vip',
]

export const DEFAULT_COMMON_PROVIDERS = [
  'aol.com', 'fastmail.com', 'freenet.de', 'gmail.com', 'gmx.com', 'gmx.de', 'gmx.net', 'googlemail.com',
  'hotmail.co.uk', 'hotmail.com', 'icloud.com', 'laposte.net', 'libero.it', 'live.co.uk',
  'live.com', 'mac.com', 'mail.com', 'mail.ru', 'me.com', 'msn.com', 'orange.fr',
  'outlook.com', 'pm.me', 'proton.me', 'protonmail.com', 't-online.de', 'tuta.com',
  'tuta.io', 'tutamail.com', 'tutanota.com', 'tutanota.de', 'keemail.me',
  'virgilio.it', 'wanadoo.fr', 'web.de', 'yahoo.co.uk', 'yahoo.com', 'yahoo.de',
  'yahoo.es', 'yahoo.fr', 'yandex.com', 'yandex.ru', 'ymail.com', 'zoho.com',
]

export const DEFAULT_PAYMENT_DOMAINS = [
  'buy.stripe.com', 'buymeacoff.ee', 'buymeacoffee.com', 'cash.app', 'cashapp.com',
  'fundly.com', 'github.com/sponsors', 'gofundme.com', 'indiegogo.com', 'kickstarter.com',
  'ko-fi.com', 'onlyfans.com', 'opencollective.com', 'patreon.com', 'paypal.com', 'paypal.me',
  'squareup.com/store', 'venmo.com',
]

export const DEFAULT_COMMERCIAL_DOMAINS = [
  'beacons.ai', 'bio.site', 'etsy.com', 'linkin.bio',
  'shopify.com', 'stan.store', 't.me',
]

// Substrings matched against the ISP/org name and reverse-DNS domain
// IPQS/AbuseIPDB report. Real users don't sign up from a cloud/VPS box,
// catching bot farms even when the vendor's proxy/vpn flags miss it
// (those target consumer VPNs, not bare hosting).
export const DEFAULT_VPS_HOST_KEYWORDS = [
  'digitalocean', 'digital ocean',
  'amazon technologies', 'amazon.com', 'amazon web services',
  'google cloud',
  'microsoft azure',
  'linode', 'akamai connected cloud',
  'vultr', 'choopa', 'the constant company',
  'ovh',
  'hetzner',
  'contabo',
  'scaleway', 'online sas',
  'oracle cloud',
  'leaseweb',
  'hostinger',
  'ionos',
  'rackspace',
  'alibaba cloud', 'aliyun',
  'tencent cloud',
  'softlayer', 'ibm cloud',
  'psychz',
  'm247',
  'g-core',
  'upcloud',
  'netcup',
  'hostwinds',
  'interserver',
  'liquid web',
]
