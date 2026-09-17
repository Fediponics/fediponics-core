import { ReactNode } from 'react'
import { contrastTextColor } from '../lib/instanceColors.ts'

interface InstanceChromeProps {
  active: boolean
  color: string | null
  host: string | null
  children: ReactNode
}

export default function InstanceChrome({ active, color, host, children }: InstanceChromeProps) {
  const chrome = active && color && host ? { bg: color, fg: contrastTextColor(color), host } : null
  return (
    <div
      className={`relative bg-white rounded-xl shadow-xs ${chrome ? 'border-4' : ''}`}
      style={chrome ? { borderColor: chrome.bg } : undefined}
    >
      {chrome && (
        <div className="mb-4">
          <span
            className="inline-block pl-4 pr-5 pt-1 pb-2 rounded-lg rounded-tr-none rounded-bl-none text-base font-semibold max-w-full truncate align-middle"
            style={{ backgroundColor: chrome.bg, color: chrome.fg }}
          >
            {chrome.host}
          </span>
        </div>
      )}
      <div className={`p-3 sm:p-6 ${chrome ? 'pt-0' : ''}`}>
        {children}
      </div>
    </div>
  )
}
