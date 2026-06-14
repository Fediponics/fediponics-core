import { franc } from 'franc'
import { ISO6393_TO_6391 } from './scanner-constants.js'
import { DEFAULT_PAYMENT_DOMAINS, DEFAULT_COMMERCIAL_DOMAINS, DEFAULT_COMMERCIAL_KEYWORD_LISTS } from '../shared/scanner-defaults.js'
import { normalizeForMatching, normalizeKeepCase, makeDualMatcher, INVISIBLE_CHARS_DETECT_RE } from '../shared/scanner-text-normalize.js'
import type { AdminAccount, MastodonStatus, ScoringOptions } from './scanner-types.js'
import type { AccountSignalsConfig, ActivitySignalsConfig, PostSignalsConfig } from '../shared/scanner-signal-configs.js'

const HTML_ENTITIES: Record<string, string> = {
  '&quot;': '"', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&apos;': "'", '&nbsp;': ' ',
}

export function cleanHtml(html: string | null | undefined): string {
  if (!html) return ''
  return html
    .replace(/<br\s*\/?>|<\/p>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    // Strip Mastodon-style @mentions but not email addresses (require non-word/start before @)
    .replace(/(^|[^\w@])@[a-z0-9_]+(@[a-z0-9._-]+)?/gi, '$1')
    .replace(/&[#a-zA-Z0-9]+;/g, (e) => HTML_ENTITIES[e] ?? e)
    .replace(/\s+/g, ' ')
    .trim()
}

// Hostname-anchored: matches "paypal.com" and "https://paypal.com/x" but not "thepaypal.com".
function buildDomainRegex(domains: readonly string[]): RegExp | null {
  if (!domains.length) return null
  const escaped = domains.map((d) => d.replace(/\./g, '\\.'))
  return new RegExp(`(?:^|[^\\w.-])(?:${escaped.join('|')})(?:$|[^\\w])`, 'gi')
}

const PAYMENT_DOMAINS_RE = buildDomainRegex(DEFAULT_PAYMENT_DOMAINS)
const COMMERCIAL_DOMAINS_RE = buildDomainRegex(DEFAULT_COMMERCIAL_DOMAINS)

// Business-entity suffixes. Dotted forms (Co., S.A., B.V., S.R.L.) need their
// own regex because \b doesn't compose with trailing punctuation.
const BUSINESS_PLAIN = /\b(?:ltd|llc|inc|corp|gmbh|pty|ag|plc)\b/i
const BUSINESS_DOTTED = /(?:^|[\s,(])(?:co|s\.?a|b\.?v|s\.?r\.?l)\.(?=\s|,|$|\))/i

const marker = (homoglyph: boolean): string => (homoglyph ? ' (homoglyph)' : '')

export function scoreAccountSignals(params: {
  account: AdminAccount
  posts: MastodonStatus[]
  instanceLanguage: string | null
  timezone: string | null
  opts: ScoringOptions
  accountSignalConfig: AccountSignalsConfig
  activitySignalConfig: ActivitySignalsConfig
  postSignalConfig: PostSignalsConfig
  firstFollowing: { acct: string } | null
  seenDisplayNames: Map<string, number>
}): { score: number; reasons: string[] } {
  const {
    account, posts, instanceLanguage, timezone, opts,
    accountSignalConfig, activitySignalConfig, postSignalConfig, firstFollowing, seenDisplayNames,
  } = params
  let score = 0
  const reasons: string[] = []
  const homoglyphMatchingEnabled = opts.homoglyphMatching?.enabled ?? true

  const createdAt = new Date(account.created_at).getTime()
  const accountAgeMs = Date.now() - createdAt

  // ── Account property signals ──────────────────────────────────────────────

  const noAvatar = !account.account.avatar || account.account.avatar.includes('/missing.')
  const noAvatarOpts = opts.noAvatar
  if ((noAvatarOpts?.enabled ?? true) && noAvatar && accountAgeMs > 24 * 60 * 60 * 1000) {
    const pts = noAvatarOpts?.score ?? 10; score += pts
    reasons.push(`No profile picture after 24+ hours (+${pts})`)
  } else if ((noAvatarOpts?.enabled ?? true) && noAvatar && accountAgeMs > 20 * 60 * 1000) {
    const pts = Math.round((noAvatarOpts?.score ?? 10) / 2); score += pts
    reasons.push(`No profile picture after 20+ min (+${pts})`)
  }

  // Bots come pre-configured
  if (accountSignalConfig.earlyAvatar.enabled && account.account.avatar && !account.account.avatar.includes('/missing.') && accountAgeMs < 60_000) {
    const pts = accountSignalConfig.earlyAvatar.score; score += pts
    reasons.push(`Avatar set within 1 min of account creation (+${pts})`)
  }

  if (accountSignalConfig.earlyLinks.enabled && account.account.fields.length >= 2) {
    const s = accountSignalConfig.earlyLinks.score
    if (accountAgeMs < 60_000) {
      const pts = s * account.account.fields.length; score += pts
      reasons.push(`${account.account.fields.length} profile links added within 1 min of account creation (+${pts})`)
    } else if (accountAgeMs < 4 * 60_000) {
      const pts = Math.round(s * 0.42 * account.account.fields.length); score += pts
      reasons.push(`${account.account.fields.length} profile links added within 4 mins of account creation (+${pts})`)
    }
  }

  const bio = cleanHtml(account.account.note)
  if (bio.length === 0) {
    const emptyBioOpts = opts.emptyBio
    if ((emptyBioOpts?.enabled ?? true) && accountAgeMs > 20 * 60 * 1000) {
      const pts = emptyBioOpts?.score ?? 8; score += pts
      reasons.push(`Empty bio after 20+ min (+${pts})`)
    }
  } else {
    if (accountSignalConfig.earlyBio.enabled && accountAgeMs < 60_000) {
      const pts = accountSignalConfig.earlyBio.score; score += pts
      reasons.push(`Bio added within 1 min of account creation (+${pts})`)
    }
    const bioLetters = bio.replace(/[^a-z]/gi, '')
    if (bioLetters.length >= 8) {
      const bioVowels = (bioLetters.match(/[aeiou]/gi) ?? []).length
      if (accountSignalConfig.bioRandomChars.enabled && bioVowels / bioLetters.length < 0.1) {
        const pts = accountSignalConfig.bioRandomChars.score; score += pts
        reasons.push(`Bio looks like random characters (very few vowels) (+${pts})`)
      } else if (accountSignalConfig.bioConsonantRun.enabled && /[bcdfghjklmnpqrstvwxyz]{6,}/i.test(bio)) {
        const pts = accountSignalConfig.bioConsonantRun.score; score += pts
        reasons.push(`Bio contains long consonant run (looks randomly generated) (+${pts})`)
      }
    }
    if ((opts.languageCheck?.enabled ?? true) && accountSignalConfig.languageMismatch.enabled && instanceLanguage && bio.length >= 100) {
      const detected639_3 = franc(bio, { minLength: 10 })
      const detected = ISO6393_TO_6391[detected639_3] ?? null
      const pts = opts.languageCheck?.score ?? accountSignalConfig.languageMismatch.score
      if (detected && detected !== instanceLanguage) {
        score += pts
        reasons.push(`Bio language (${detected}) doesn't match instance language (${instanceLanguage}) (+${pts})`)
      } else if (!detected) {
        score += pts
        reasons.push(`Bio language (unknown) doesn't match instance language (${instanceLanguage}) (+${pts})`)
      }
    }
  }

  if (accountSignalConfig.botSelfReport.enabled && account.account.bot) {
    const pts = accountSignalConfig.botSelfReport.score; score += pts
    reasons.push(`Account self-identifies as a bot (+${pts})`)
  }

  const noHeader = !account.account.header || account.account.header.includes('/missing.')
  const noHeaderOpts = opts.noHeader
  if ((noHeaderOpts?.enabled ?? true) && noHeader && accountAgeMs > 24 * 60 * 60 * 1000) {
    const pts = noHeaderOpts?.score ?? 5; score += pts
    reasons.push(`No header/banner image after 24+ hours (+${pts})`)
  }

  const displayName = account.account.display_name ?? ''
  // Built unconditionally because both this block (URL check) and the business-suffix
  // check below need it; for an empty display name, every regex match returns null
  // so there's no risk of false positives — only a tiny amount of wasted work.
  const displayNameMatcher = makeDualMatcher(displayName, { homoglyphMatchingEnabled })
  if (displayName.length > 0) {
    if (accountSignalConfig.displayNameUrl.enabled) {
      const r = displayNameMatcher.test(/https?:\/\/\S+/)
      if (r.matched) {
        const pts = accountSignalConfig.displayNameUrl.score; score += pts
        reasons.push(`Display name contains a URL${marker(r.homoglyph)} (+${pts})`)
      }
    }
    if (accountSignalConfig.displayNameCaps.enabled) {
      // normalizeKeepCase folds fullwidth/Cyrillic-uppercase to ASCII Latin without
      // lowercasing, so all-caps detection still works against `ＡＡＡＡ` or `АААА`.
      const dnLetters = normalizeKeepCase(displayName).replace(/[^a-zA-Z]/g, '')
      if (dnLetters.length >= 4 && dnLetters === dnLetters.toUpperCase()) {
        const pts = accountSignalConfig.displayNameCaps.score; score += pts
        reasons.push(`Display name is all-caps (+${pts})`)
      }
    }
    const emojiMatches = displayName.match(/\p{Emoji_Presentation}|\p{Extended_Pictographic}/gu) ?? []
    if (accountSignalConfig.displayNameEmoji.enabled && emojiMatches.length > 4) {
      const pts = accountSignalConfig.displayNameEmoji.score; score += pts
      reasons.push(`Display name has excessive emoji (${emojiMatches.length}) (+${pts})`)
    }
  }

  const paymentOpts = opts.paymentDomains
  const paymentRe = opts.compiledRegexes
    ? opts.compiledRegexes.paymentRe
    : (paymentOpts?.domains ? buildDomainRegex([...paymentOpts.domains]) : PAYMENT_DOMAINS_RE)
  const commercialOpts = opts.commercialDomains
  const commercialRe = opts.compiledRegexes
    ? opts.compiledRegexes.commercialRe
    : (commercialOpts?.domains ? buildDomainRegex([...commercialOpts.domains]) : COMMERCIAL_DOMAINS_RE)

  const paymentEnabled = (paymentOpts?.enabled ?? true) && paymentRe !== null
  const commercialEnabled = (commercialOpts?.enabled ?? true) && commercialRe !== null

  if (account.account.fields.length > 0 && (paymentEnabled || commercialEnabled)) {
    const fieldsRaw = account.account.fields.map((f) => `${cleanHtml(f.name)} ${cleanHtml(f.value)}`).join(' ')
    const fieldsMatcher = makeDualMatcher(fieldsRaw, { homoglyphMatchingEnabled })
    // Payment is checked first; commercial is the fallback for the same field text.
    let fired = false
    if (paymentEnabled) {
      const r = fieldsMatcher.test(paymentRe!)
      if (r.matched) {
        const pts = paymentOpts?.score ?? 20; score += pts
        reasons.push(`Profile fields contain payment/fundraising platform link${marker(r.homoglyph)} (+${pts})`)
        fired = true
      }
    }
    if (!fired && commercialEnabled) {
      const r = fieldsMatcher.test(commercialRe!)
      if (r.matched) {
        const pts = commercialOpts?.score ?? 8; score += pts
        reasons.push(`Profile fields contain commercial platform link${marker(r.homoglyph)} (+${pts})`)
      }
    }
  }

  const { following_count } = account.account
  if (activitySignalConfig.followingFast.enabled) {
    const s = activitySignalConfig.followingFast.score
    if (accountAgeMs < 60 * 60 * 1000 && following_count >= 40) {
      score += s; reasons.push(`Following ${following_count} accounts within first hour of registration (+${s})`)
    } else if (accountAgeMs < 24 * 60 * 60 * 1000 && following_count > 300) {
      const pts = Math.round(s * 0.75); score += pts; reasons.push(`Following ${following_count} accounts within first 24 hours (+${pts})`)
    }
  }

  if (activitySignalConfig.firstFollowBskyBridgy.enabled && firstFollowing?.acct === 'bsky.brid.gy@bsky.brid.gy') {
    const pts = activitySignalConfig.firstFollowBskyBridgy.score; score += pts
    reasons.push(`First account followed is the Bluesky bridge bot (@bsky.brid.gy@bsky.brid.gy) (+${pts})`)
  }

  // ── Business/commercial signals ───────────────────────────────────────────

  const postsText = posts.map(p => cleanHtml(p.content)).join(' ')
  const profileTextRaw = `${bio} ${displayName} ${postsText}`
  const profileMatcher = makeDualMatcher(profileTextRaw, { homoglyphMatchingEnabled })

  if (accountSignalConfig.displayNameBusiness.enabled) {
    const plain = displayNameMatcher.test(BUSINESS_PLAIN)
    const dotted = displayNameMatcher.test(BUSINESS_DOTTED)
    if (plain.matched || dotted.matched) {
      const pts = accountSignalConfig.displayNameBusiness.score; score += pts
      const homoglyphOnly = !(
        (plain.matched && !plain.homoglyph) || (dotted.matched && !dotted.homoglyph)
      )
      reasons.push(`Display name contains business entity suffix (Ltd, LLC, GmbH, etc.)${marker(homoglyphOnly)} (+${pts})`)
    }
  }

  if (accountSignalConfig.sharedDisplayName.enabled && displayName.trim()) {
    const dnBucket = displayName.trim().toLowerCase()
    const count = seenDisplayNames.get(dnBucket) ?? 0
    const pts = count >= 3 ? accountSignalConfig.sharedDisplayName.score : count === 2 ? Math.round(accountSignalConfig.sharedDisplayName.score * 0.5) : 0
    if (pts > 0) {
      score += pts
      if (count === 2) {
        reasons.push(`Display name shared with another account in this scan batch ("${displayName}") (+${pts})`)
      } else {
        reasons.push(`Display name shared with ${count - 1} other accounts in this scan batch ("${displayName}") (+${pts})`)
      }
    }
  }

  if (accountSignalConfig.profilePrice.enabled) {
    const r = profileMatcher.test(/[$€£¥₹₩₺₽]\s*\d+|\d+\s*[$€£¥₹₩₺₽]/)
    if (r.matched) {
      const pts = accountSignalConfig.profilePrice.score; score += pts
      reasons.push(`Profile/post contains price/currency pattern${marker(r.homoglyph)} (+${pts})`)
    }
  }

  // Lookarounds reject embedded digit runs (e.g. "12-345-67890123") so we only flag actual phone-shaped sequences.
  if (accountSignalConfig.profilePhone.enabled) {
    const r = profileMatcher.test(/(?<!\d)(?:\+\d{1,3}[\s.-])?\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{3,4}(?!\d)/)
    if (r.matched) {
      const pts = accountSignalConfig.profilePhone.score; score += pts
      reasons.push(`Profile/post contains phone number${marker(r.homoglyph)} (+${pts})`)
    }
  }

  // Emoji codepoints aren't touched by normalization, so no homoglyph marker needed.
  if (accountSignalConfig.profileBusinessEmoji.enabled) {
    const r = profileMatcher.test(/[\u{1F4B0}\u{1F4B8}\u{1F6D2}\u{1F6CD}\u{1F4E6}\u{1F4C8}\u{1F4CA}\u{1F4BC}\u{1F3EA}\u{1F3EC}\u{1F3E2}]/u)
    if (r.matched) {
      const pts = accountSignalConfig.profileBusinessEmoji.score; score += pts
      reasons.push(`Profile/post contains commercial/business emoji (+${pts})`)
    }
  }

  if (commercialEnabled && accountSignalConfig.commercialPromo.enabled) {
    const r = profileMatcher.test(commercialRe!)
    if (r.matched) {
      const pts = accountSignalConfig.commercialPromo.score; score += pts
      reasons.push(`Profile/post contains cross-platform promotion link (Shopify, etc.)${marker(r.homoglyph)} (+${pts})`)
    }
  }

  if (accountSignalConfig.invisibleChars.enabled) {
    const invMatches = profileTextRaw.match(INVISIBLE_CHARS_DETECT_RE)
    if (invMatches && invMatches.length > 0) {
      const pts = accountSignalConfig.invisibleChars.score; score += pts
      const codepoints = [...new Set(invMatches.map((c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`))]
      const plural = invMatches.length > 1 ? 's' : ''
      reasons.push(`Profile/post contains ${invMatches.length} invisible/zero-width character${plural} (${codepoints.join(', ')}) (+${pts})`)
    }
  }

  // Both branches (compiled / inline-fallback) report keyword matches the same way.
  // The only difference is wording: commercial-list matches read "<lang> commercial
  // keywords", custom-group matches read '"<label>" keywords'.
  const pushKwReason = (
    matcher: typeof profileMatcher,
    pattern: RegExp,
    label: string,
    scorePerMatch: number,
    kind: 'commercial' | 'custom',
  ): void => {
    const r = matcher.match(pattern)
    if (!r.matches.length) return
    const pts = scorePerMatch * r.matches.length
    score += pts
    const uniqueArr = [...new Set(r.matches.map((m) => m.toLowerCase()))]
    const phrase = kind === 'commercial' ? `${label} commercial keywords` : `"${label}" keywords`
    reasons.push(`Profile/post contains ${phrase} x${r.matches.length}: ${uniqueArr.join(', ')}${marker(r.homoglyph)} (+${pts})`)
  }

  if (opts.compiledRegexes) {
    for (const { label, score: listScore, pattern } of opts.compiledRegexes.kwPatterns) {
      pushKwReason(profileMatcher, pattern, label, listScore, 'commercial')
    }
    for (const { label, score: groupScore, pattern } of opts.compiledRegexes.customGroupPatterns) {
      pushKwReason(profileMatcher, pattern, label, groupScore, 'custom')
    }
  } else {
    const kwLists = opts.commercialKeywordLists ??
      DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => ({ code: l.code, label: l.label, enabled: true, score: 12, custom: null }))
    const defaultKwMap = new Map(DEFAULT_COMMERCIAL_KEYWORD_LISTS.map((l) => [l.code, l]))
    for (const list of kwLists) {
      if (!list.enabled) continue
      const defaultDef = defaultKwMap.get(list.code)
      const words = list.custom ?? defaultDef?.words ?? []
      if (!words.length) continue
      const wordBoundary = defaultDef?.wordBoundary ?? true
      const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      const pattern = wordBoundary
        ? new RegExp(`\\b(${escaped.join('|')})\\b`, 'gi')
        : new RegExp(escaped.join('|'), 'gi')
      pushKwReason(profileMatcher, pattern, list.label, list.score, 'commercial')
    }
    for (const group of (opts.customKeywordGroups ?? [])) {
      if (!group.enabled || !group.words.length) continue
      const t = group.targets ?? { displayName: true, bio: true, posts: true }
      const parts: string[] = []
      if (t.bio) parts.push(bio)
      if (t.displayName) parts.push(displayName)
      if (t.posts) parts.push(postsText)
      const targetRaw = parts.length ? parts.join(' ') : profileTextRaw
      const groupMatcher = makeDualMatcher(targetRaw, { homoglyphMatchingEnabled })
      const escaped = group.words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      const pattern = new RegExp(`\\b(${escaped.join('|')})\\b`, 'gi')
      pushKwReason(groupMatcher, pattern, group.label, group.score, 'custom')
    }
  }

  if (accountSignalConfig.noDisplayName.enabled && !displayName.trim()) {
    const pts = accountSignalConfig.noDisplayName.score; score += pts
    reasons.push(`No display name set (+${pts})`)
  }

  const noPostsOpts = opts.noPosts
  if (account.account.statuses_count === 0 && (noPostsOpts?.enabled ?? true) && accountAgeMs > 20 * 60 * 1000) {
    const pts = noPostsOpts?.score ?? 5; score += pts
    reasons.push(`Zero posts after 20+ min (+${pts})`)
  }

  // ── Activity timing signals ───────────────────────────────────────────────

  if (timezone) {
    try {
      const signupDate = new Date(account.created_at)
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hour12: false }).formatToParts(signupDate)
      const hour = parseInt(parts.find((p) => p.type === 'hour')?.value ?? '12', 10)
      const nightOpts = opts.nightSignup
      if ((nightOpts?.enabled ?? true) && hour >= 1 && hour <= 6) {
        const pts = nightOpts?.score ?? 35; score += pts
        reasons.push(`Account created in the middle of the night (${hour}:xx in ${timezone}) (+${pts})`)
      }
    } catch {
      // Invalid timezone — skip
    }
  }

  const accountAgeHours = accountAgeMs / (1000 * 60 * 60)
  // Only treat the oldest fetched post as the "first post" when we know it actually is one.
  // The Mastodon API call caps at 20; if the account has more, posts[length-1] is the 20th-most-recent,
  // not the actual first post — would produce false negatives for active accounts.
  const haveOldestPost = posts.length > 0 && posts.length >= account.account.statuses_count
  const oldestPost = haveOldestPost ? posts[posts.length - 1] : null
  if (activitySignalConfig.earlyPost.enabled && oldestPost) {
    const s = activitySignalConfig.earlyPost.score
    const firstPostMs = new Date(oldestPost.created_at).getTime() - createdAt
    const firstPostMinutes = firstPostMs / (1000 * 60)
    if (firstPostMinutes < 2) {
      score += s; reasons.push(`Posted within ${Math.round(firstPostMinutes)} min of registration (scripted behaviour) (+${s})`)
    } else if (firstPostMinutes < 10) {
      const pts = Math.round(s * 0.48); score += pts; reasons.push(`Posted within ${Math.round(firstPostMinutes)} min of registration (+${pts})`)
    }
  }

  const { statuses_count } = account.account
  if (activitySignalConfig.postRate.enabled) {
    const s = activitySignalConfig.postRate.score
    if (accountAgeHours > 0) {
      const postsPerHour = statuses_count / accountAgeHours
      if (postsPerHour > 10) {
        const pts = Math.round(s * 0.71); score += pts; reasons.push(`Very high post rate: ${postsPerHour.toFixed(1)} posts/hr (+${pts})`)
      } else if (postsPerHour > 3) {
        const pts = Math.round(s * 0.34); score += pts; reasons.push(`High post rate: ${postsPerHour.toFixed(1)} posts/hr (+${pts})`)
      }
    } else if (statuses_count > 10) {
      score += s; reasons.push(`${statuses_count} posts within first hour of registration (+${s})`)
    }
  }

  if (account.invite_request) {
    const req = normalizeForMatching(account.invite_request)
    // Edge case: NFKD can expand ligatures (ﬃ → ffi), so a 9-char request
    // containing them may normalize past the threshold and miss the "short"
    // signal. Tradeoff accepted; nobody types ligatures into invite requests.
    if (activitySignalConfig.inviteRequestShort.enabled && req.length < 10) {
      const pts = activitySignalConfig.inviteRequestShort.score; score += pts
      reasons.push(`Very short invite request text (+${pts})`)
    }
    if (activitySignalConfig.inviteRequestRepeats.enabled && /(.)\1{3,}/.test(req)) {
      const pts = activitySignalConfig.inviteRequestRepeats.score; score += pts
      reasons.push(`Repeated characters in invite request (+${pts})`)
    }
    if (activitySignalConfig.inviteRequestEqualsUsername.enabled && req.trim() === normalizeForMatching(account.username)) {
      const pts = activitySignalConfig.inviteRequestEqualsUsername.score; score += pts
      reasons.push(`Invite request text matches the username (+${pts})`)
    }
  }

  // Real users rarely click a confirmation link that fast; bots often bypass it
  const ageSeconds = (Date.now() - createdAt) / 1000
  if (activitySignalConfig.fastConfirmation.enabled && account.confirmed && ageSeconds < 60) {
    const s = activitySignalConfig.fastConfirmation.score
    const pts = ageSeconds < 5 ? s : ageSeconds < 15 ? Math.round(s * 0.48) : ageSeconds < 30 ? Math.round(s * 0.24) : Math.max(1, Math.round(s * 0.08))
    score += pts
    reasons.push(`Email confirmed within ${Math.round(ageSeconds)}s of account creation (+${pts})`)
  }

  // ── Post content signals ──────────────────────────────────────────────────

  if (posts.length > 0) {
    try {
      const cleaned = posts.map((p) => cleanHtml(p.content))
      const texts = cleaned.map((c) => normalizeForMatching(c))
      const unique = new Set(texts)
      if (postSignalConfig.duplicatePosts.enabled && unique.size < texts.length * 0.5) {
        const pts = postSignalConfig.duplicatePosts.score; score += pts
        // If normalization collapsed more posts than simple lowercasing did, the
        // dedup signal was strengthened by catching homoglyph-rotated reposts.
        const uniqueSimple = new Set(cleaned.map((c) => c.toLowerCase()))
        const homoglyph = unique.size < uniqueSimple.size
        reasons.push(`${texts.length - unique.size} duplicate posts out of ${texts.length} sampled${marker(homoglyph)} (+${pts})`)
      }

      const avgTags = posts.reduce((sum, p) => sum + p.tags.length, 0) / posts.length
      if (postSignalConfig.hashtagSpam.enabled) {
        const s = postSignalConfig.hashtagSpam.score
        if (avgTags > 10) {
          score += s; reasons.push(`Excessive hashtag use: avg ${avgTags.toFixed(1)} tags/post (+${s})`)
        } else if (avgTags > 5) {
          const pts = Math.round(s * 0.48); score += pts; reasons.push(`High hashtag use: avg ${avgTags.toFixed(1)} tags/post (+${pts})`)
        }
      }

      const avgMentions = posts.reduce((sum, p) => sum + p.mentions.length, 0) / posts.length
      if (postSignalConfig.mentionSpam.enabled) {
        const s = postSignalConfig.mentionSpam.score
        if (avgMentions > 5) {
          score += s; reasons.push(`Excessive mentions: avg ${avgMentions.toFixed(1)} mentions/post (+${s})`)
        } else if (avgMentions > 2) {
          const pts = Math.round(s * 0.48); score += pts; reasons.push(`High mention rate: avg ${avgMentions.toFixed(1)} mentions/post (+${pts})`)
        }
      }

      if (postSignalConfig.paymentLink.enabled && paymentEnabled) {
        const r = makeDualMatcher(cleaned.join(' '), { homoglyphMatchingEnabled }).match(paymentRe!)
        if (r.matches.length) {
          const pts = postSignalConfig.paymentLink.score; score += pts
          reasons.push(`Post contains payment/fundraising platform link (${r.matches[0].trim()})${marker(r.homoglyph)} (+${pts})`)
        }
      }

      const urlOnlyCount = texts.filter((t) => /^https?:\/\/\S+$/.test(t)).length
      if (postSignalConfig.urlOnly.enabled && urlOnlyCount > posts.length * 0.7) {
        const pts = postSignalConfig.urlOnly.score; score += pts
        reasons.push(`${urlOnlyCount}/${posts.length} sampled posts contain only a URL (+${pts})`)
      }

      if (postSignalConfig.burstPosting.enabled && posts.length >= 5) {
        const s = postSignalConfig.burstPosting.score
        const timestamps = posts.map((p) => new Date(p.created_at).getTime())
        const windowMs = Math.max(...timestamps) - Math.min(...timestamps)
        const windowMinutes = windowMs / (1000 * 60)
        if (windowMinutes < 2) {
          score += s; reasons.push(`${posts.length} posts sent within ${windowMinutes.toFixed(1)} min (burst posting) (+${s})`)
        } else if (windowMinutes < 10) {
          const pts = Math.round(s * 0.48); score += pts; reasons.push(`${posts.length} posts sent within ${windowMinutes.toFixed(1)} min (+${pts})`)
        }
      }
    } catch {
      // Ignore — posts unavailable
    }
  }

  return { score, reasons }
}
