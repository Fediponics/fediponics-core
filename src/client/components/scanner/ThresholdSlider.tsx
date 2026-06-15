import { useRef } from 'react'

// Values 0-40 get SPLIT_PCT of the track; 40-100 get the rest.
const SPLIT_VALUE = 40
const SPLIT_PCT = 0.12
const toTrackPct = (v: number) =>
  v <= SPLIT_VALUE
    ? (v / SPLIT_VALUE) * SPLIT_PCT
    : SPLIT_PCT + ((v - SPLIT_VALUE) / (100 - SPLIT_VALUE)) * (1 - SPLIT_PCT)
const fromTrackPct = (p: number) =>
  p <= SPLIT_PCT
    ? Math.round((p / SPLIT_PCT) * SPLIT_VALUE)
    : Math.round(SPLIT_VALUE + ((p - SPLIT_PCT) / (1 - SPLIT_PCT)) * (100 - SPLIT_VALUE))

export function ThresholdSlider({
  silenceThreshold, setSilenceThreshold, silenceEnabled,
  freezeThreshold, setFreezeThreshold, freezeEnabled,
  suspendThreshold, setSuspendThreshold, suspendEnabled,
}: {
  silenceThreshold: number; setSilenceThreshold: (v: number) => void; silenceEnabled: boolean
  freezeThreshold: number; setFreezeThreshold: (v: number) => void; freezeEnabled: boolean
  suspendThreshold: number; setSuspendThreshold: (v: number) => void; suspendEnabled: boolean
}) {
  const trackRef = useRef<HTMLDivElement>(null)

  const allHandles = [
    { id: 'silence', value: silenceThreshold, enabled: silenceEnabled, color: '#fb923c' },
    { id: 'freeze', value: freezeThreshold, enabled: freezeEnabled, color: '#eab308' },
    { id: 'suspend', value: suspendThreshold, enabled: suspendEnabled, color: '#ef4444' },
  ]
  const enabledHandles = allHandles.filter((h) => h.enabled)

  const setters: Record<string, (v: number) => void> = {
    silence: setSilenceThreshold,
    freeze: setFreezeThreshold,
    suspend: setSuspendThreshold,
  }

  const getVal = (clientX: number) => {
    if (!trackRef.current) return 0
    const rect = trackRef.current.getBoundingClientRect()
    return fromTrackPct(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)))
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>, _id: string) => {
    e.preventDefault()
    ;(e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>, id: string) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const newVal = getVal(e.clientX)
    const idx = enabledHandles.findIndex((h) => h.id === id)
    const lo = idx > 0 ? enabledHandles[idx - 1].value + 1 : 0
    const hi = idx < enabledHandles.length - 1 ? enabledHandles[idx + 1].value - 1 : 100
    setters[id](Math.max(lo, Math.min(hi, newVal)))
  }

  const ZONE_LABELS: Record<string, string> = { silence: 'Silence', freeze: 'Freeze', suspend: 'Suspend' }
  const ZONE_COLORS: Record<string, string> = { silence: '#fb923c', freeze: '#eab308', suspend: '#ef4444' }

  type Segment = { screenLeft: number; screenWidth: number; color: string; alpha: number }
  type Zone = { screenWidth: number; label: string; color: string; range: string }

  const segments: Segment[] = []
  const zones: Zone[] = []

  const toScreen = (v: number) => toTrackPct(v) * 100
  const screenW = (lo: number, hi: number) => toScreen(hi) - toScreen(lo)

  if (enabledHandles.length === 0) {
    segments.push({ screenLeft: 0, screenWidth: 100, color: '#d1fae5', alpha: 1 })
    zones.push({ screenWidth: 100, label: 'No action', color: '#16a34a', range: '0–100' })
  } else {
    segments.push({ screenLeft: 0, screenWidth: toScreen(enabledHandles[0].value), color: '#d1fae5', alpha: 1 })
    zones.push({ screenWidth: toScreen(enabledHandles[0].value), label: 'No action', color: '#16a34a', range: `0–${enabledHandles[0].value - 1}` })
    for (let i = 0; i < enabledHandles.length - 1; i++) {
      const sl = toScreen(enabledHandles[i].value)
      const sw = screenW(enabledHandles[i].value, enabledHandles[i + 1].value)
      segments.push({ screenLeft: sl, screenWidth: sw, color: enabledHandles[i].color, alpha: 0.35 })
      zones.push({ screenWidth: sw, label: ZONE_LABELS[enabledHandles[i].id], color: ZONE_COLORS[enabledHandles[i].id], range: `${enabledHandles[i].value}–${enabledHandles[i + 1].value - 1}` })
    }
    const last = enabledHandles[enabledHandles.length - 1]
    const sl = toScreen(last.value)
    segments.push({ screenLeft: sl, screenWidth: 100 - sl, color: last.color, alpha: 0.55 })
    zones.push({ screenWidth: 100 - sl, label: ZONE_LABELS[last.id], color: ZONE_COLORS[last.id], range: `${last.value}–100` })
  }

  return (
    <div className="py-1">
      <div className="flex text-[10px] leading-tight mb-1 mx-10">
        {zones.map((z, i) => (
          <div
            key={i}
            className="flex flex-col items-center overflow-hidden px-0.5"
            style={{ width: `${z.screenWidth}%`, minWidth: 0 }}
          >
            <span className="font-semibold truncate w-full text-center" style={{ color: z.color }}>{z.label}</span>
            <span className="text-gray-400 truncate w-full text-center">{z.range}</span>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-lg font-bold w-8 text-center flex-shrink-0 select-none" style={{ color: zones[0].color }}>0</span>
        <div ref={trackRef} className="relative h-8 flex items-center select-none flex-1">
          <div className="absolute inset-x-0 h-2 rounded-full overflow-hidden bg-gray-100">
            {segments.map((seg, i) => (
              <div
                key={i}
                className="absolute inset-y-0"
                style={{ left: `${seg.screenLeft}%`, width: `${seg.screenWidth}%`, backgroundColor: seg.color, opacity: seg.alpha }}
              />
            ))}
          </div>
          {enabledHandles.map((h) => (
            <div
              key={h.id}
              className="absolute w-5 h-5 rounded-full border-2 border-white shadow-md z-10 cursor-grab active:cursor-grabbing touch-none"
              style={{ left: `${toScreen(h.value)}%`, top: '50%', transform: 'translate(-50%, -50%)', backgroundColor: h.color }}
              onPointerDown={(e) => onPointerDown(e, h.id)}
              onPointerMove={(e) => onPointerMove(e, h.id)}
            />
          ))}
        </div>
        <span className="text-lg font-bold w-10 text-center flex-shrink-0 select-none" style={{ color: zones[zones.length - 1].color }}>100</span>
      </div>
      <div className="relative h-7 mx-10">
        {enabledHandles.map((h) => (
          <div
            key={h.id}
            className="absolute flex flex-col items-center pointer-events-none"
            style={{ left: `${toScreen(h.value)}%`, transform: 'translateX(-50%)' }}
          >
            <span className="text-xs font-bold leading-none" style={{ color: h.color }}>{h.value}</span>
            <span className="text-[10px] text-gray-400 whitespace-nowrap leading-tight capitalize">{h.id}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
