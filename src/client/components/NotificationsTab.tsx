import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../lib/api.ts'
import { timeAgo } from '../lib/timeAgo.ts'

type ChannelKind = 'slack' | 'discord' | 'zulip' | 'matrix'
type EventKind = 'scanner_action' | 'account_registered'

interface Channel {
  id: number
  instance_id: string
  kind: ChannelKind
  label: string
  enabled: boolean
  created_at: number
  last_sent_at: number | null
  last_error: string | null
  webhook_url_preview: string
  matrix_room: string | null
  events: EventKind[]
}

const EVENT_LABEL: Record<EventKind, string> = {
  scanner_action: 'Scanner actions',
  account_registered: 'New accounts',
}

const EVENT_HELP: Record<EventKind, string> = {
  scanner_action: 'Silence, freeze, suspend, sensitize, approve, or reject — from the scanner or a manual action.',
  account_registered: 'Every new signup on the instance, regardless of what the scanner decides.',
}

const ALL_EVENT_KINDS: EventKind[] = ['scanner_action', 'account_registered']

function toggleEvent(events: EventKind[], kind: EventKind): EventKind[] {
  return events.includes(kind) ? events.filter(k => k !== kind) : [...events, kind]
}

function EventCheckboxes({
  selected, onChange, webhookActive, instanceHost,
}: {
  selected: EventKind[]
  onChange: (next: EventKind[]) => void
  // null while still loading; only account_registered's note depends on this.
  webhookActive: boolean | null
  instanceHost?: string
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-gray-600 mb-1">Send notifications for</label>
      <div className="space-y-1.5">
        {ALL_EVENT_KINDS.map((kind) => (
          <label key={kind} className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={selected.includes(kind)}
              onChange={() => onChange(toggleEvent(selected, kind))}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">{EVENT_LABEL[kind]}</span>
              <span className="block text-xs text-gray-500">{EVENT_HELP[kind]}</span>
              {kind === 'account_registered' && webhookActive === false && (
                <span className="block text-xs text-amber-600 mt-0.5">
                  Requires the Mastodon webhook to be configured — it isn't yet for this instance.{' '}
                  {instanceHost
                    ? <Link to={`/${instanceHost}/settings`} className="underline hover:text-amber-700">Set it up in Settings</Link>
                    : 'Set it up in Settings.'}
                </span>
              )}
            </span>
          </label>
        ))}
      </div>
    </div>
  )
}

interface ChannelWithSecret extends Channel {
  webhook_url: string
  config: { room: string; token: string } | null
}

const KIND_LABEL: Record<ChannelKind, string> = {
  slack: 'Slack',
  discord: 'Discord',
  zulip: 'Zulip',
  matrix: 'Matrix',
}

const KIND_HELP: Record<ChannelKind, string> = {
  slack: 'Paste a Slack incoming webhook URL (https://hooks.slack.com/services/…). Create one in Slack → Apps → Incoming Webhooks → Add to channel.',
  discord: 'Paste a Discord channel webhook URL (https://discord.com/api/webhooks/…). Create one in Discord → Server Settings → Integrations → Webhooks → New Webhook.',
  zulip: 'Paste a Zulip Slack-compatible webhook URL (https://your-zulip/api/v1/external/slack_incoming?api_key=…&stream=…&topic=…). Create one in Zulip via a generic-webhook bot.',
  matrix: 'Create a dedicated Matrix bot account, get its access token, and invite it to the review room. Enter the homeserver URL (https://matrix.example.org), the room ID (starts with !, from Room Settings → Advanced → Internal room ID — not a #alias), and the bot access token.',
}

// Matrix carries three values (homeserver, room, token) rather than one URL.
const isMatrix = (k: ChannelKind): boolean => k === 'matrix'

// Exported so the locked view can show it above the upsell.
export function ActionLogBackLink({ instanceHost }: { instanceHost: string }) {
  return (
    <Link
      to={`/${instanceHost}/scanner_actions`}
      className="inline-flex items-center gap-1 text-sm text-indigo-600 hover:text-indigo-800 mb-2"
    >
      <span aria-hidden>←</span>
      <span>Action Log</span>
    </Link>
  )
}

