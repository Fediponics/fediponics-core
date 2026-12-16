import { DelayBadge, ConditionsBadge, LanguageBadge } from '../lib/onboardingBadges.tsx'
import { PostFields, type OnboardingPost } from './OnboardingPostFields.tsx'
import type { PostFormState } from './useOnboardingPostForm.ts'

interface Props {
  post: OnboardingPost
  isEditing: boolean
  editForm: PostFormState
  busyId: number | null
  onStartEdit: (post: OnboardingPost) => void
  onSubmitEdit: () => void
  onCancelEdit: () => void
  onToggleEnabled: (post: OnboardingPost) => void
  onRemove: (post: OnboardingPost) => void
  onRemoveExistingImage: (postId: number) => void
  onTestSent?: () => void
}

// A single onboarding post: either the in-place edit form, or the read-only
// view with its status badges, media preview, and edit/delete controls.
export function OnboardingPostListItem({
  post, isEditing, editForm, busyId,
  onStartEdit, onSubmitEdit, onCancelEdit, onToggleEnabled, onRemove, onRemoveExistingImage, onTestSent,
}: Props) {
  return (
    <div className="border border-gray-200 rounded-lg p-3">
      {isEditing ? (
        <div className="space-y-2">
          <PostFields
            postType={editForm.postType} setPostType={editForm.setPostType}
            template={editForm.template} setTemplate={editForm.setTemplate}
            visibility={editForm.visibility} setVisibility={editForm.setVisibility}
            delayValue={editForm.delayValue} setDelayValue={editForm.setDelayValue}
            delayUnit={editForm.delayUnit} setDelayUnit={editForm.setDelayUnit}
            quoteUrl={editForm.quoteUrl} setQuoteUrl={editForm.setQuoteUrl}
            imageFile={editForm.imageFile} setImageFile={editForm.setImageFile}
            altText={editForm.altText} setAltText={editForm.setAltText}
            targetLocale={editForm.targetLocale} setTargetLocale={editForm.setTargetLocale}
            excludedLocalesText={editForm.excludedLocalesText} setExcludedLocalesText={editForm.setExcludedLocalesText}
            conditions={editForm.conditions} setConditions={editForm.setConditions}
            conditionMatch={editForm.conditionMatch} setConditionMatch={editForm.setConditionMatch}
            isDraft={editForm.isDraft} setIsDraft={editForm.setIsDraft}
            existingPost={post}
            onRemoveExistingImage={() => onRemoveExistingImage(post.id)}
            onTestSent={onTestSent}
          />
          {editForm.error && <p className="text-xs text-red-600">{editForm.error}</p>}
          <div className="flex gap-2 pt-1">
            <button
              onClick={() => onSubmitEdit()}
              disabled={editForm.busy}
              className="px-3 py-1.5 bg-indigo-600 text-white text-xs rounded hover:bg-indigo-700 disabled:opacity-50"
            >
              {editForm.busy ? 'Saving…' : editForm.isDraft ? 'Save draft' : post.is_draft ? 'Publish' : 'Save'}
            </button>
            <button
              onClick={onCancelEdit}
              disabled={editForm.busy}
              className="px-3 py-1.5 border border-gray-200 text-xs rounded hover:bg-gray-50 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-3">
          <button
            onClick={() => onToggleEnabled(post)}
            disabled={busyId === post.id || post.is_draft}
            title={post.is_draft ? 'Edit and publish the draft to enable sending' : undefined}
            className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 mt-0.5 disabled:opacity-50 ${post.enabled ? 'bg-indigo-500' : 'bg-gray-200'}`}
          >
            <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${post.enabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
          </button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <DelayBadge minutes={post.delay_minutes} />
              <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">{post.visibility}</span>
              {post.post_type === 'quote' && <span className="text-xs px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600">🔁 quote</span>}
              <LanguageBadge targetLocale={post.target_locale} excludedLocales={post.excluded_locales} />
              <ConditionsBadge conditions={post.conditions} match={post.condition_match} />
              {post.is_draft && <span className="text-xs px-1.5 py-0.5 rounded bg-amber-50 text-amber-700">Draft</span>}
              {!post.enabled && !post.is_draft && <span className="text-xs text-gray-400">disabled</span>}
            </div>
            <div className="flex items-start gap-2 mt-1">
              {post.has_media && (
                <div className="shrink-0 flex flex-col items-center gap-0.5 w-12">
                  <img
                    src={`/api/onboarding/posts/${post.id}/media`}
                    alt={post.media_alt_text ?? ''}
                    className="w-12 h-12 object-cover rounded border border-gray-200"
                  />
                  {post.media_alt_text ? (
                    <span className="text-[10px] leading-tight text-gray-400 max-w-full truncate" title={post.media_alt_text}>
                      {post.media_alt_text}
                    </span>
                  ) : (
                    <span
                      className="text-[10px] leading-tight text-amber-600 font-medium"
                      title="No alt text set — add one so screen readers can describe this image"
                    >
                      ⚠️ no alt
                    </span>
                  )}
                </div>
              )}
              <p className="text-sm text-gray-800 whitespace-pre-wrap break-words">{post.template}</p>
            </div>
            {post.post_type === 'quote' && (
              <p className="text-xs mt-1 break-all">
                <a href={post.quote_status_url ?? undefined} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">
                  {post.quote_status_url}
                </a>
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1 items-end shrink-0">
            <button
              onClick={() => onStartEdit(post)}
              className="px-2 py-0.5 text-xs border border-gray-200 rounded hover:bg-gray-50"
            >
              Edit
            </button>
            <button
              onClick={() => onRemove(post)}
              disabled={busyId === post.id}
              className="px-2 py-0.5 text-xs text-red-600 hover:bg-red-50 rounded disabled:opacity-50"
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
