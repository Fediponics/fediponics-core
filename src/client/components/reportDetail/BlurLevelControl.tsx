import { useEffect, useState } from 'react'

const STORAGE_KEY = 'report.blurLevel'
const DEFAULT_LEVEL = 10
const MAX_LEVEL = 20

// A missing or bad stored value falls back to the default, so images stay blurred.
export function parseBlurLevel(stored: string | null): number {
  const n = stored ? parseInt(stored, 10) : NaN
  return Number.isNaN(n) ? DEFAULT_LEVEL : Math.min(MAX_LEVEL, Math.max(0, n))
}

export function usePageBlurLevel() {
  const [level, setLevel] = useState(() => {
    try {
      return parseBlurLevel(localStorage.getItem(STORAGE_KEY))
    } catch {
      return DEFAULT_LEVEL
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, level.toString())
    } catch {
      /* ignore */
    }
  }, [level])

  return [level, setLevel] as const
}

export default function BlurLevelControl({ value, onChange }: { value: number; onChange: (level: number) => void }) {
  return (
    <div className="mb-4 bg-white border border-gray-200 rounded-lg p-4">
      <div className="flex items-center gap-3">
        <label className="text-sm font-medium text-gray-700 min-w-fit">Blur Level:</label>
        <input
          type="range"
          min="0"
          max={MAX_LEVEL}
          value={value}
          onChange={(e) => onChange(parseInt(e.target.value, 10))}
          className="flex-1 h-2 rounded cursor-pointer"
        />
        <span className="text-sm text-gray-600 min-w-fit">{value}px</span>
      </div>
    </div>
  )
}