// locked: the plan excludes notifications. Existing channels stay listed so
// they can still be disabled or deleted; nothing can be added, edited, or tested.
export default function NotificationsTab({ instanceHost, locked = false }: { instanceHost?: string; locked?: boolean }) {
  const [channels, setChannels] = useState<Channel[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  // null while loading — only gates the account_registered checkbox's warning note.
  const [webhookActive, setWebhookActive] = useState<boolean | null>(null)

  const [adding, setAdding] = useState(false)
  const [formKind, setFormKind] = useState<ChannelKind>('slack')
  const [formLabel, setFormLabel] = useState('')
  const [formUrl, setFormUrl] = useState('')
  // Matrix-only: homeserver reuses formUrl; room + token are separate fields.
  const [formRoom, setFormRoom] = useState('')
  const [formToken, setFormToken] = useState('')
  const [formEvents, setFormEvents] = useState<EventKind[]>(['scanner_action'])
  const [formError, setFormError] = useState<string | null>(null)
  const [formBusy, setFormBusy] = useState(false)

  const [editingId, setEditingId] = useState<number | null>(null)
  const [editKind, setEditKind] = useState<ChannelKind>('slack')
  const [editLabel, setEditLabel] = useState('')
  const [editUrl, setEditUrl] = useState('')
  const [editOriginalUrl, setEditOriginalUrl] = useState('')
  const [editRoom, setEditRoom] = useState('')
  const [editOriginalRoom, setEditOriginalRoom] = useState('')
  const [editToken, setEditToken] = useState('')
  const [editOriginalToken, setEditOriginalToken] = useState('')
  const [editEvents, setEditEvents] = useState<EventKind[]>(['scanner_action'])
  const [editError, setEditError] = useState<string | null>(null)
  const [editBusy, setEditBusy] = useState(false)

  const [testStatus, setTestStatus] = useState<Record<number, 'idle' | 'sending' | 'ok' | 'error'>>({})
  const [busyId, setBusyId] = useState<number | null>(null)
  // Per-channel reset timer. We clear the previous timer on each click so
  // rapid Test→Test→Test sequences don't let the first 4s reset clobber the
  // latest status. Cleared on unmount via the useEffect below.
  const testResetTimers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map())

  const fetchChannels = useCallback(async () => {
    try {
      const res = await apiFetch('/api/notifications/channels')
      if (res.ok) {
        const data = await res.json() as { channels: Channel[] }
        setChannels(data.channels)
      }
      setLoadFailed(!res.ok)
    } catch {
      setLoadFailed(true)
    }
    setLoading(false)
  }, [])

  useEffect(() => { fetchChannels() }, [fetchChannels])

  useEffect(() => {
    apiFetch('/api/webhook/status').then(async (res) => {
      if (!res.ok) return
      const data = await res.json() as { webhook_active: boolean }
      setWebhookActive(data.webhook_active)
    }).catch(() => {})
  }, [])

  useEffect(() => {
    const timers = testResetTimers.current
    return () => { for (const t of timers.values()) clearTimeout(t) }
  }, [])

  const startEdit = async (channel: Channel) => {
    setEditingId(channel.id)
    setEditKind(channel.kind)
    setEditLabel(channel.label)
    setEditUrl('')
    setEditOriginalUrl('')
    setEditRoom('')
    setEditOriginalRoom('')
    setEditToken('')
    setEditOriginalToken('')
    setEditEvents(channel.events)
    setEditError(null)
    const res = await apiFetch(`/api/notifications/channels/${channel.id}`)
    if (res.ok) {
      const data = await res.json() as { channel: ChannelWithSecret }
      setEditUrl(data.channel.webhook_url)
      setEditOriginalUrl(data.channel.webhook_url)
      if (data.channel.config) {
        setEditRoom(data.channel.config.room)
        setEditOriginalRoom(data.channel.config.room)
        setEditToken(data.channel.config.token)
        setEditOriginalToken(data.channel.config.token)
      }
    }
  }

  const cancelEdit = () => {
    setEditingId(null)
    setEditError(null)
  }

  const submitEdit = async () => {
    setEditError(null)
    if (editLabel.trim().length === 0) { setEditError('Label is required'); return }
    if (editEvents.length === 0) { setEditError('Select at least one event type'); return }
    const channel = channels.find(c => c.id === editingId)
    if (!channel) { cancelEdit(); return }
    const patch: Record<string, unknown> = { label: editLabel.trim() }
    const trimmedUrl = editUrl.trim()
    if (trimmedUrl.length > 0 && trimmedUrl !== editOriginalUrl) patch.webhook_url = trimmedUrl
    if (isMatrix(editKind)) {
      const trimmedRoom = editRoom.trim()
      if (trimmedRoom.length > 0 && trimmedRoom !== editOriginalRoom) patch.room = trimmedRoom
      const trimmedToken = editToken.trim()
      if (trimmedToken.length > 0 && trimmedToken !== editOriginalToken) patch.token = trimmedToken
    }
    if (JSON.stringify([...editEvents].sort()) !== JSON.stringify([...channel.events].sort())) {
      patch.events = editEvents
    }
    setEditBusy(true)
    const res = await apiFetch(`/api/notifications/channels/${channel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    if (res.ok) {
      await fetchChannels()
      setEditingId(null)
    } else {
      const body = await res.json().catch(() => ({})) as { error?: string }
      setEditError(body.error ?? 'Failed to save')
    }
    setEditBusy(false)
  }

  const resetForm = () => {
    setFormKind('slack')
    setFormLabel('')
    setFormUrl('')
    setFormRoom('')
    setFormToken('')
    setFormEvents(['scanner_action'])
    setFormError(null)
    setAdding(false)
  }

  const submitAdd = async () => {
    setFormError(null)
    if (formLabel.trim().length === 0) { setFormError('Label is required'); return }
    if (formUrl.trim().length === 0) { setFormError(isMatrix(formKind) ? 'Homeserver URL is required' : 'Webhook URL is required'); return }
    if (formEvents.length === 0) { setFormError('Select at least one event type'); return }
    const payload: Record<string, unknown> = { kind: formKind, label: formLabel.trim(), webhook_url: formUrl.trim(), events: formEvents }
    if (isMatrix(formKind)) {
      if (formRoom.trim().length === 0) { setFormError('Room ID is required'); return }
      if (formToken.trim().length === 0) { setFormError('Access token is required'); return }
      payload.room = formRoom.trim()
      payload.token = formToken.trim()
    }
    setFormBusy(true)
    const res = await apiFetch('/api/notifications/channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res.ok) {
      await fetchChannels()
      resetForm()
    } else {
      const body = await res.json().catch(() => ({})) as { error?: string }
      setFormError(body.error ?? 'Failed to add channel')
    }
    setFormBusy(false)
  }

  const toggleEnabled = async (channel: Channel) => {
    setBusyId(channel.id)
    const res = await apiFetch(`/api/notifications/channels/${channel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !channel.enabled }),
    })
    if (res.ok) await fetchChannels()
    setBusyId(null)
  }

  const remove = async (channel: Channel) => {
    if (!confirm(`Delete notification channel "${channel.label}"?`)) return
    setBusyId(channel.id)
    const res = await apiFetch(`/api/notifications/channels/${channel.id}`, { method: 'DELETE' })
    if (res.ok) await fetchChannels()
    setBusyId(null)
  }

  const test = async (channel: Channel) => {
    const pending = testResetTimers.current.get(channel.id)
    if (pending) { clearTimeout(pending); testResetTimers.current.delete(channel.id) }
    setTestStatus((s) => ({ ...s, [channel.id]: 'sending' }))
    const res = await apiFetch(`/api/notifications/channels/${channel.id}/test`, { method: 'POST' })
    setTestStatus((s) => ({ ...s, [channel.id]: res.ok ? 'ok' : 'error' }))
    await fetchChannels()
    const t = setTimeout(() => {
      setTestStatus((s) => ({ ...s, [channel.id]: 'idle' }))
      testResetTimers.current.delete(channel.id)
    }, 4000)
    testResetTimers.current.set(channel.id, t)
  }

  // Not on a failed load: channels may exist that still need switching off.
  if (locked && (loading || (channels.length === 0 && !loadFailed))) return null

  return (
    <div className="space-y-6">
      <div>
        {!locked && instanceHost && <ActionLogBackLink instanceHost={instanceHost} />}
        <h2 className="text-xl font-bold text-gray-900">{locked ? 'Your channels' : 'Notifications'}</h2>
        <p className="text-sm text-gray-500 mt-1">
          {locked
            ? 'Your plan doesn’t include notifications, so these channels don’t send. You can still disable or delete them.'
            : 'Send scanner and signup events to outside tools. Each channel can subscribe to scanner actions (silence, freeze, suspend, and similar), new account signups, or both.'}
        </p>
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
        {loading ? (
          <p className="text-sm text-gray-400">Loading…</p>
        ) : loadFailed && channels.length === 0 ? (
          <p className="text-sm text-red-600">Couldn’t load your channels. Refresh the page to try again.</p>
        ) : channels.length === 0 && !adding ? (
          <p className="text-sm text-gray-500">
            No channels configured yet. Add a Slack, Discord, Zulip, or Matrix channel to start receiving events.
          </p>
        ) : (
          <div className="space-y-2">
            {channels.map((c) => {
              const status = testStatus[c.id] ?? 'idle'
              const isEditing = editingId === c.id
              return (
                <div key={c.id} className="border border-gray-200 rounded-lg p-3">
                  {isEditing ? (
                    <div className="space-y-2">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">{KIND_LABEL[c.kind]}</span>
                        <span className="text-xs text-gray-400">Editing channel</span>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Label</label>
                        <input
                          type="text"
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                          maxLength={80}
                          className="w-full text-sm border border-gray-200 rounded px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-400"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">{isMatrix(c.kind) ? 'Homeserver URL' : 'Webhook URL'}</label>
                        <input
                          type="url"
                          value={editUrl}
                          onChange={(e) => setEditUrl(e.target.value)}
                          placeholder={c.webhook_url_preview}
                          className="w-full text-sm border border-gray-200 rounded px-2.5 py-1.5 font-mono focus:outline-none focus:ring-1 focus:ring-indigo-400"
                        />
                      </div>
                      {isMatrix(c.kind) && (
                        <>
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1">Room ID</label>
                            <input
                              type="text"
                              value={editRoom}
                              onChange={(e) => setEditRoom(e.target.value)}
                              placeholder="!roomid:example.org"
                              className="w-full text-sm border border-gray-200 rounded px-2.5 py-1.5 font-mono focus:outline-none focus:ring-1 focus:ring-indigo-400"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1">Access token</label>
                            <input
                              type="password"
                              value={editToken}
                              onChange={(e) => setEditToken(e.target.value)}
                              className="w-full text-sm border border-gray-200 rounded px-2.5 py-1.5 font-mono focus:outline-none focus:ring-1 focus:ring-indigo-400"
                            />
                          </div>
                        </>
                      )}
                      <EventCheckboxes selected={editEvents} onChange={setEditEvents} webhookActive={webhookActive} instanceHost={instanceHost} />
                      {editError && <p className="text-xs text-red-600">{editError}</p>}
                      <div className="flex gap-2 pt-1">
                        <button
                          onClick={() => submitEdit()}
                          disabled={editBusy}
                          className="px-3 py-1.5 bg-indigo-600 text-white text-xs rounded hover:bg-indigo-700 disabled:opacity-50"
                        >
                          {editBusy ? 'Saving…' : 'Save'}
                        </button>
                        <button
                          onClick={cancelEdit}
                          disabled={editBusy}
                          className="px-3 py-1.5 border border-gray-200 text-xs rounded hover:bg-gray-50 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start gap-3">
                      <button
                        onClick={() => toggleEnabled(c)}
                        disabled={busyId === c.id || (locked && !c.enabled)}
                        className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors shrink-0 mt-0.5 ${c.enabled ? 'bg-green-500' : 'bg-gray-200'}`}
                      >
                        <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${c.enabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
                      </button>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium text-gray-900">{c.label}</span>
                          <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">{KIND_LABEL[c.kind]}</span>
                          {c.events.map(kind => (
                            <span key={kind} className="text-xs px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700">{EVENT_LABEL[kind]}</span>
                          ))}
                          {!c.enabled && <span className="text-xs text-gray-400">disabled</span>}
                        </div>
                        <p className="text-xs text-gray-500 mt-0.5 font-mono truncate">{c.webhook_url_preview}{isMatrix(c.kind) && c.matrix_room ? ` · ${c.matrix_room}` : ''}</p>
                        {!locked && webhookActive === false && c.events.includes('account_registered') && (
                          <p className="text-xs text-amber-600 mt-1">
                            "New accounts" won't fire — the Mastodon webhook isn't configured for this instance.{' '}
                            {instanceHost
                              ? <Link to={`/${instanceHost}/settings`} className="underline hover:text-amber-700">Set it up in Settings</Link>
                              : 'Set it up in Settings.'}
                          </p>
                        )}
                        {c.last_error && (
                          <p className="text-xs text-red-600 mt-1">Last error: {c.last_error}</p>
                        )}
                        {!c.last_error && c.last_sent_at && (
                          <p className="text-xs text-gray-400 mt-1">Last sent {timeAgo(c.last_sent_at)}</p>
                        )}
                      </div>
                      <div className="flex flex-col gap-1 items-end shrink-0">
                        {!locked && (
                          <>
                            <button
                              onClick={() => test(c)}
                              disabled={status === 'sending'}
                              className="px-2 py-0.5 text-xs border border-gray-200 rounded hover:bg-gray-50 disabled:opacity-50"
                            >
                              {status === 'sending' ? 'Sending…' : status === 'ok' ? '✓ Sent' : status === 'error' ? '✕ Failed' : 'Test'}
                            </button>
                            <button
                              onClick={() => startEdit(c)}
                              className="px-2 py-0.5 text-xs border border-gray-200 rounded hover:bg-gray-50"
                            >
                              Edit
                            </button>
                          </>
                        )}
                        <button
                          onClick={() => remove(c)}
                          disabled={busyId === c.id}
                          className="px-2 py-0.5 text-xs text-red-600 hover:bg-red-50 rounded disabled:opacity-50"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {adding ? (
          <div className="border border-indigo-200 bg-indigo-50/50 rounded-lg p-4 space-y-3">
            <div className="flex gap-2 flex-wrap">
              {(['slack', 'discord', 'zulip', 'matrix'] as ChannelKind[]).map(k => (
                <button
                  key={k}
                  onClick={() => setFormKind(k)}
                  className={`px-3 py-1.5 text-sm rounded border ${formKind === k ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'}`}
                >
                  {KIND_LABEL[k]}
                </button>
              ))}
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Label</label>
              <input
                type="text"
                value={formLabel}
                onChange={(e) => setFormLabel(e.target.value)}
                placeholder="e.g. #mod-log"
                maxLength={80}
                className="w-full text-sm border border-gray-200 rounded px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">{isMatrix(formKind) ? 'Homeserver URL' : 'Webhook URL'}</label>
              <input
                type="url"
                value={formUrl}
                onChange={(e) => setFormUrl(e.target.value)}
                placeholder={isMatrix(formKind) ? 'https://matrix.example.org' : 'https://...'}
                className="w-full text-sm border border-gray-200 rounded px-2.5 py-1.5 font-mono focus:outline-none focus:ring-1 focus:ring-indigo-400"
              />
              {!isMatrix(formKind) && <p className="text-xs text-gray-500 mt-1">{KIND_HELP[formKind]}</p>}
            </div>
            {isMatrix(formKind) && (
              <>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Room ID</label>
                  <input
                    type="text"
                    value={formRoom}
                    onChange={(e) => setFormRoom(e.target.value)}
                    placeholder="!roomid:example.org"
                    className="w-full text-sm border border-gray-200 rounded px-2.5 py-1.5 font-mono focus:outline-none focus:ring-1 focus:ring-indigo-400"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Access token</label>
                  <input
                    type="password"
                    value={formToken}
                    onChange={(e) => setFormToken(e.target.value)}
                    placeholder="syt_…"
                    className="w-full text-sm border border-gray-200 rounded px-2.5 py-1.5 font-mono focus:outline-none focus:ring-1 focus:ring-indigo-400"
                  />
                  <p className="text-xs text-gray-500 mt-1">{KIND_HELP.matrix}</p>
                </div>
              </>
            )}
            <EventCheckboxes selected={formEvents} onChange={setFormEvents} webhookActive={webhookActive} instanceHost={instanceHost} />
            {formError && <p className="text-xs text-red-600">{formError}</p>}
            <div className="flex gap-2">
              <button
                onClick={submitAdd}
                disabled={formBusy}
                className="px-4 py-1.5 bg-indigo-600 text-white text-sm rounded hover:bg-indigo-700 disabled:opacity-50"
              >
                {formBusy ? 'Adding…' : 'Add channel'}
              </button>
              <button
                onClick={resetForm}
                disabled={formBusy}
                className="px-4 py-1.5 border border-gray-200 text-sm rounded hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : !locked && (
          <button
            onClick={() => setAdding(true)}
            className="px-3 py-1.5 text-sm border border-gray-200 rounded hover:bg-gray-50"
          >
            + Add channel
          </button>
        )}
      </div>
    </div>
  )
}
