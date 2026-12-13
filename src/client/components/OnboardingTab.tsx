import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../lib/api.ts'
import { OnboardingKeySection, type OnboardingTokenInfo } from './OnboardingKeySection.tsx'
import { OnboardingSendControls } from './OnboardingSendControls.tsx'
import { MAX_POSTS_PER_INSTANCE } from '../../shared/onboarding-limits.ts'
import { PostFields, type OnboardingPost } from './OnboardingPostFields.tsx'
import { usePostFormState } from './useOnboardingPostForm.ts'
import { OnboardingPostListItem } from './OnboardingPostListItem.tsx'
import { TokenStorageNote } from './TokenStorageNote.tsx'
import { BOT_SCANNER_API_DOCS_PATH } from './BotScannerApiDocs.tsx'

export default function OnboardingTab() {
  const [posts, setPosts] = useState<OnboardingPost[]>([])
  const [loading, setLoading] = useState(true)

  const [tokenInfo, setTokenInfo] = useState<OnboardingTokenInfo & { enabled: boolean } | null>(null)
  const [enabledSaving, setEnabledSaving] = useState(false)
  const [tokenSaving, setTokenSaving] = useState(false)
  const [tokenSectionOpen, setTokenSectionOpen] = useState(false)

  // Read-only status: the shared webhook URL/secret is set up under
  // Settings (see settings/WebhookSection.tsx), not here. Without it,
  // discovery falls back to periodic reconciliation instead of instant delivery.
  const [webhookActive, setWebhookActive] = useState(false)
  useEffect(() => {
    apiFetch('/api/webhook/status')
      .then(r => r.ok ? r.json() : null)
      .then((d: { webhook_active?: boolean } | null) => { if (d) setWebhookActive(d.webhook_active ?? false) })
      .catch(() => {})
  }, [])

  const [adding, setAdding] = useState(false)
  // New posts default to public/draft; editing always loads its own values
  // from the post being edited (loadFrom) before PostFields ever renders it,
  // so these two defaults are only ever visible via the add form.
  const form = usePostFormState({ visibility: 'public', isDraft: true })

  const [editingId, setEditingId] = useState<number | null>(null)
  const editForm = usePostFormState({ visibility: 'unlisted', isDraft: false })

  const [busyId, setBusyId] = useState<number | null>(null)

  const fetchPosts = useCallback(async () => {
    const res = await apiFetch('/api/onboarding/posts')
    if (res.ok) {
      const data = await res.json() as { posts: OnboardingPost[] }
      setPosts(data.posts)
    }
    setLoading(false)
  }, [])

  const fetchTokenInfo = useCallback(async () => {
    const res = await apiFetch('/api/onboarding/config')
    if (res.ok) setTokenInfo(await res.json())
  }, [])

  useEffect(() => { fetchPosts(); fetchTokenInfo() }, [fetchPosts, fetchTokenInfo])

  const setEnabled = async (enabled: boolean) => {
    setEnabledSaving(true)
    const res = await apiFetch('/api/onboarding/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
    if (res.ok) setTokenInfo(await res.json())
    setEnabledSaving(false)
  }

  const setPreferredToken = async (tokenId: string | null) => {
    setTokenSaving(true)
    const res = await apiFetch('/api/onboarding/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token_id: tokenId }),
    })
    if (res.ok) setTokenInfo(await res.json())
    setTokenSaving(false)
  }

  // Images upload as a separate multipart request against an already-created
  // post (the server stores the bytes and re-uploads to Mastodon fresh on
  // every send, since a Mastodon media attachment can't be reused across
  // multiple statuses).
  const uploadImage = async (postId: number, file: File, altText: string): Promise<string | null> => {
    const body = new FormData()
    body.append('file', file)
    if (altText.trim()) body.append('alt_text', altText.trim())
    const res = await apiFetch(`/api/onboarding/posts/${postId}/media`, { method: 'POST', body })
    if (res.ok) return null
    const errBody = await res.json().catch(() => ({})) as { error?: string }
    return errBody.error ?? 'Failed to upload image'
  }

  const removeImage = async (postId: number) => {
    setBusyId(postId)
    await apiFetch(`/api/onboarding/posts/${postId}/media`, { method: 'DELETE' })
    await fetchPosts()
    setBusyId(null)
  }

  const resetForm = () => {
    form.reset()
    setAdding(false)
  }

  const submitAdd = async () => {
    form.setError(null)
    const validationError = form.validate()
    if (validationError) { form.setError(validationError); return }
    form.setBusy(true)
    const res = await apiFetch('/api/onboarding/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...form.buildPayload(),
        is_draft: form.isDraft,
        enabled: !form.isDraft,
      }),
    })
    if (res.ok) {
      const { post } = await res.json() as { post: OnboardingPost }
      if (form.imageFile) {
        const uploadErr = await uploadImage(post.id, form.imageFile, form.altText)
        if (uploadErr) { form.setError(uploadErr); form.setBusy(false); await fetchPosts(); return }
      }
      await fetchPosts()
      resetForm()
    } else {
      const body = await res.json().catch(() => ({})) as { error?: string }
      form.setError(body.error ?? 'Failed to add post')
    }
    form.setBusy(false)
  }

  const startEdit = (post: OnboardingPost) => {
    setEditingId(post.id)
    editForm.loadFrom(post)
  }

  const cancelEdit = () => {
    setEditingId(null)
    editForm.setError(null)
  }

  const submitEdit = async () => {
    editForm.setError(null)
    const validationError = editForm.validate()
    if (validationError) { editForm.setError(validationError); return }
    if (editingId === null) return
    editForm.setBusy(true)
    // enabled changes only alongside is_draft: checking draft forces
    // enabled off, unchecking forces it on. Editing a published post
    // without touching draft status leaves enabled untouched.
    const wasDraft = posts.find(p => p.id === editingId)?.is_draft ?? editForm.isDraft
    const enabledPatch = editForm.isDraft === wasDraft ? {} : { enabled: !editForm.isDraft }
    const res = await apiFetch(`/api/onboarding/posts/${editingId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...editForm.buildPayload(),
        is_draft: editForm.isDraft,
        ...enabledPatch,
      }),
    })
    if (res.ok) {
      if (editForm.imageFile) {
        const uploadErr = await uploadImage(editingId, editForm.imageFile, editForm.altText)
        if (uploadErr) { editForm.setError(uploadErr); editForm.setBusy(false); await fetchPosts(); return }
      } else if (posts.find(p => p.id === editingId)?.has_media) {
        // Alt-text-only change (image itself unchanged): still goes through
        // the media endpoint, which updates (or clears) the description in
        // place. Always sent, even when emptied, so clearing alt text back
        // to none doesn't require deleting and re-uploading the image.
        await apiFetch(`/api/onboarding/posts/${editingId}/media`, {
          method: 'POST',
          body: (() => { const f = new FormData(); f.append('alt_text', editForm.altText.trim()); return f })(),
        })
      }
      await fetchPosts()
      setEditingId(null)
    } else {
      const body = await res.json().catch(() => ({})) as { error?: string }
      editForm.setError(body.error ?? 'Failed to save')
    }
    editForm.setBusy(false)
  }

  const toggleEnabled = async (post: OnboardingPost) => {
    setBusyId(post.id)
    const res = await apiFetch(`/api/onboarding/posts/${post.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !post.enabled }),
    })
    if (res.ok) await fetchPosts()
    setBusyId(null)
  }

  const remove = async (post: OnboardingPost) => {
    if (!confirm('Delete this onboarding post?')) return
    setBusyId(post.id)
    const res = await apiFetch(`/api/onboarding/posts/${post.id}`, { method: 'DELETE' })
    if (res.ok) await fetchPosts()
    setBusyId(null)
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-gray-900">Onboarding</h2>
        <p className="text-sm text-gray-500 mt-1">
          Post a sequence of messages to new accounts after they join — a welcome greeting right away, a
          tips post a few days later, whatever sequence you like. Each post can be public, unlisted,
          followers-only, or sent as a direct message, can include an image, and can optionally quote one
          of your existing statuses alongside its own message. Posts can be authored and enabled here
          regardless of your own access level — whether they actually go out depends on the account
          selected below.
        </p>
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap pb-4 border-b border-gray-100">
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setEnabled(!tokenInfo?.enabled)}
              disabled={enabledSaving || !tokenInfo}
              className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 disabled:opacity-50 ${tokenInfo?.enabled ? 'bg-indigo-500' : 'bg-gray-200'}`}
            >
              <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${tokenInfo?.enabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
            </button>
            <div>
              <p className="text-sm font-medium text-gray-800">Onboarding {tokenInfo?.enabled ? 'on' : 'off'}</p>
              <p className="text-xs text-gray-500">Master switch for sending — enabled posts below only go out while this is on.</p>
              <p className="text-xs text-gray-400 mt-1">
                {webhookActive ? 'Webhook connected: new signups are picked up instantly.' : 'No webhook configured: new signups are found by periodic checks instead.'}{' '}
                Manage under <Link to="/settings" className="text-indigo-600 hover:underline">Settings</Link>.
              </p>
            </div>
          </div>
          {tokenInfo && (
            <OnboardingKeySection
              tokenInfo={tokenInfo}
              tokenSaving={tokenSaving}
              onSetPreferred={setPreferredToken}
              open={tokenSectionOpen}
              onOpenChange={setTokenSectionOpen}
            />
          )}
        </div>

        {tokenInfo && (
          <TokenStorageNote
            ephemeral={tokenInfo.instance_ephemeral}
            effect={tokenInfo.instance_ephemeral ? (
              <>
                Welcome posts aren&apos;t sent automatically: no token is kept to send them. Each call to{' '}
                <Link to={`${BOT_SCANNER_API_DOCS_PATH}#welcome-posts`} className="underline">POST /onboarding/send</Link>{' '}
                finds new sign-ups and sends what&apos;s due, from the account whose token makes the call.
                Test sends and &ldquo;Onboard now&rdquo; still use the account chosen here.
              </>
            ) : "Welcome posts are sent automatically when due, from the account chosen here, even after it signs out."}
          />
        )}

        {tokenInfo?.last_send_warning && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">
            {tokenInfo.last_send_warning}
          </div>
        )}

        {tokenInfo?.last_budget_warning && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">
            {tokenInfo.last_budget_warning}
          </div>
        )}

        {tokenInfo && (
          <OnboardingSendControls config={tokenInfo} onSaved={setTokenInfo} />
        )}

        {loading ? (
          <p className="text-sm text-gray-400">Loading…</p>
        ) : posts.length === 0 && !adding ? (
          <p className="text-sm text-gray-500">
            No onboarding posts yet. Add one to start greeting new accounts.
          </p>
        ) : (
          <div className="space-y-2">
            {posts.map((post) => (
              <OnboardingPostListItem
                key={post.id}
                post={post}
                isEditing={editingId === post.id}
                editForm={editForm}
                busyId={busyId}
                onStartEdit={startEdit}
                onSubmitEdit={submitEdit}
                onCancelEdit={cancelEdit}
                onToggleEnabled={toggleEnabled}
                onRemove={remove}
                onRemoveExistingImage={removeImage}
                onTestSent={fetchTokenInfo}
              />
            ))}
          </div>
        )}

        {adding ? (
          <div className="border border-indigo-200 bg-indigo-50/50 rounded-lg p-4">
            <PostFields
              postType={form.postType} setPostType={form.setPostType}
              template={form.template} setTemplate={form.setTemplate}
              visibility={form.visibility} setVisibility={form.setVisibility}
              delayValue={form.delayValue} setDelayValue={form.setDelayValue}
              delayUnit={form.delayUnit} setDelayUnit={form.setDelayUnit}
              quoteUrl={form.quoteUrl} setQuoteUrl={form.setQuoteUrl}
              imageFile={form.imageFile} setImageFile={form.setImageFile}
              altText={form.altText} setAltText={form.setAltText}
              targetLocale={form.targetLocale} setTargetLocale={form.setTargetLocale}
              excludedLocalesText={form.excludedLocalesText} setExcludedLocalesText={form.setExcludedLocalesText}
              conditions={form.conditions} setConditions={form.setConditions}
              conditionMatch={form.conditionMatch} setConditionMatch={form.setConditionMatch}
              isDraft={form.isDraft} setIsDraft={form.setIsDraft}
              onTestSent={fetchTokenInfo}
            />
            {form.error && <p className="text-xs text-red-600 mt-2">{form.error}</p>}
            <div className="flex gap-2 mt-3">
              <button
                onClick={() => submitAdd()}
                disabled={form.busy}
                className="px-4 py-1.5 bg-indigo-600 text-white text-sm rounded hover:bg-indigo-700 disabled:opacity-50"
              >
                {form.busy ? (form.isDraft ? 'Saving…' : 'Adding…') : form.isDraft ? 'Save draft' : 'Add post'}
              </button>
              <button
                onClick={resetForm}
                disabled={form.busy}
                className="px-4 py-1.5 border border-gray-200 text-sm rounded hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : posts.length >= MAX_POSTS_PER_INSTANCE ? (
          <p className="text-xs text-gray-400">You've reached the limit of {MAX_POSTS_PER_INSTANCE} onboarding posts.</p>
        ) : (
          <button
            onClick={() => setAdding(true)}
            className="px-3 py-1.5 text-sm border border-gray-200 rounded hover:bg-gray-50"
          >
            + Add onboarding post
          </button>
        )}
      </div>
    </div>
  )
}
