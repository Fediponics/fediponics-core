import { useEffect, useRef, useState } from 'react'

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to the execCommand fallback below
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

function CopyIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-4 h-4">
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
      <path d="M4.5 13.5H4A1.5 1.5 0 012.5 12V4A1.5 1.5 0 014 2.5h8A1.5 1.5 0 0113.5 4v.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path d="M4 10.5l4 4 8-9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function ErrorIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path d="M5 5l10 10M15 5L5 15" strokeLinecap="round" />
    </svg>
  )
}

// Subtle icon-only button that copies a markdown-formatted summary (see
// scanResultMarkdown.ts) to the clipboard, e.g. so an admin can paste it into
// Mastodon's account note field to document why a moderation decision was made.
export function CopyResultsButton({ getText, className }: {
  getText: () => string
  className?: string
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'error'>('idle')
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => { if (timeoutRef.current) clearTimeout(timeoutRef.current) }, [])

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation()
    const ok = await copyText(getText())
    setState(ok ? 'copied' : 'error')
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    timeoutRef.current = setTimeout(() => setState('idle'), 1500)
  }

  const title = state === 'copied' ? 'Copied!' : state === 'error' ? 'Copy failed' : 'Copy results as markdown'

  return (
    <button
      onClick={handleClick}
      title={title}
      aria-label="Copy results"
      className={className ?? 'shrink-0 p-1 rounded-md text-gray-300 hover:text-gray-600 hover:bg-gray-100 transition-colors'}
    >
      {state === 'copied' ? <CheckIcon /> : state === 'error' ? <ErrorIcon /> : <CopyIcon />}
    </button>
  )
}
