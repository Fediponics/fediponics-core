const STEPS = [
  'Run a dry run to preview what the scanner would do without making any changes.',
  'Adjust the thresholds to best fit the results for your instance.',
  'When ready, use Run Now to apply those actions for real.',
  'Finally, turn on automatic scanning to keep checking new accounts going forward.',
]

export function QuickStartGuide({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-5">
      <div className="flex items-center justify-between mb-3">
        <p className="text-xs font-semibold text-indigo-500 uppercase tracking-wide">Quick start</p>
        <button
          onClick={onDismiss}
          className="text-xs text-indigo-400 hover:text-indigo-600"
        >
          Dismiss
        </button>
      </div>
      <ol className="space-y-2">
        {STEPS.map((step, i) => (
          <li key={i} className="flex items-start gap-3">
            <span className="shrink-0 w-5 h-5 rounded-full bg-indigo-200 text-indigo-700 text-xs font-bold flex items-center justify-center mt-0.5">{i + 1}</span>
            <span className="text-sm text-indigo-800">{step}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}
