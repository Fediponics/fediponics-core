// Single source of truth for onboarding validation limits, enforced
// server-side in onboarding-routes.ts and mirrored in OnboardingTab.tsx
// so the two can't drift.

export const MAX_TEMPLATE_LENGTH = 480
// Matches Mastodon's own media description length cap.
export const MAX_ALT_TEXT_LENGTH = 1500
// A signup-sequence tool, not a long-tail campaign one; capped at 6
// months (also bounds the signup queue's GC window).
export const MAX_DELAY_MINUTES = 182 * 24 * 60
// Caps the whole sequence (drafts included) per instance, bounding the
// settings UI and the per-account send fan-out.
export const MAX_POSTS_PER_INSTANCE = 20
// Generous bound for a BCP-47-ish locale tag ("en", "pt-BR", "zh-Hant-TW").
export const MAX_LOCALE_LENGTH = 35
// Sanity cap on how many languages a fallback post can exclude.
export const MAX_EXCLUDED_LOCALES = 50
// Default rolling-hour cap when the admin hasn't set one. Well above
// normal signup rate — a safety net against a spike looking like a
// burst. 0 means unlimited; positive overrides this default.
export const DEFAULT_MAX_POSTS_PER_HOUR = 30
