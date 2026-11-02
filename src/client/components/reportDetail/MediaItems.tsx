import { useEffect, useRef, useState } from 'react'
import type { MediaAttachment, ImageSettings } from './types.ts'
import { safeHref } from '../../lib/sanitize.ts'

export function getScaledBlur(baseBlur: number, sizeScale: number): number {
  return Math.round(baseBlur * sizeScale * 10) / 10
}

export function ImageMediaItem({ m, pageBlurLevel, imageSettings, toggleImageSetting }: {
  m: MediaAttachment
  pageBlurLevel: number
  imageSettings: Record<string, ImageSettings>
  toggleImageSetting: (imageId: string, setting: 'grayscale') => void
}) {
  const settings = imageSettings[m.id] ?? { grayscale: true }
  const [blurHovered, setBlurHovered] = useState(false)

  return (
    <div className="relative inline-block group">
      <a href={safeHref(m.url)} target="_blank" rel="noreferrer">
        <img
          src={m.preview_url}
          alt={m.description ?? ''}
          className="max-h-48 rounded-lg object-cover border border-gray-200 transition-all block"
          style={{
            filter: `${settings.grayscale ? 'grayscale(1)' : 'grayscale(0)'} blur(${getScaledBlur(blurHovered ? 0 : pageBlurLevel, 1.0)}px)`,
          }}
        />
      </a>
      <div className="absolute top-1 right-1 flex gap-1 bg-black/70 rounded-lg p-2">
        <button
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            toggleImageSetting(m.id, 'grayscale')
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
  )
}

// Muted-by-default playback state, shared by the report list and detail views.
function useVideoPlayer() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [volume, setVolume] = useState(0)
  const [isMuted, setIsMuted] = useState(true)
  const [isPlaying, setIsPlaying] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    video.muted = true
    video.volume = 0

    const handlePlay = () => setIsPlaying(true)
    const handlePause = () => setIsPlaying(false)

    video.addEventListener('play', handlePlay)
    video.addEventListener('pause', handlePause)

    return () => {
      video.removeEventListener('play', handlePlay)
      video.removeEventListener('pause', handlePause)
    }
  }, [])

  const togglePlay = () => {
    if (videoRef.current) {
      if (videoRef.current.paused) {
        videoRef.current.play()
      } else {
        videoRef.current.pause()
      }
    }
  }

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const vol = parseFloat(e.target.value)
    setVolume(vol)
    if (videoRef.current) {
      videoRef.current.volume = vol
      if (vol > 0 && isMuted) {
        videoRef.current.muted = false
        setIsMuted(false)
      }
    }
  }

  const toggleMute = () => {
    if (videoRef.current) {
      const newMuted = !isMuted
      videoRef.current.muted = newMuted
      setIsMuted(newMuted)
    }
  }

  const controls = (
    <>
      <button
        onClick={togglePlay}
        className="px-3 py-1.5 text-xs rounded font-medium bg-gray-600 text-white hover:bg-gray-700 transition-colors"
      >
        {isPlaying ? '⏸ Pause' : '▶ Play'}
      </button>
      <button
        onClick={toggleMute}
        className="px-2 py-1.5 text-xs rounded font-medium bg-gray-600 text-white hover:bg-gray-700 transition-colors"
      >
        {isMuted ? '🔇' : '🔊'}
      </button>
      <input
        type="range"
        min="0"
        max="1"
        step="0.1"
        value={volume}
        onChange={handleVolumeChange}
        className="flex-1 max-w-xs"
      />
    </>
  )

  return { videoRef, controls }
}

// The report list's small, unfiltered preview.
export function CompactVideoMediaItem({ m }: { m: MediaAttachment }) {
  const { videoRef, controls } = useVideoPlayer()
  return (
    <div className="mt-2">
      <video
        ref={videoRef}
        src={m.url}
        className="max-w-96 max-h-40 rounded-lg border border-gray-200 bg-black"
      />
      <div className="flex items-center gap-3 mt-2 bg-gray-100 p-2 rounded-lg">{controls}</div>
    </div>
  )
}

export function VideoMediaItem({ m, pageBlurLevel, imageSettings, toggleImageSetting }: {
  m: MediaAttachment
  pageBlurLevel: number
  imageSettings: Record<string, ImageSettings>
  toggleImageSetting: (imageId: string, setting: 'grayscale') => void
}) {
  const { videoRef, controls } = useVideoPlayer()
  const [blurToggled, setBlurToggled] = useState(false)
  const settings = imageSettings[m.id] ?? { grayscale: true }

  return (
    <div key={m.id} className="max-w-md">
      <div
        style={{
          filter: `${settings.grayscale ? 'grayscale(1)' : 'grayscale(0)'} blur(${getScaledBlur(blurToggled ? 0 : pageBlurLevel, 2.0)}px)`,
        }}
        className="transition-all"
      >
        <video
          ref={videoRef}
          className="w-full rounded-lg border border-gray-200 bg-black block"
          poster={m.preview_url}
        >
          <source src={m.url} />
          Your browser does not support the video tag.
        </video>
      </div>
      <div className="flex items-center gap-2 mt-2 bg-gray-100 p-2 rounded-lg flex-wrap">
        {controls}
        <button
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            toggleImageSetting(m.id, 'grayscale')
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
        <button
          onClick={() => setBlurToggled(!blurToggled)}
          className={`px-2 py-1 text-xs rounded font-medium transition-colors ${
            blurToggled
              ? 'bg-indigo-600 text-white hover:bg-indigo-700'
              : 'bg-gray-600 text-white hover:bg-gray-700'
          }`}
          title={blurToggled ? 'Click to blur' : 'Click to unblur'}
        >
          {blurToggled ? 'Unblur' : 'Blur'}
        </button>
      </div>
    </div>
  )
}
