import { safeHref } from '../../lib/sanitize.ts'
import { formatDateTime } from '../../lib/formatDate.ts'
import type { AdminReport, ImageSettings, MediaAttachment, Status } from './types.ts'
import { ImageMediaItem, VideoMediaItem } from './MediaItems.tsx'
import { reportHasPosts } from './reportData.ts'

export type ExpandedPosts = Status[] | 'loading' | 'error' | undefined

interface MediaProps {
  pageBlurLevel: number
  imageSettings: Record<string, ImageSettings>
  toggleImageSetting: (imageId: string, setting: 'grayscale') => void
}

export default function ReportedPostsSection({ report, posts, sanitizedContents, onToggle, ...media }: MediaProps & {
  report: AdminReport
  posts: ExpandedPosts
  sanitizedContents: string[]
  onToggle: () => void
}) {
  if (!reportHasPosts(report)) {
    return (
      <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-6">
        <p className="text-sm text-yellow-800">
          <strong>No reported posts found.</strong> The API returned no status IDs for this report.
          {report.status_ids === null ? ' The field may not be available from your Mastodon instance version.' : ' The report may not have any posts attached.'}
        </p>
        <p className="text-xs text-yellow-700 mt-2">
          If you can see posts in the Mastodon admin UI, this may be a compatibility issue with this instance's API version.
        </p>
      </div>
    )
  }

  const postCount = (report.statuses?.length ?? 0) || (report.status_ids?.length ?? 0)
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-6">
      <button
        onClick={onToggle}
        className="px-4 py-2 text-sm rounded-lg font-medium bg-gray-100 text-gray-700 hover:bg-gray-200 mb-3"
      >
        {Array.isArray(posts)
          ? 'Hide posts'
          : `Show ${postCount} reported post${postCount !== 1 ? 's' : ''}`}
      </button>

      {posts === 'loading' && (
        <div className="text-sm text-gray-400">Loading posts…</div>
      )}
      {posts === 'error' && (
        <div className="text-sm text-red-500">Failed to load posts.</div>
      )}
      {Array.isArray(posts) && (
        <div className="space-y-3">
          {posts.map((status, i) => (
            <ReportedPost key={status.id} status={status} html={sanitizedContents[i] ?? ''} {...media} />
          ))}
        </div>
      )}
    </div>
  )
}

function ReportedPost({ status, html, ...media }: MediaProps & { status: Status; html: string }) {
  return (
    <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
      {status.spoiler_text && (
        <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 mb-3">
          <p className="text-xs font-bold text-yellow-800 mb-1">⚠️ CONTENT WARNING</p>
          <p className="text-sm text-yellow-900">{status.spoiler_text}</p>
        </div>
      )}
      <div
        className="text-sm text-gray-800 mb-3 [&_a]:text-indigo-600 [&_a]:underline [&_p]:mb-1 last:[&_p]:mb-0"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {status.media_attachments.length > 0 && (
        <div className="flex flex-wrap gap-3 mb-3">
          {status.media_attachments.map((m) => <Attachment key={m.id} m={m} {...media} />)}
        </div>
      )}
      <p className="text-xs text-gray-400">
        <a href={safeHref(status.url)} target="_blank" rel="noreferrer" className="hover:underline">
          {formatDateTime(new Date(status.created_at))}
        </a>
      </p>
    </div>
  )
}

function Attachment({ m, ...media }: MediaProps & { m: MediaAttachment }) {
  if (m.type === 'image' || m.type === 'gifv') return <ImageMediaItem m={m} {...media} />
  if (m.type === 'video') return <VideoMediaItem m={m} {...media} />
  if (m.type === 'audio') {
    return (
      <div className="w-full max-w-md">
        <audio
          controls
          className="w-full rounded-lg border border-gray-200"
        >
          <source src={m.url} />
          Your browser does not support the audio tag.
        </audio>
      </div>
    )
  }
  return (
    <a href={safeHref(m.url)} target="_blank" rel="noreferrer"
      className="text-sm text-indigo-600 underline">
      [{m.type} attachment]
    </a>
  )
}
