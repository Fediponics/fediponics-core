// Core's version has no background photos (self-hosted shouldn't depend on
// Fediponics' CDN for decorative imagery) — a solid backdrop keeps the white
// wordmark legible. The wordmark itself is bundled from ../assets rather
// than the CDN so self-hosted builds never hit images.fediponics.com. The
// SaaS override at src/saas/client/components/FediponicsWordmark.tsx
// restores the photo rotation for the marketing site and hosted-product
// login.
import wordmarkSrc from '../assets/fediponics_wordmark_white.png'

interface FediponicsWordmarkProps {
  className?: string
}

export default function FediponicsWordmark({ className }: FediponicsWordmarkProps) {
  return (
    <span className={`relative inline-block aspect-[5/1] overflow-hidden bg-emerald-700 ${className ?? ''}`}>
      <img
        src={wordmarkSrc}
        alt="Fediponics"
        className="relative h-full w-full object-contain drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)]"
      />
    </span>
  )
}
