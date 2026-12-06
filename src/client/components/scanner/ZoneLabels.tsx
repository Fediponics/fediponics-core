import { useLayoutEffect, useRef, useState } from 'react'

// left/width are percentages of the track.
export type ZoneLabel = { key: string; label: string; range: string; color: string; left: number; width: number }

const GAP_PX = 6

// Zone names and ranges above a slider track. The first and last are pinned to
// the track's ends so a narrow end zone (approve at 10) isn't cut off; the
// ones between are centred on their zone and step aside when they'd collide.
export function ZoneLabels({ zones }: { zones: ZoneLabel[] }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const labelRefs = useRef<(HTMLDivElement | null)[]>([])
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set())
  const layoutKey = zones.map(z => `${z.label}:${z.range}:${z.left.toFixed(2)}`).join('|')

  useLayoutEffect(() => {
    const check = () => {
      const rects = labelRefs.current.slice(0, zones.length).map(el => el?.getBoundingClientRect())
      const last = rects[zones.length - 1]
      const next = new Set<number>()
      let prev = rects[0]
      for (let i = 1; i < zones.length - 1; i++) {
        const r = rects[i]
        if (!r || !prev || !last) continue
        if (r.left < prev.right + GAP_PX || r.right > last.left - GAP_PX) next.add(i)
        else prev = r
      }
      setHidden(h => (h.size === next.size && [...next].every(i => h.has(i)) ? h : next))
    }
    check()
    if (typeof ResizeObserver === 'undefined' || !containerRef.current) return
    const observer = new ResizeObserver(check)
    observer.observe(containerRef.current)
    return () => observer.disconnect()
  }, [layoutKey, zones.length])

  return (
    <div ref={containerRef} className="relative h-[26px] text-[10px] leading-tight mb-1 mx-10">
      {zones.map((z, i) => {
        const first = i === 0 && zones.length > 1
        const lastZone = i === zones.length - 1 && zones.length > 1
        const style: React.CSSProperties = first ? { left: 0 }
          : lastZone ? { right: 0 }
          : { left: `${z.left + z.width / 2}%`, transform: 'translateX(-50%)' }
        return (
          <div
            key={z.key}
            ref={el => { labelRefs.current[i] = el }}
            className={`absolute top-0 flex flex-col whitespace-nowrap ${first ? 'items-start' : lastZone ? 'items-end' : 'items-center'}`}
            style={{ ...style, visibility: hidden.has(i) ? 'hidden' : undefined }}
          >
            <span className="font-semibold" style={{ color: z.color }}>{z.label}</span>
            <span className="text-gray-400">{z.range}</span>
          </div>
        )
      })}
    </div>
  )
}
