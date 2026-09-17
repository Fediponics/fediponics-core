import { useMemo, useState } from 'react'
import type { AccountDetail, ImageSettings } from './types.ts'
import { getScaledBlur } from './MediaItems.tsx'
import { formatDate, formatDateTime } from '../../lib/formatDate.ts'
import { sanitizeHtml, hasRenderableContent } from '../../lib/sanitize.ts'

export default function AccountInfoSection({
  label,
  account,
  imageSettings,
  toggleImageSetting,
  pageBlurLevel,
}: {
  label: string
  account: AccountDetail
  imageSettings: Record<string, ImageSettings>
  toggleImageSetting: (id: string, setting: 'grayscale') => void
  pageBlurLevel: number
}) {
  const avatarId = `avatar-${account.id}`
  const settings = imageSettings[avatarId] ?? { grayscale: true }
  const [blurHovered, setBlurHovered] = useState(false)
  const sanitizedNote = useMemo(() => sanitizeHtml(account.account.note ?? ''), [account.account.note])

  return (
    <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
      <h3 className="text-sm font-semibold text-gray-900 mb-3">{label}</h3>

      <div className="flex gap-4 mb-4">
        <div className="relative inline-block group">
          <img
            src={account.account.avatar_static || account.account.avatar}
            alt=""
            className="w-24 h-24 rounded-full bg-gray-200 transition-all block"
            style={{
              filter: `${settings.grayscale ? 'grayscale(1)' : 'grayscale(0)'} blur(${getScaledBlur(blurHovered ? 0 : pageBlurLevel, 0.5)}px)`,
            }}
          />
          <div className="absolute bottom-0 right-0 flex gap-1 bg-black/70 rounded-lg p-2 opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                toggleImageSetting(avatarId, 'grayscale')
              }}
              className={`px-2 py-1 text-xs rounded font-medium transition-colors ${
                settings.grayscale
                  ? 'bg-gray-600 text-white hover:bg-gray-700'
                  : 'bg-indigo-600 text-white hover:bg-indigo-700'
              }`}
              title={settings.grayscale ? 'Click to show color' : 'Click to grayscale'}
            >
              {settings.grayscale ? 'B&W' : 'Color'}
            </button>
            <div
              onMouseEnter={() => setBlurHovered(true)}
              onMouseLeave={() => setBlurHovered(false)}
              className="px-2 py-1 text-xs rounded font-medium bg-gray-600 text-white cursor-pointer hover:bg-gray-700 transition-colors"
              title="Hover to unblur"
            >
              Blur
            </div>
          </div>
        </div>
        <div className="flex-1 flex flex-col justify-center">
          <p className="font-medium text-gray-900">{account.account.display_name || account.username}</p>
          <p className="text-xs text-gray-500">
            @{account.username}{account.domain ? `@${account.domain}` : ''}
          </p>
          {sanitizedNote && hasRenderableContent(sanitizedNote) && (
            <div
              className="text-xs text-gray-600 mt-1 [&_a]:text-indigo-600 [&_a]:underline [&_p]:mb-1"
              dangerouslySetInnerHTML={{ __html: sanitizedNote }}
            />
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs mb-4">
        <div className="bg-white rounded p-2 border border-gray-200">
          <p className="text-gray-500 font-medium">Followers</p>
          <p className="text-lg font-bold text-gray-900">{account.account.followers_count.toLocaleString()}</p>
        </div>
        <div className="bg-white rounded p-2 border border-gray-200">
          <p className="text-gray-500 font-medium">Following</p>
          <p className="text-lg font-bold text-gray-900">{account.account.following_count.toLocaleString()}</p>
        </div>
        <div className="bg-white rounded p-2 border border-gray-200">
          <p className="text-gray-500 font-medium">Posts</p>
          <p className="text-lg font-bold text-gray-900">{account.account.statuses_count.toLocaleString()}</p>
        </div>
        <div className="bg-white rounded p-2 border border-gray-200">
          <p className="text-gray-500 font-medium">Joined</p>
          <p className="text-lg font-bold text-gray-900">{formatDate(new Date(account.created_at))}</p>
        </div>
      </div>

      <div className="space-y-2 text-xs">
        {account.account.locked && (
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 bg-blue-500 rounded-full"></span>
            <span className="text-gray-700">Account is locked</span>
          </div>
        )}
        {account.account.bot && (
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 bg-purple-500 rounded-full"></span>
            <span className="text-gray-700">Bot account</span>
          </div>
        )}
        {account.suspended && (
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 bg-red-500 rounded-full"></span>
            <span className="text-gray-700 font-medium">Account suspended</span>
          </div>
        )}
        {account.silenced && (
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 bg-orange-500 rounded-full"></span>
            <span className="text-gray-700 font-medium">Account silenced</span>
          </div>
        )}
        {account.disabled && (
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 bg-yellow-500 rounded-full"></span>
            <span className="text-gray-700">Account disabled</span>
          </div>
        )}
        {account.account.last_status_at && (
          <p className="text-gray-600">
            Last active: {formatDateTime(new Date(account.account.last_status_at))}
          </p>
        )}
      </div>

      {account.role && (
        <div className="mt-3 pt-3 border-t border-gray-200">
          <span
            className="inline-block px-2.5 py-1 rounded text-xs font-medium text-white"
            style={{ backgroundColor: account.role.color || '#666' }}
          >
            {account.role.name}
          </span>
        </div>
      )}
    </div>
  )
}
