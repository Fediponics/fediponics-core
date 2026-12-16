import { useMemo, useReducer, useState, type Dispatch, type SetStateAction } from 'react'
import type { ScannerConfig, IpqsEmailState, IpqsIpState } from './types.ts'
import { defaultScannerForm, formFromConfig, isFormDirty, payloadFromForm, rebaseForm, sameValue, type ScannerForm, type ScannerPayload } from './scannerForm.ts'

export type { IpqsEmailState, IpqsIpState }

// setIntervalEnabled, setSilenceThreshold, ...: one per form field.
type FormSetters = {
  [K in keyof ScannerForm as `set${Capitalize<K>}`]: Dispatch<SetStateAction<ScannerForm[K]>>
}

const FORM_KEYS = Object.keys(defaultScannerForm()) as (keyof ScannerForm)[]
const setterName = (key: string) => `set${key[0].toUpperCase()}${key.slice(1)}`

export interface ScannerSettingsState {
  // The saved config, merged from the scanner's updates; null until a full one arrives.
  config: ScannerConfig | null
  form: ScannerForm
}

export type ScannerSettingsAction =
  | { type: 'config'; data: Partial<ScannerConfig> }
  | { type: 'edit'; update: (form: ScannerForm) => ScannerForm }
  // `before` is the saved config when the save was sent.
  | { type: 'saved'; sent: ScannerPayload; saved: Partial<ScannerConfig> | undefined; before: ScannerConfig | null }

export const initialScannerSettings = (): ScannerSettingsState => ({ config: null, form: defaultScannerForm() })

// The config fields the form saves (POST /config's body).
const SAVED_KEYS = Object.keys(payloadFromForm(defaultScannerForm())) as (keyof ScannerPayload)[]

export function scannerSettingsReducer(state: ScannerSettingsState, action: ScannerSettingsAction): ScannerSettingsState {
  switch (action.type) {
    case 'config': {
      const prev = state.config
      // Partial updates only make sense on top of a full config.
      if (!prev && !action.data.misc_signals) return state
      const next = { ...prev, ...action.data } as ScannerConfig
      // Edits in progress survive; everything else follows the server.
      const form = prev ? rebaseForm(state.form, formFromConfig(prev), formFromConfig(next)) : formFromConfig(next)
      return { config: next, form }
    }
    case 'edit': return { ...state, form: action.update(state.form) }
    // The save's own answer, so no other update can be mistaken for it. The
    // response omits a few saved fields (the IP vendor ones), which come from
    // what was sent. A field that changed since the save was sent already
    // holds the scanner's update for it, maybe a newer save, so it stays.
    case 'saved': {
      const prev = state.config
      if (!prev) return state
      const { sent, saved, before } = action
      const config = { ...prev } as Record<string, unknown>
      for (const k of SAVED_KEYS) {
        if (before && !sameValue(prev[k], before[k])) continue
        config[k] = saved?.[k] !== undefined ? saved[k] : sent[k]
      }
      const next = config as unknown as ScannerConfig
      // Edits made while the save was in flight survive.
      return { config: next, form: rebaseForm(state.form, formFromConfig({ ...prev, ...sent } as ScannerConfig), formFromConfig(next)) }
    }
  }
}

