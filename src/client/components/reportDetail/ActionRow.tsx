export default function ActionRow({
  label,
  description,
  variant,
  disabled,
  onClick,
  alreadyAppliedMessage,
}: {
  label: string
  description: string
  variant: 'neutral' | 'caution' | 'destructive' | 'destructive-solid' | 'info'
  disabled?: boolean
  onClick: () => void
  alreadyAppliedMessage?: string
}) {
  if (alreadyAppliedMessage) {
    return (
      <div className="flex gap-3">
        <div className="w-48 flex-shrink-0" />
        <div className="flex-1 text-sm text-gray-400 py-2">{alreadyAppliedMessage}</div>
      </div>
    )
  }

  const variantClasses = {
    neutral: 'bg-gray-100 text-gray-700 hover:bg-gray-200',
    caution: 'bg-yellow-50 text-yellow-700 hover:bg-yellow-100',
    destructive: 'bg-red-50 text-red-700 hover:bg-red-100',
    'destructive-solid': 'bg-red-600 text-white hover:bg-red-700',
    info: 'bg-blue-50 text-blue-700 hover:bg-blue-100',
  }[variant]

  return (
    <div className="flex gap-3">
      <button
        onClick={onClick}
        disabled={disabled}
        className={`w-48 flex-shrink-0 px-4 py-2 text-sm font-medium rounded-lg disabled:opacity-50 ${variantClasses}`}
      >
        {label}
      </button>
      <div className="flex-1 text-sm text-gray-700 py-2">{description}</div>
    </div>
  )
}
