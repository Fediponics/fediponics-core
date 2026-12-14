// Small "?" affordance whose native tooltip carries the explanatory text.
export function InfoTooltip({ text }: { text: string }) {
  return (
    <span
      title={text}
      aria-label={text}
      tabIndex={0}
      className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full border border-gray-300 text-gray-400 text-[9px] font-semibold leading-none cursor-help"
    >
      ?
    </span>
  )
}