export function useScannerFormState() {
  const [{ config, form }, dispatch] = useReducer(scannerSettingsReducer, undefined, initialScannerSettings)
  const [showSuspendWarning, setShowSuspendWarning] = useState(false)
  const [showRejectWarning, setShowRejectWarning] = useState(false)
  const [showApproveWarning, setShowApproveWarning] = useState(false)
  const [scopeError, setScopeError] = useState<string | null>(null)

  const edit = (update: (f: ScannerForm) => ScannerForm) => dispatch({ type: 'edit', update })

  const setters = useMemo(() => Object.fromEntries(FORM_KEYS.map((key) => [
    setterName(key),
    (value: SetStateAction<unknown>) => dispatch({
      type: 'edit',
      update: (f) => ({ ...f, [key]: typeof value === 'function' ? (value as (prev: unknown) => unknown)(f[key]) : value }),
    }),
  ])) as FormSetters, [])

  // Re-enabling a step moves its threshold back between its enabled neighbours.
  const toggleSilence = () => edit((f) => {
    if (f.silenceEnabled) return { ...f, silenceEnabled: false }
    const hi = f.freezeEnabled ? f.freezeThreshold - 1 : f.suspendEnabled ? f.suspendThreshold - 1 : 100
    return { ...f, silenceEnabled: true, silenceThreshold: f.silenceThreshold > hi ? Math.max(0, Math.round(hi / 2)) : f.silenceThreshold }
  })

  const toggleFreeze = () => edit((f) => {
    if (f.freezeEnabled) return { ...f, freezeEnabled: false }
    const lo = f.silenceEnabled ? f.silenceThreshold + 1 : 0
    const hi = f.suspendEnabled ? f.suspendThreshold - 1 : 100
    const outside = f.freezeThreshold <= lo || f.freezeThreshold >= hi
    return { ...f, freezeEnabled: true, freezeThreshold: outside ? Math.round((lo + hi) / 2) : f.freezeThreshold }
  })

  // Suspend, reject and approve ask first (see the warning modals).
  const toggleSuspend = () => {
    if (!form.suspendEnabled) setShowSuspendWarning(true)
    else edit((f) => ({ ...f, suspendEnabled: false }))
  }

  const confirmEnableSuspend = () => {
    edit((f) => {
      const lo = f.freezeEnabled ? f.freezeThreshold + 1 : f.silenceEnabled ? f.silenceThreshold + 1 : 0
      return { ...f, suspendEnabled: true, suspendThreshold: f.suspendThreshold <= lo ? Math.round((lo + 100) / 2) : f.suspendThreshold }
    })
    setShowSuspendWarning(false)
  }

  const toggleReject = () => {
    if (!form.rejectEnabled) setShowRejectWarning(true)
    else edit((f) => ({ ...f, rejectEnabled: false }))
  }

  // Approve must stay below reject; enabling either nudges its threshold clear of the other.
  const confirmEnableReject = () => {
    edit((f) => ({
      ...f, rejectEnabled: true,
      rejectThreshold: f.approveEnabled && f.rejectThreshold <= f.approveThreshold ? Math.min(100, f.approveThreshold + 1) : f.rejectThreshold,
    }))
    setShowRejectWarning(false)
  }

  const toggleApprove = () => {
    if (!form.approveEnabled) setShowApproveWarning(true)
    else edit((f) => ({ ...f, approveEnabled: false }))
  }

  const confirmEnableApprove = () => {
    edit((f) => ({
      ...f, approveEnabled: true,
      approveThreshold: f.rejectEnabled && f.approveThreshold >= f.rejectThreshold ? Math.max(0, f.rejectThreshold - 1) : f.approveThreshold,
    }))
    setShowApproveWarning(false)
  }

  // Stable, so effects (the scanner's update stream) can depend on them.
  const sync = useMemo(() => ({
    // A config update from the scanner (whole or partial).
    receiveConfig: (data: Partial<ScannerConfig>) => dispatch({ type: 'config', data }),
    // A save succeeded: `sent` is what was posted, `saved` the config in its
    // response, `before` the saved config when it was posted.
    saveSucceeded: (sent: ScannerPayload, saved: Partial<ScannerConfig> | undefined, before: ScannerConfig | null) =>
      dispatch({ type: 'saved', sent, saved, before }),
  }), [])

  return {
    ...form,
    ...setters,
    ...sync,
    config,
    showSuspendWarning, setShowSuspendWarning,
    showRejectWarning, setShowRejectWarning,
    showApproveWarning, setShowApproveWarning,
    scopeError, setScopeError,
    toggleSilence,
    toggleFreeze,
    toggleSuspend,
    confirmEnableSuspend,
    toggleReject,
    confirmEnableReject,
    toggleApprove,
    confirmEnableApprove,
    // Whether saving would change the saved config.
    isDirty: isFormDirty(form, config),
    buildPayload: () => payloadFromForm(form),
  }
}

export type ScannerFormHandle = ReturnType<typeof useScannerFormState>
