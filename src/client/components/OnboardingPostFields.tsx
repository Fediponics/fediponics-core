import { useId, useState } from 'react'
import {
  CONDITION_FIELDS, CONDITION_FIELD_LABEL, CONDITION_OPERATORS, isBooleanConditionField,
  type ConditionField, type ConditionMatch, type ConditionOperator, type OnboardingCondition,
} from '../../shared/onboarding-conditions.ts'
import { MAX_TEMPLATE_LENGTH, MAX_ALT_TEXT_LENGTH, MAX_LOCALE_LENGTH } from '../../shared/onboarding-limits.ts'
import { type DelayUnit } from '../lib/onboardingBadges.tsx'
import { apiFetch } from '../lib/api.ts'

// Sample handle used only for the live preview substitution, so admins see
// roughly how {{username}} renders without needing a real signup.
const PREVIEW_USERNAME = 'newmember'  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_username

// Live preview of the rendered message plus a "send test to me" button. Preview
// is client-only; the test posts one direct message to the current admin via
// /api/onboarding/test-send so they can see it in Mastodon before going live.
function MessagePreviewAndTest({ template, postType, quoteUrl, onTestSent }: {
  template: string; postType: PostType; quoteUrl: string
  // A test send can choose the sending account, so the picker reloads.
  onTestSent?: () => void
}) {
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [message, setMessage] = useState<string | null>(null)
  const rendered = template.replace(/\{\{username\}\}/g, `@${PREVIEW_USERNAME}`)

  const sendTest = async () => {
    setStatus('sending')
    setMessage(null)
    const res = await apiFetch('/api/onboarding/test-send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template, post_type: postType, quote_status_url: quoteUrl || null }),
    })
    onTestSent?.()
    if (res.ok) {
      setStatus('sent')
      setMessage('Sent to you as a direct message.')
    } else {
      const body = await res.json().catch(() => ({})) as { error?: string }
      setStatus('error')
      setMessage(body.error ?? 'Failed to send the test.')
    }
  }

  return (
    <div className="mt-2 rounded border border-gray-200 bg-gray-50 p-2.5">
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-xs font-medium text-gray-500">Preview</span>
        <button
          type="button"
          onClick={sendTest}
          disabled={status === 'sending' || template.trim().length === 0}
          className="px-2 py-0.5 text-xs rounded border border-gray-300 text-gray-700 hover:bg-white disabled:opacity-50"
          title="Send one copy to yourself as a direct message"
        >
          {status === 'sending' ? 'Sending…' : 'Send test to me'}
        </button>
      </div>
      {template.trim().length === 0 ? (
        <p className="text-xs text-gray-400 italic">Type a message above to preview it.</p>
      ) : (
        <p className="text-sm text-gray-800 whitespace-pre-wrap break-words">{rendered}</p>
      )}
      {postType === 'quote' && quoteUrl && (
        <p className="mt-1 text-xs text-gray-400">+ quotes {quoteUrl}</p>
      )}
      {message && (
        <p className={`mt-1 text-xs ${status === 'error' ? 'text-red-600' : 'text-green-600'}`}>{message}</p>
      )}
    </div>
  )
}

export type Visibility = 'public' | 'unlisted' | 'private' | 'direct'
// A 'quote' post is a normal post (own message + optional image) that also
// embeds a reference to an existing status via Mastodon's native quote
// feature — not a content-less boost/reblog.
export type PostType = 'status' | 'quote'

export interface OnboardingPost {
  id: number
  instance_id: string
  enabled: boolean
  is_draft: boolean
  post_type: PostType
  template: string
  visibility: Visibility
  delay_minutes: number
  quote_status_url: string | null
  has_media: boolean
  media_mime: string | null
  media_alt_text: string | null
  condition_match: ConditionMatch
  conditions: OnboardingCondition[]
  target_locale: string | null
  excluded_locales: string[]
  created_at: number
  updated_at: number
}

