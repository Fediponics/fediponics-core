import { OptionDropdown } from './OptionDropdown.tsx'

interface Props {
  value: number
  onChange: (minutes: number) => void
  // Every choice to offer, locked or not (shown disabled rather than hidden).
  options: number[]
  floorMinutes: number // Options below this render locked.
}

// OptionDropdown flavored for minutes, locked below floorMinutes.
export function IntervalSelect({ value, onChange, options, floorMinutes }: Props) {
  return (
    <OptionDropdown
      value={value}
      onChange={onChange}
      options={options}
      formatLabel={(m) => `${m} min`}
      isLocked={(m) => m < floorMinutes}
      lockedNote="Faster intervals require a plan upgrade."
    />
  )
}
