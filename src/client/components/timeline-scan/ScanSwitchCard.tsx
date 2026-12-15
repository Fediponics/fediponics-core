import { Link } from 'react-router-dom'
import { RAISED_REPORT_LIMITS, RAISED_REPORT_LIMIT_HOURS, REPORTS_PER_HOUR } from '../../../shared/timeline-scan-rules.ts'
import { InfoTooltip } from '../InfoTooltip.tsx'
import AccountPanel, { type Account } from './AccountPanel.tsx'
import { Toggle } from './controls.tsx'
import type { Config } from './types.ts'

function postsPerMinute(c: Config): string | null {
  if (!c.posts_seen_since || c.posts_seen === 0) return null
  const minutes = Math.max(1, (Date.now() / 1000 - c.posts_seen_since) / 60)
  return (c.posts_seen / minutes).toFixed(1)
}

// The hourly report cap, and an administrator's way to raise it for a while during a spam wave.
function ReportLimit({ config, canRaise, busy, onSet }: {
  config: Config; canRaise: boolean; busy: boolean; onSet: (limit: number | null) => void
}) {
  const raisedUntil = config.report_limit_until
  return (
    <div className="flex items-center gap-2 flex-wrap text-xs text-gray-500">
      <span className="inline-flex items-center gap-1.5">
        <span>
          Files at most <span className="font-medium text-gray-700">{config.report_limit}</span> reports an hour
          {raisedUntil
            ? <>, raised by {config.report_limit_by ?? 'an administrator'} until {new Date(raisedUntil * 1000).toLocaleString()}.</>
            : '. Matches over the limit wait under Review.'}
        </span>
        <InfoTooltip text={`Mastodon lets one account file up to 400 reports a day, and timeline scan files at most ${config.report_limit} an hour.`} />
      </span>
      {canRaise && (raisedUntil ? (
        <button type="button" onClick={() => onSet(null)} disabled={busy}
          className="px-2 py-0.5 border border-gray-200 rounded hover:bg-gray-50 disabled:opacity-50">
          Put back to {REPORTS_PER_HOUR}
        </button>
      ) : (
        <label className="flex items-center gap-1.5">
          <span>During a spam wave, raise it for {RAISED_REPORT_LIMIT_HOURS} hours to</span>
          <select value="" disabled={busy} onChange={(e) => e.target.value && onSet(Number(e.target.value))}
            className="px-1.5 py-0.5 border border-gray-200 rounded bg-white disabled:opacity-50">
            <option value="">…</option>
            {RAISED_REPORT_LIMITS.map((n) => <option key={n} value={n}>{n} an hour</option>)}
          </select>
        </label>
      ))}
    </div>
  )
}

function switchStatus(config: Config, connected: boolean, notConnected: string | null) {
  if (!connected) return notConnected ?? 'Choose the account it runs as to turn it on.'
  if (!config.enabled) return 'Master switch: rules only run while this is on.'
  const rate = postsPerMinute(config)
  return <>Stream {config.stream_status ?? 'starting (within 30 seconds)'}{rate && <> · {config.posts_seen.toLocaleString()} posts seen, about {rate} a minute</>}</>
}

interface ScanSwitchCardProps {
  config: Config
  account: Account
  connected: boolean
  canSwitch: boolean
  notConnected: string | null
  canRaiseLimit: boolean
  removedNotice: string | null
  busy: boolean
  onSetEnabled: (enabled: boolean) => void
  onSetReportLimit: (limit: number | null) => void
  onDismissStorageNotice: () => void
  onChooseAccount: (tokenId: string | null) => void
}

// The master switch, the report limit, notices, and the account it runs as.
export default function ScanSwitchCard({
  config, account, connected, canSwitch, notConnected, canRaiseLimit, removedNotice, busy,
  onSetEnabled, onSetReportLimit, onDismissStorageNotice, onChooseAccount,
}: ScanSwitchCardProps) {
  return (
    <div className={`bg-white border rounded-xl transition-colors ${config.enabled ? 'border-green-200' : 'border-gray-200'}`}>
      <div className="p-5 flex items-center gap-3">
        <Toggle large on={config.enabled} label="Timeline scan on" disabled={busy || !canSwitch} onClick={() => onSetEnabled(!config.enabled)} />
        <div className="min-w-0">
          <p className="font-semibold text-gray-900">Timeline scan {config.enabled ? 'on' : 'off'}</p>
          <p className="text-xs text-gray-500 mt-0.5">{switchStatus(config, connected, notConnected)}</p>
        </div>
      </div>
      <div className="px-5 pb-5 space-y-3">
        {connected && <ReportLimit config={config} canRaise={canRaiseLimit} busy={busy} onSet={onSetReportLimit} />}
        {config.enabled && config.stream_error && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">{config.stream_error}</div>
        )}
        {removedNotice && (
          <div role="status" className="bg-green-50 border border-green-200 rounded-lg px-3 py-2 text-xs text-green-700">{removedNotice}</div>
        )}
        {config.storage_notice && !config.ephemeral_token_mode && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800 flex items-start gap-3" data-testid="storage-notice">
            <p className="flex-1">
              Timeline scan&apos;s own Ephemeral setting, which you had on, has been replaced by one token storage setting
              for the whole instance. This instance stores tokens, so timeline scan now keeps its account&apos;s token
              after they sign out. To have every sign-out delete tokens again, choose Ephemeral in{' '}
              <Link to="/settings" className="underline">Settings</Link>.
            </p>
            <button type="button" onClick={onDismissStorageNotice} disabled={busy} className="shrink-0 font-medium hover:underline">Dismiss</button>
          </div>
        )}
        <AccountPanel account={account} busy={busy} onChoose={onChooseAccount} />
      </div>
    </div>
  )
}
