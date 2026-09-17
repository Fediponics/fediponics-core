import { useCallback, useState } from 'react'
import type { ConditionMatch, OnboardingCondition } from '../../shared/onboarding-conditions.ts'
import { MAX_DELAY_MINUTES, MAX_EXCLUDED_LOCALES } from '../../shared/onboarding-limits.ts'
import { splitDelay, type DelayUnit } from '../lib/onboardingBadges.tsx'
import type { OnboardingPost, PostType, Visibility } from './OnboardingPostFields.tsx'

const UNIT_MINUTES: Record<DelayUnit, number> = { minutes: 1, hours: 60, days: 1440 }

function parseLocaleList(text: string): string[] {
  return text.split(',').map((s) => s.trim()).filter((s) => s.length > 0).slice(0, MAX_EXCLUDED_LOCALES)
}

export interface PostFormState {
  postType: PostType; setPostType: (v: PostType) => void
  template: string; setTemplate: (v: string) => void
  visibility: Visibility; setVisibility: (v: Visibility) => void
  delayValue: number; setDelayValue: (v: number) => void
  delayUnit: DelayUnit; setDelayUnit: (v: DelayUnit) => void
  quoteUrl: string; setQuoteUrl: (v: string) => void
  imageFile: File | null; setImageFile: (f: File | null) => void
  altText: string; setAltText: (v: string) => void
  targetLocale: string; setTargetLocale: (v: string) => void
  excludedLocalesText: string; setExcludedLocalesText: (v: string) => void
  conditions: OnboardingCondition[]; setConditions: (c: OnboardingCondition[]) => void
  conditionMatch: ConditionMatch; setConditionMatch: (m: ConditionMatch) => void
  isDraft: boolean; setIsDraft: (v: boolean) => void
  error: string | null; setError: (e: string | null) => void
  busy: boolean; setBusy: (b: boolean) => void
  reset: () => void
  loadFrom: (post: OnboardingPost) => void
  // Shared by submitAdd and submitEdit so a validation rule can't be applied
  // to one path and forgotten on the other.
  validate: () => string | null
  // The fields common to both create and update — deliberately excludes
  // is_draft/enabled, since add (always enabled unless draft) and edit
  // (enabled only changes if is_draft itself changes, else the per-post
  // toggle's own value must be preserved) build those two differently.
  buildPayload: () => {
    post_type: PostType; template: string; quote_status_url: string | undefined
    visibility: Visibility; delay_minutes: number
    target_locale: string | null; excluded_locales: string[]
    conditions: OnboardingCondition[]; condition_match: ConditionMatch
  }
}

export function usePostFormState(defaults: { visibility: Visibility; isDraft: boolean }): PostFormState {
  const [postType, setPostType] = useState<PostType>('status')
  const [template, setTemplate] = useState('')
  const [visibility, setVisibility] = useState<Visibility>(defaults.visibility)
  const [delayValue, setDelayValue] = useState(0)
  const [delayUnit, setDelayUnit] = useState<DelayUnit>('minutes')
  const [quoteUrl, setQuoteUrl] = useState('')
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [altText, setAltText] = useState('')
  const [targetLocale, setTargetLocale] = useState('')
  const [excludedLocalesText, setExcludedLocalesText] = useState('')
  const [conditions, setConditions] = useState<OnboardingCondition[]>([])
  const [conditionMatch, setConditionMatch] = useState<ConditionMatch>('all')
  const [isDraft, setIsDraft] = useState(defaults.isDraft)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const reset = useCallback(() => {
    setPostType('status')
    setTemplate('')
    setVisibility(defaults.visibility)
    setDelayValue(0)
    setDelayUnit('minutes')
    setQuoteUrl('')
    setImageFile(null)
    setAltText('')
    setTargetLocale('')
    setExcludedLocalesText('')
    setConditions([])
    setConditionMatch('all')
    setIsDraft(defaults.isDraft)
    setError(null)
  }, [defaults.visibility, defaults.isDraft])

  const loadFrom = useCallback((post: OnboardingPost) => {
    setPostType(post.post_type)
    setTemplate(post.template)
    setVisibility(post.visibility)
    const { value, unit } = splitDelay(post.delay_minutes)
    setDelayValue(value)
    setDelayUnit(unit)
    setQuoteUrl(post.quote_status_url ?? '')
    setImageFile(null)
    setAltText(post.media_alt_text ?? '')
    setTargetLocale(post.target_locale ?? '')
    setExcludedLocalesText(post.excluded_locales.join(', '))
    setConditions(post.conditions)
    setConditionMatch(post.condition_match)
    setIsDraft(post.is_draft)
    setError(null)
  }, [])

  const validate = useCallback((): string | null => {
    if (delayValue * UNIT_MINUTES[delayUnit] > MAX_DELAY_MINUTES) {
      return 'Send delay can be at most 6 months after joining'
    }
    if (!isDraft) {
      if (template.trim().length === 0) return 'Message is required'
      if (postType === 'quote' && quoteUrl.trim().length === 0) return 'Status URL is required'
    }
    return null
  }, [delayValue, delayUnit, isDraft, template, postType, quoteUrl])

  const buildPayload = useCallback(() => ({
    post_type: postType,
    template: template.trim(),
    quote_status_url: postType === 'quote' ? quoteUrl.trim() : undefined,
    visibility,
    delay_minutes: delayValue * UNIT_MINUTES[delayUnit],
    target_locale: targetLocale.trim() ? targetLocale.trim() : null,
    // Never send both: a target_locale already narrows to one language, so
    // an exclude list alongside it would just be a contradiction.
    excluded_locales: targetLocale.trim() ? [] : parseLocaleList(excludedLocalesText),
    conditions,
    condition_match: conditionMatch,
  }), [postType, template, quoteUrl, visibility, delayValue, delayUnit, targetLocale, excludedLocalesText, conditions, conditionMatch])

  return {
    postType, setPostType, template, setTemplate, visibility, setVisibility,
    delayValue, setDelayValue, delayUnit, setDelayUnit, quoteUrl, setQuoteUrl,
    imageFile, setImageFile, altText, setAltText, targetLocale, setTargetLocale,
    excludedLocalesText, setExcludedLocalesText, conditions, setConditions,
    conditionMatch, setConditionMatch, isDraft, setIsDraft, error, setError, busy, setBusy,
    reset, loadFrom, validate, buildPayload,
  }
}