// Not exhaustive — Mastodon ships 100+ locales — just autocomplete hints for
// the common ones; any BCP-47-ish tag can still be typed in directly.
export const COMMON_LOCALES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt-BR', label: 'Portuguese (Brazil)' },
  { code: 'pt-PT', label: 'Portuguese (Portugal)' },
  { code: 'ja', label: 'Japanese' },
  { code: 'zh-CN', label: 'Chinese (Simplified)' },
  { code: 'zh-TW', label: 'Chinese (Traditional)' },
  { code: 'ko', label: 'Korean' },
  { code: 'ru', label: 'Russian' },
  { code: 'ar', label: 'Arabic' },
  { code: 'nl', label: 'Dutch' },
  { code: 'pl', label: 'Polish' },
  { code: 'sv', label: 'Swedish' },
  { code: 'tr', label: 'Turkish' },
  { code: 'uk', label: 'Ukrainian' },
  { code: 'vi', label: 'Vietnamese' },
  { code: 'id', label: 'Indonesian' },
  { code: 'th', label: 'Thai' },
  { code: 'el', label: 'Greek' },
  { code: 'he', label: 'Hebrew' },
  { code: 'hi', label: 'Hindi' },
  { code: 'cs', label: 'Czech' },
  { code: 'da', label: 'Danish' },
  { code: 'fi', label: 'Finnish' },
  { code: 'no', label: 'Norwegian' },
  { code: 'hu', label: 'Hungarian' },
  { code: 'ro', label: 'Romanian' },
]

export const VISIBILITY_LABEL: Record<Visibility, string> = {
  public: 'Public — appears on federated timeline',
  unlisted: 'Unlisted — recipient sees it, not on timelines',
  private: 'Followers only',
  direct: 'Direct message',
}
export const VISIBILITIES: Visibility[] = ['public', 'unlisted', 'private', 'direct']

function DelayInput({ value, unit, onChange }: { value: number; unit: DelayUnit; onChange: (value: number, unit: DelayUnit) => void }) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="number"
        aria-label="Delay value"
        min={0}
        value={value}
        onChange={(e) => onChange(Math.max(0, Number(e.target.value)), unit)}
        className="w-20 px-2 py-1.5 border border-gray-200 rounded text-sm text-center focus:outline-none focus:ring-1 focus:ring-indigo-400"
      />
      <select
        aria-label="Delay unit"
        value={unit}
        onChange={(e) => onChange(value, e.target.value as DelayUnit)}
        className="px-2 py-1.5 border border-gray-200 rounded text-sm bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400"
      >
        <option value="minutes">minutes</option>
        <option value="hours">hours</option>
        <option value="days">days</option>
      </select>
      <span className="text-xs text-gray-500">after joining</span>
    </div>
  )
}

function PostTypeToggle({ value, onChange }: { value: PostType; onChange: (v: PostType) => void }) {
  return (
    <div className="flex gap-2">
      {(['status', 'quote'] as PostType[]).map((t) => (
        <button
          key={t}
          type="button"
          onClick={() => onChange(t)}
          className={`px-3 py-1.5 text-sm rounded border ${value === t ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'}`}
        >
          {t === 'status' ? 'New post' : 'Quote a post'}
        </button>
      ))}
    </div>
  )
}

export function defaultCondition(): OnboardingCondition {
  return { field: 'followers_count', operator: '>', value: 0 }
}

// One row of the condition editor — a numeric field renders an operator
// dropdown plus a number input; a boolean field (has_avatar/has_bio) renders
// a single Yes/No dropdown instead (operator is implicitly '=').
function ConditionRow({ condition, onChange, onRemove }: {
  condition: OnboardingCondition; onChange: (c: OnboardingCondition) => void; onRemove: () => void
}) {
  const isBoolean = isBooleanConditionField(condition.field)
  return (
    <div className="flex items-center gap-1.5">
      <select
        aria-label="Condition field"
        value={condition.field}
        onChange={(e) => {
          const field = e.target.value as ConditionField
          onChange(isBooleanConditionField(field) ? { field, operator: '=', value: 1 } : { field, operator: '>', value: 0 })
        }}
        className="px-2 py-1 text-xs border border-gray-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400"
      >
        {CONDITION_FIELDS.map((f) => <option key={f} value={f}>{CONDITION_FIELD_LABEL[f]}</option>)}
      </select>
      {isBoolean ? (
        <select
          aria-label="Condition value"
          value={condition.value}
          onChange={(e) => onChange({ ...condition, value: Number(e.target.value) })}
          className="px-2 py-1 text-xs border border-gray-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400"
        >
          <option value={1}>Yes</option>
          <option value={0}>No</option>
        </select>
      ) : (
        <>
          <select
            aria-label="Condition operator"
            value={condition.operator}
            onChange={(e) => onChange({ ...condition, operator: e.target.value as ConditionOperator })}
            className="px-2 py-1 text-xs border border-gray-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400"
          >
            {CONDITION_OPERATORS.map((op) => <option key={op} value={op}>{op}</option>)}
          </select>
          <input
            type="number"
            aria-label="Condition value"
            min={0}
            step={1}
            value={condition.value}
            onChange={(e) => onChange({ ...condition, value: Math.max(0, Math.round(Number(e.target.value))) })}
            className="w-16 px-2 py-1 border border-gray-200 rounded text-xs text-center focus:outline-none focus:ring-1 focus:ring-indigo-400"
          />
        </>
      )}
      <button type="button" onClick={onRemove} className="text-gray-400 hover:text-red-600 px-1" aria-label="Remove condition">
        ✕
      </button>
    </div>
  )
}

