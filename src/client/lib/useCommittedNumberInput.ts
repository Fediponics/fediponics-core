import { useEffect, useRef, useState } from 'react'

// Backs a controlled <input type="number">: binding it straight to a number
// forces an empty field (e.g. after backspacing everything, or a lone "-"
// while typing a negative number) back to "0" on every keystroke, fighting
// the user's typing. This keeps a local text mirror instead, only pushing a
// value upstream once it parses to a finite number (Infinity/-Infinity from
// something like "1e400" would otherwise commit and later serialize to
// null), and reverts to the true value on blur.
//
// The resync effect skips while the input has focus, so an unrelated value
// change elsewhere (a reset button, a sibling row, or a caller whose
// onChange clamps/normalizes what was typed) can't fight an in-progress
// edit; blur always reconciles the display to the real value regardless.
export function useCommittedNumberInput(value: number, onChange: (v: number) => void) {
  const [text, setText] = useState(String(value))
  const focused = useRef(false)

  useEffect(() => {
    if (focused.current) return
    setText(String(value))
  }, [value])

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value
    setText(raw)
    if (raw.trim() === '') return // mid-typing (cleared or just "-"); don't force a value yet
    const n = Number(raw)
    if (Number.isFinite(n)) onChange(n)
  }

  function handleFocus() {
    focused.current = true
  }

  function handleBlur() {
    focused.current = false
    setText(String(value))
  }

  return { text, handleChange, handleFocus, handleBlur }
}
