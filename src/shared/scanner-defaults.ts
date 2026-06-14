export interface FraudBand {
  threshold: number  // IPQS score cutoff (0–100); award score if actual >= this
  score: number      // points to add
}

export interface CountryEntry {
  code: string  // ISO 3166-1 alpha-2, uppercase
  score: number
}

export function isCountryEntryArray(v: unknown): v is CountryEntry[] {
  return Array.isArray(v) && v.every((e) =>
    e !== null && typeof e === 'object' &&
    typeof (e as CountryEntry).code === 'string' &&
    /^[A-Z]{2}$/.test((e as CountryEntry).code) &&
    typeof (e as CountryEntry).score === 'number' &&
    (e as CountryEntry).score >= 1 && (e as CountryEntry).score <= 100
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

export type ActionMessageKey = keyof typeof DEFAULT_ACTION_MESSAGES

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
}

export interface CustomKeywordGroupConfig {
  id: string
  label: string
  enabled: boolean
  score: number
  words: string[]
  targets: CustomKeywordGroupTargets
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
      'best',
      'booking',
      'businesses',
      'buy',
      'call girls',
      'casino',
      'cheap',
      'checkout',
      'choice',
      'clearance',
      'collab',
      'commute',
      'companions',
      'consulting',
      'coupon',
      'convenience',
      'course',
      'customers',
      'deal',
      'delivery',
      'direct',
      'discount',
      'distinctive',
      'distinctive niche',
      'dm for',
      'dropship',
      'elite',
      'exclusive',
      'express',
      'fast',
      'free',
      'free shipping',
      'gadget',
      'global',
      'gold',
      'guarantee',
      'high-end',
      'high-end fashion',
      'hotdeal',
      'instant',
      'investments',
      'learn more',
      'link in bio',
      'listings',
      'lowprice',
      'luxury',
      'magic',
      'markdown',
      'marketing',
      'meetings',
      'more info',
      'niche',
      'offer',
      'official',
      'online',
      'order',
      'our collection',
      'platform',
      'premier',
      'premier destination',
      'prime',
      'pro',
      'professional',
      'professionals',
      'promo',
      'quality',
      'reliable',
      'sale',
      'save',
      'savings',
      'seo',
      'service',
      'services',
      'shop',
      'smart',
      'spending',
      'sponsor',
      'store',
      'subscription',
      'tech',
      'top',
      'trusted',
      'ultimate',
      'unlimited',
      'unparalleled',
      'unparalleled service',
      'users',
      'value',
      'verified',
      'wholesale',
      'win',
    ],
  },
  {
    code: 'vi',
    label: 'Vietnamese',
    // ASCII \b doesn't compose well with Vietnamese diacritic letters, so disable boundary matching
    wordBoundary: false,
    words: [
      'ban hang',
      'bán hàng',
      'bao bi',
      'bao bì',
      'cao cap',
      'cao cấp',
      'cua hang',
      'cửa hàng',
      'dat hang',
      'đặt hàng',
      'giam gia',
      'giao hang',
      'giao hàng',
      'giảm giá',
      'khuyen mai',
      'khuyến mãi',
      'mua hang',
      'mua hàng',
      'mua ngay',
      'si le',
      'sỉ lẻ',
      'to roi',
      'tờ rơi',
      'xuong in',
      'xưởng in',
      'zalo',
    ],
  },
  {
    code: 'ru',
    label: 'Russian',
    wordBoundary: false,
    words: [
      'вайбер',
      'вотсап',
      'доставка',
      'доставки',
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
  'aol.com', 'fastmail.com', 'freenet.de', 'gmail.com', 'gmx.com', 'gmx.de', 'gmx.net',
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