// Shared editor fields for both the add form and an in-place edit — only the
// surrounding save/cancel buttons differ between the two call sites. A quote
// post still has its own message and optional image (like a normal post) —
// the quote URL field just adds an embedded reference on top.
export function PostFields({
  postType, setPostType,
  template, setTemplate,
  visibility, setVisibility,
  delayValue, setDelayValue, delayUnit, setDelayUnit,
  quoteUrl, setQuoteUrl,
  imageFile, setImageFile,
  altText, setAltText,
  targetLocale, setTargetLocale,
  excludedLocalesText, setExcludedLocalesText,
  conditions, setConditions, conditionMatch, setConditionMatch,
  isDraft, setIsDraft,
  existingPost,
  onRemoveExistingImage,
  onTestSent,
}: {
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
  existingPost?: OnboardingPost
  onRemoveExistingImage?: () => void
  onTestSent?: () => void
}) {
  const imageInputId = useId()
  const localeListId = useId()
  return (
    <div className="space-y-3">
      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Type</label>
        <PostTypeToggle value={postType} onChange={setPostType} />
      </div>

      {postType === 'quote' && (
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Status URL to quote</label>
          <input
            type="url"
            value={quoteUrl}
            onChange={(e) => setQuoteUrl(e.target.value)}
            placeholder="https://your.instance/@you/1234567890"
            className="w-full px-2.5 py-1.5 border border-gray-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-indigo-400"
          />
          <p className="text-xs text-gray-400 mt-1">
            Paste the link to an existing status (e.g. your rules or welcome post) — your message below is
            posted with that status embedded as a quote. Requires the target server to run Mastodon 4.5+;
            older servers will still send your message, just without the quote attached.
          </p>
        </div>
      )}

      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Message</label>
        <textarea
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          placeholder="@{{username}} Welcome to the server!"
          rows={2}
          maxLength={MAX_TEMPLATE_LENGTH}
          className="w-full px-2.5 py-1.5 border border-gray-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-indigo-400 resize-none"
        />
        <p className="text-xs text-gray-400 mt-1">Use <code className="bg-gray-100 px-1 rounded">{'{{username}}'}</code> to mention the new user. Max {MAX_TEMPLATE_LENGTH} characters.</p>
        <MessagePreviewAndTest template={template} postType={postType} quoteUrl={quoteUrl} onTestSent={onTestSent} />
      </div>
      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Image (optional)</label>
        {existingPost?.has_media && (
          <div className="flex items-start gap-2 mb-2">
            <img
              src={`/api/onboarding/posts/${existingPost.id}/media`}
              alt={existingPost.media_alt_text ?? ''}
              className="w-20 h-20 object-cover rounded border border-gray-200"
            />
            <button
              type="button"
              onClick={onRemoveExistingImage}
              className="px-2 py-1 text-xs text-red-600 hover:bg-red-50 rounded border border-gray-200"
            >
              Remove image
            </button>
          </div>
        )}
        <input
          type="file"
          id={imageInputId}
          accept="image/jpeg,image/png,image/gif,image/webp"
          onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
          className="sr-only"
        />
        <div className="flex items-center gap-2">
          <label
            htmlFor={imageInputId}
            className="px-3 py-1.5 text-xs border border-gray-200 rounded hover:bg-gray-50 cursor-pointer"
          >
            Choose image
          </label>
          {imageFile && <p className="text-xs text-gray-500">{imageFile.name}</p>}
        </div>
        {(imageFile || existingPost?.has_media) && (
          <input
            type="text"
            value={altText}
            onChange={(e) => setAltText(e.target.value)}
            placeholder="Alt text (describe the image for screen readers)"
            maxLength={MAX_ALT_TEXT_LENGTH}
            className="w-full mt-1.5 px-2.5 py-1.5 border border-gray-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-indigo-400"
          />
        )}
      </div>

      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Visibility</label>
        <select
          value={visibility}
          onChange={(e) => setVisibility(e.target.value as Visibility)}
          className="w-full px-2.5 py-1.5 border border-gray-200 rounded text-sm bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400"
        >
          {VISIBILITIES.map((v) => (
            <option key={v} value={v}>{VISIBILITY_LABEL[v]}</option>
          ))}
        </select>
      </div>
      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Send</label>
        <DelayInput value={delayValue} unit={delayUnit} onChange={(v, u) => { setDelayValue(v); setDelayUnit(u) }} />
      </div>

      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Language (optional)</label>
        <input
          type="text"
          list={localeListId}
          value={targetLocale}
          onChange={(e) => {
            const next = e.target.value
            setTargetLocale(next)
            // A specific-language post can't also carry an exclude list from
            // when it may have been a fallback post — that combination is a
            // contradiction (see passesLanguageGate) that would silently make
            // the post unsendable, so clear it the moment a language is set.
            if (next.trim() !== '') setExcludedLocalesText('')
          }}
          placeholder="Any language"
          maxLength={MAX_LOCALE_LENGTH}
          className="w-full px-2.5 py-1.5 border border-gray-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-indigo-400"
        />
        <datalist id={localeListId}>
          {COMMON_LOCALES.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
        </datalist>
        <p className="text-xs text-gray-400 mt-1">
          Only send to accounts using this Mastodon interface language — a hard requirement, independent of
          the conditions below. Leave blank to send regardless of language.
        </p>
      </div>

      {targetLocale.trim() === '' && (
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Exclude these languages (optional)</label>
          <input
            type="text"
            value={excludedLocalesText}
            onChange={(e) => setExcludedLocalesText(e.target.value)}
            placeholder="fr, de, ja"
            maxLength={1000}
            className="w-full px-2.5 py-1.5 border border-gray-200 rounded text-sm focus:outline-none focus:ring-1 focus:ring-indigo-400"
          />
          <p className="text-xs text-gray-400 mt-1">
            Comma-separated language codes. Use this on a fallback/default post so accounts don't get both it
            and a post you've specifically targeted at one of these languages.
          </p>
        </div>
      )}

      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Conditions (optional)</label>
        <p className="text-xs text-gray-400 mb-1.5">
          Only send once the account matches these checks — re-tried every tick until they do.
        </p>
        {conditions.length > 0 && (
          <div className="space-y-1.5 mb-1.5">
            {conditions.map((c, i) => (
              <ConditionRow
                key={i}
                condition={c}
                onChange={(next) => setConditions(conditions.map((c2, i2) => i2 === i ? next : c2))}
                onRemove={() => setConditions(conditions.filter((_, i2) => i2 !== i))}
              />
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setConditions([...conditions, defaultCondition()])}
            className="px-2 py-1 text-xs border border-gray-200 rounded hover:bg-gray-50"
          >
            + Add condition
          </button>
          {conditions.length > 1 && (
            <select
              value={conditionMatch}
              onChange={(e) => setConditionMatch(e.target.value as ConditionMatch)}
              className="px-2 py-1 text-xs border border-gray-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400"
            >
              <option value="all">Match all</option>
              <option value="any">Match any</option>
            </select>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2.5 pt-2 border-t border-gray-100">
        <button
          type="button"
          aria-label="Save as draft"
          aria-pressed={isDraft}
          onClick={() => setIsDraft(!isDraft)}
          className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 ${isDraft ? 'bg-amber-500' : 'bg-gray-200'}`}
        >
          <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${isDraft ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
        </button>
        <div>
          <p className="text-sm font-medium text-gray-800">Save as draft</p>
          <p className="text-xs text-gray-500">Skip validation and keep this post from sending until you turn this off.</p>
        </div>
      </div>
    </div>
  )
}
