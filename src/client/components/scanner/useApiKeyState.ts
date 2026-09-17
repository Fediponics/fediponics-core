import { useState, useCallback } from 'react'
import { apiFetch, parseApiError, friendlyApiError } from '../../lib/api.ts'

export interface ApiKeyState {
  hasKey: boolean
  maskedKey: string | null
  keyInput: string
  setKeyInput: (v: string) => void
  saving: boolean
  error: string | null
  fetchState: () => Promise<void>
  saveKey: () => Promise<void>
  removeKey: () => Promise<void>
}

export function useApiKeyState(endpoint: string): ApiKeyState {
  const [hasKey, setHasKey] = useState(false)
  const [maskedKey, setMaskedKey] = useState<string | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const sync = (data: { has_key: boolean; masked_key: string | null }) => {
    setHasKey(data.has_key)
    setMaskedKey(data.masked_key)
  }

  const fetchState = useCallback(async () => {
    const res = await apiFetch(endpoint)
    if (res.ok) sync(await res.json() as { has_key: boolean; masked_key: string | null })
  }, [endpoint])

  const post = async (apiKey: string | null, onOk?: () => void) => {
    setSaving(true)
    setError(null)
    try {
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: apiKey }),
      })
      if (res.ok) { sync(await res.json() as { has_key: boolean; masked_key: string | null }); onOk?.() }
      else setError(friendlyApiError(await parseApiError(res)))
    } catch {
      setError('Network error, please try again')
    } finally {
      setSaving(false)
    }
  }

  const saveKey = () => post(keyInput.trim() || null, () => setKeyInput(''))
  const removeKey = () => post(null)

  return { hasKey, maskedKey, keyInput, setKeyInput, saving, error, fetchState, saveKey, removeKey }
}
