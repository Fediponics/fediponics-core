import { ThresholdSlider } from './ThresholdSlider.tsx'
import { PendingRejectSlider } from './PendingRejectSlider.tsx'
import type { ScannerFormHandle } from './useScannerFormState.ts'

// One switch; `blocked` dims it and routes the click to an explanation instead.
function RuleToggle({ label, on, onClick, onBg, onText, blocked = false }: {
  label: string; on: boolean; onClick: () => void; onBg: string; onText: string; blocked?: boolean
}) {
  return (
    <div className="flex items-center gap-2" title={blocked ? 'Needs sign-up approvals turned on in Mastodon — click for details' : undefined}>
      <button
        onClick={onClick}
        aria-disabled={blocked}
        className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 ${on ? onBg : 'bg-gray-200'} ${blocked ? 'opacity-50 cursor-help' : ''}`}
      >
        <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
      </button>
      <label className={`text-xs font-medium ${on ? onText : 'text-gray-400'}`}>{label}</label>
    </div>
  )
}

function Pill({ text, cls }: { text: string; cls: string }) {
  return <span className={`inline-flex items-center rounded-full font-semibold text-xs px-2 py-0.5 ${cls}`}>{text}</span>
}

// Approve/reject for accounts awaiting approval, then silence/freeze/suspend by score.
export function ActionRulesSection({ form, rejectUnavailable, onUnavailable }: {
  form: ScannerFormHandle
  // No approval queue on this instance, so approve/reject can't apply.
  rejectUnavailable: boolean
  onUnavailable: (action: 'approve' | 'reject') => void
}) {
  const ladderEnabled = form.silenceEnabled || form.freezeEnabled || form.suspendEnabled
  const { rejectEnabled, approveEnabled } = form
  const pendingRulesOn = rejectEnabled || approveEnabled
  // The lowest enabled ladder step an approve would run straight into.
  const approveOverlap = !approveEnabled ? undefined : [
    { on: form.silenceEnabled, score: form.silenceThreshold, label: 'limited' },
    { on: form.freezeEnabled, score: form.freezeThreshold, label: 'frozen' },
    { on: form.suspendEnabled, score: form.suspendThreshold, label: 'suspended' },
  ].find((step) => step.on && step.score <= form.approveThreshold)

  // Turning approve/reject on is blocked without an approval queue; turning one off never is.
  const pendingToggle = (action: 'approve' | 'reject', label: string, on: boolean, onToggle: () => void, onBg: string, onText: string) => {
    const blocked = rejectUnavailable && !on
    return (
      <RuleToggle
        key={action} label={label} on={on} onBg={onBg} onText={onText} blocked={blocked}
        onClick={() => blocked ? onUnavailable(action) : onToggle()}
      />
    )
  }
  // Without an approval queue the pending group can never apply; it stays
  // only while one of its rules is still on, so it can be turned off.
  const showPending = !rejectUnavailable || pendingRulesOn

  return (
    <div className="space-y-1">
      {/* Accounts awaiting approval: approve / reject */}
      {showPending && <div className={`border-l-2 pl-3 ${pendingRulesOn ? 'border-violet-200' : 'border-gray-100'}`}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Pill text="Awaiting approval" cls={pendingRulesOn ? 'bg-violet-100 text-violet-700' : 'bg-gray-100 text-gray-500'} />
          {pendingToggle('approve', 'Approve', approveEnabled, form.toggleApprove, 'bg-emerald-500', 'text-emerald-700')}
          {pendingToggle('reject', 'Reject', rejectEnabled, form.toggleReject, 'bg-violet-500', 'text-violet-700')}
        </div>
        <p className="text-xs text-gray-500 mt-1">
          {!pendingRulesOn
            ? 'Off: accounts awaiting approval follow the line below, like every other account.'
            : approveEnabled && rejectEnabled
              ? 'Approved at or below the green score, rejected at or above the purple one; in between, left in the queue for a moderator.'
              : approveEnabled
                ? 'Approved at or below this score; above it, left in the queue for a moderator.'
                : 'Rejected at or above this score; below it, left in the queue for a moderator.'}
        </p>
        {pendingRulesOn && (
          <PendingRejectSlider
            rejectEnabled={rejectEnabled} rejectThreshold={form.rejectThreshold} setRejectThreshold={form.setRejectThreshold}
            approveEnabled={approveEnabled} approveThreshold={form.approveThreshold} setApproveThreshold={form.setApproveThreshold}
          />
        )}
        {approveOverlap && (
          <p className="text-xs text-amber-700 mt-1">
            An account approved at {approveOverlap.score}–{form.approveThreshold} is then {approveOverlap.label} straight away.
            Set approve below {approveOverlap.score} to avoid that.
          </p>
        )}
      </div>}
      {pendingRulesOn && <p className="text-[11px] text-gray-400 pl-3">↓ once the account is approved</p>}
      {/* Approved accounts (or every account, with no pending rules): silence / freeze / suspend */}
      <div className={showPending ? `border-l-2 pl-3 ${pendingRulesOn ? 'border-emerald-200' : 'border-gray-100 pt-2'}` : ''}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {/* The pill only distinguishes this group from the pending one. */}
          {showPending && (pendingRulesOn
            ? <Pill text="Approved" cls="bg-emerald-100 text-emerald-700" />
            : <Pill text="All accounts" cls="bg-gray-100 text-gray-600" />)}
          <RuleToggle label="Silence/limit" on={form.silenceEnabled} onClick={form.toggleSilence} onBg="bg-orange-400" onText="text-orange-600" />
          <RuleToggle label="Freeze" on={form.freezeEnabled} onClick={form.toggleFreeze} onBg="bg-yellow-400" onText="text-yellow-600" />
          <RuleToggle label="Suspend" on={form.suspendEnabled} onClick={form.toggleSuspend} onBg="bg-red-400" onText="text-red-600" />
        </div>
        {pendingRulesOn && (
          <p className="text-xs text-gray-500 mt-1">
            {ladderEnabled
              ? 'Silenced, frozen or suspended by score, including on later rescans.'
              : 'All off: approved accounts are left alone.'}
          </p>
        )}
        {/* With only pending rules on, this slider would be all "No action" — hide it. */}
        {(ladderEnabled || !pendingRulesOn) && (
          <ThresholdSlider
            silenceThreshold={form.silenceThreshold} setSilenceThreshold={form.setSilenceThreshold} silenceEnabled={form.silenceEnabled}
            freezeThreshold={form.freezeThreshold} setFreezeThreshold={form.setFreezeThreshold} freezeEnabled={form.freezeEnabled}
            suspendThreshold={form.suspendThreshold} setSuspendThreshold={form.setSuspendThreshold} suspendEnabled={form.suspendEnabled}
          />
        )}
      </div>
    </div>
  )
}
