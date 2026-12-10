import { useRef } from 'react'
import { toTrackPct, fromTrackPct } from './ThresholdSlider.tsx'
import { ZoneLabels } from './ZoneLabels.tsx'

const REJECT_COLOR = '#8b5cf6'
const APPROVE_COLOR = '#10b981'

type Zone = { id: string; label: string; color: string; fill: string; alpha: number; from: number; to: number }

// Slider line for accounts awaiting approval: approve at or below one score,
// reject at or above another, and leave everything between for a moderator.
// Either end may be off; approve always stays below reject.
export function PendingRejectSlider({
  rejectEnabled, rejectThreshold, setRejectThreshold,
  approveEnabled, approveThreshold, setApproveThreshold,
}: {
  rejectEnabled: boolean; rejectThreshold: number; setRejectThreshold: (v: number) => void
  approveEnabled: boolean; approveThreshold: number; setApproveThreshold: (v: number) => void
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const pct = (v: number) => toTrackPct(Math.min(v, 100)) * 100
  const noneFrom = approveEnabled ? approveThreshold + 1 : 0
  const noneTo = rejectEnabled ? rejectThreshold : 101
  const zones: Zone[] = [
    ...(approveEnabled ? [{ id: 'approve', label: 'Approve', color: '#059669', fill: APPROVE_COLOR, alpha: 0.45, from: 0, to: approveThreshold + 1 }] : []),
    { id: 'none', label: 'No action', color: '#6b7280', fill: '#e5e7eb', alpha: 1, from: noneFrom, to: noneTo },
    ...(rejectEnabled ? [{ id: 'reject', label: 'Reject', color: REJECT_COLOR, fill: REJECT_COLOR, alpha: 0.55, from: rejectThreshold, to: 101 }] : []),
  ].filter(z => z.to > z.from)

  const handles = [
    ...(approveEnabled ? [{ id: 'approve', label: 'approve', value: approveThreshold, color: APPROVE_COLOR }] : []),
    ...(rejectEnabled ? [{ id: 'reject', label: 'reject', value: rejectThreshold, color: REJECT_COLOR }] : []),
  ]

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>, id: string) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !trackRef.current) return
    const rect = trackRef.current.getBoundingClientRect()
    const v = fromTrackPct(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)))
    if (id === 'approve') setApproveThreshold(Math.min(rejectEnabled ? rejectThreshold - 1 : 99, Math.max(0, v)))
    else setRejectThreshold(Math.max(approveEnabled ? approveThreshold + 1 : 1, Math.min(100, v)))
  }

  return (
    <div className="py-1">
      <ZoneLabels zones={zones.map(z => ({
        key: z.id, label: z.label, color: z.color, range: `${z.from}–${Math.min(z.to - 1, 100)}`,
        left: pct(z.from), width: pct(z.to) - pct(z.from),
      }))} />
      <div className="flex items-center gap-2">
        <span className={`text-lg font-bold w-8 text-center shrink-0 select-none ${approveEnabled ? 'text-emerald-600' : 'text-gray-500'}`}>0</span>
        <div ref={trackRef} className="relative h-8 flex items-center select-none flex-1">
          <div className="absolute inset-x-0 h-2 rounded-full overflow-hidden bg-gray-100">
            {zones.map(z => (
              <div
                key={z.id}
                className="absolute inset-y-0"
                style={{ left: `${pct(z.from)}%`, width: `${pct(z.to) - pct(z.from)}%`, backgroundColor: z.fill, opacity: z.alpha }}
              />
            ))}
          </div>
          {handles.map(h => (
            <div
              key={h.id}
              aria-label={`${h.label} threshold`}
              className="absolute w-5 h-5 rounded-full border-2 border-white shadow-md z-10 cursor-grab active:cursor-grabbing touch-none"
              style={{ left: `${pct(h.value)}%`, top: '50%', transform: 'translate(-50%, -50%)', backgroundColor: h.color }}
              onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) }}
              onPointerMove={e => onPointerMove(e, h.id)}
            />
          ))}
        </div>
        <span className={`text-lg font-bold w-10 text-center shrink-0 select-none ${rejectEnabled ? 'text-violet-600' : 'text-gray-500'}`}>100</span>
      </div>
      <div className="relative h-7 mx-10">
        {handles.map(h => (
          <div key={h.id} className="absolute flex flex-col items-center pointer-events-none" style={{ left: `${pct(h.value)}%`, transform: 'translateX(-50%)' }}>
            <span className="text-xs font-bold leading-none" style={{ color: h.color }}>{h.value}</span>
            <span className="text-[10px] text-gray-400 whitespace-nowrap leading-tight">{h.label}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
