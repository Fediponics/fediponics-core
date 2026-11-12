import { Fragment, useCallback, useEffect, useState, FormEvent } from 'react'
import { WARNING_VARIABLES } from '../lib/warningVariables.ts'
import { apiSend, alertApiError } from '../lib/api.ts'
import { MAX_PRESET_TITLE_LENGTH, MAX_PRESET_TEXT_LENGTH } from '../../shared/warning-preset-limits.ts'
import { ApiErrorMessage } from './ApiErrorMessage.tsx'
import { CopyResultsButton } from './CopyResultsButton.tsx'
import {
  presetLabel, validateImport, importWarningPresets, invalidateWarningPresets, fetchWarningPresets, type WarningPreset,
} from '../lib/warningPresets.ts'

// Run in the browser console on Mastodon's /admin/warning_presets page. The
// list there truncates text, so it reads each preset's edit form instead.
export const EXPORT_SNIPPET = `(async () => {
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
  const index = parse(await (await fetch('/admin/warning_presets')).text());
  const ids = [...index.querySelectorAll('a.announcements-list__item__title')]
    .map((a) => a.getAttribute('href').match(/warning_presets\\/(\\d+)\\/edit/)?.[1])
    .filter(Boolean);
  const presets = [];
  for (const id of ids) {
    const doc = parse(await (await fetch(\`/admin/warning_presets/\${id}/edit\`)).text());
    presets.push({
      title: doc.querySelector('#account_warning_preset_title')?.value ?? '',
      text: doc.querySelector('#account_warning_preset_text')?.value ?? '',
    });
  }
  copy(JSON.stringify(presets, null, 2));
  console.log(\`Copied \${presets.length} presets to the clipboard.\`);
})();`

function PresetForm({ initial, submitLabel, onSubmit, onCancel }: {
  initial: { title: string; text: string }
  submitLabel: string
  onSubmit: (title: string, text: string) => Promise<boolean>
  onCancel?: () => void
}) {
  const [title, setTitle] = useState(initial.title)
  const [text, setText] = useState(initial.text)
  const [saving, setSaving] = useState(false)

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    setSaving(true)
    const ok = await onSubmit(title, text)
    setSaving(false)
    if (ok && !onCancel) { setTitle(''); setText('') }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <label className="block">
        <span className="block text-xs text-gray-600 mb-1">Title (optional)</span>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={MAX_PRESET_TITLE_LENGTH}
          className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
      </label>
      <label className="block">
        <span className="block text-xs text-gray-600 mb-1">Warning text</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          maxLength={MAX_PRESET_TEXT_LENGTH}
          className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm resize-y focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
      </label>
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={saving || !text.trim()}
          className="px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 disabled:opacity-50"
        >
          {saving ? 'Saving…' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="px-4 py-2 bg-gray-100 text-gray-700 text-sm rounded-lg hover:bg-gray-200">
            Cancel
          </button>
        )}
      </div>
    </form>
  )
}

function ImportSection({ instanceUrl, onImported }: { instanceUrl: string; onImported: () => void }) {
  const [json, setJson] = useState('')
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ added: number; skipped: number } | null>(null)

  const handleImport = async () => {
    setError('')
    setResult(null)
    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch {
      setError('That is not valid JSON. Paste exactly what the snippet copied.')
      return
    }
    const checked = validateImport(parsed)
    if ('error' in checked) {
      setError(checked.error)
      return
    }
    setImporting(true)
    const { error: failure, ...counts } = await importWarningPresets(checked.presets)
    setImporting(false)
    onImported()
    if (failure) {
      // The text stays, so importing again picks up where it stopped.
      setError(counts.added > 0 ? `${failure} (${counts.added} imported before the error; importing again skips them)` : failure)
      return
    }
    setResult(counts)
    setJson('')
  }

  return (
    <details className="bg-white border border-gray-200 rounded-xl p-4 mb-4">
      <summary className="text-sm font-semibold text-gray-900 cursor-pointer">Import from Mastodon</summary>
      <div className="mt-3 space-y-3 text-sm text-gray-700">
        <p>Mastodon has no API for warning presets, so they are copied out of its admin pages with a short script:</p>
        <ol className="list-decimal pl-5 space-y-1">
          <li>
            Open{' '}
            <a href={`${instanceUrl}/admin/warning_presets`} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">
              Warning presets on Mastodon ↗
            </a>{' '}
            while signed in as an admin.
          </li>
          <li>Open the browser's developer console (F12, then the Console tab).</li>
          <li>Paste the script below and press Enter. Your browser may first ask you to type <code>allow pasting</code>.</li>
          <li>The presets are copied to your clipboard. Paste them in the box below.</li>
        </ol>
        <div className="relative">
          <pre className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-xs overflow-x-auto max-h-48">{EXPORT_SNIPPET}</pre>
          <CopyResultsButton
            className="absolute top-2 right-2 p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-white transition-colors"
            getText={() => EXPORT_SNIPPET}
          />
        </div>
        <p className="text-xs text-gray-500">Works in Chrome and Firefox. Safari's console has no <code>copy()</code>.</p>
        <textarea
          value={json}
          onChange={(e) => setJson(e.target.value)}
          rows={5}
          placeholder='[{ "title": "…", "text": "…" }]'
          className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono resize-y focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        {error && <ApiErrorMessage error={error} />}
        {result && (
          <p className="text-green-700">
            Imported {result.added} preset{result.added === 1 ? '' : 's'}
            {result.skipped > 0 && `, skipped ${result.skipped} already here`}.
          </p>
        )}
        <button
          onClick={handleImport}
          disabled={importing || !json.trim()}
          className="px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 disabled:opacity-50"
        >
          {importing ? 'Importing…' : 'Import presets'}
        </button>
      </div>
    </details>
  )
}

export default function WarningPresetsTab({ instanceUrl }: { instanceUrl: string }) {
  const [presets, setPresets] = useState<WarningPreset[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)

  const load = useCallback(async () => {
    try {
      setPresets(await fetchWarningPresets())
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load warning presets')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // After a change: refresh this list, and the modals' copy here and in other tabs.
  const changed = async () => {
    invalidateWarningPresets()
    await load()
  }

  const create = async (title: string, text: string) => {
    try {
      await apiSend('/api/warning-presets', { method: 'POST', json: { title, text } })
      await changed()
      return true
    } catch (err) {
      alertApiError(err, 'Failed to add preset')
      return false
    }
  }

  const update = async (id: number, title: string, text: string) => {
    try {
      await apiSend(`/api/warning-presets/${id}`, { method: 'PUT', json: { title, text } })
      setEditingId(null)
      await changed()
      return true
    } catch (err) {
      alertApiError(err, 'Failed to save preset')
      return false
    }
  }

  const remove = async (preset: WarningPreset) => {
    if (!confirm(`Delete the preset "${presetLabel(preset)}"?`)) return
    try {
      await apiSend(`/api/warning-presets/${preset.id}`, { method: 'DELETE' })
      await changed()
    } catch (err) {
      alertApiError(err, 'Failed to delete preset')
    }
  }

  return (
    <div>
      <div className="mb-4">
        <h2 className="text-xl font-bold text-gray-900">Warning Presets</h2>
        <p className="text-sm text-gray-500 mt-1">
          Reusable warning texts you can pick when silencing, freezing or suspending an account.
          They are stored in Fediponics, separately from Mastodon's own presets.
        </p>
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-4 mb-4">
        <p className="text-sm font-semibold text-gray-900 mb-3">Add preset</p>
        <PresetForm initial={{ title: '', text: '' }} submitLabel="Add preset" onSubmit={create} />
        <div className="mt-4 text-xs text-gray-600">
          <p className="mb-1">
            Presets can include these variables. They're filled in when you pick the preset, so you can check the text before sending.
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {WARNING_VARIABLES.map(v => (
              <Fragment key={v.name}>
                <dt><code className="text-gray-800">{`{${v.name}}`}</code></dt>
                <dd>{v.description}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      </div>

      <ImportSection instanceUrl={instanceUrl} onImported={load} />

      {error && <ApiErrorMessage error={error} />}
      {loading ? (
        <div className="text-center py-12 text-gray-400">Loading presets...</div>
      ) : presets.length === 0 ? (
        <div className="text-center py-12 text-gray-400">No warning presets yet.</div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl divide-y divide-gray-100">
          {presets.map(p => (
            <div key={p.id} className="p-4">
              {editingId === p.id ? (
                <PresetForm
                  initial={{ title: p.title, text: p.text }}
                  submitLabel="Save"
                  onSubmit={(title, text) => update(p.id, title, text)}
                  onCancel={() => setEditingId(null)}
                />
              ) : (
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0">
                    {p.title && <p className="text-sm font-semibold text-gray-900">{p.title}</p>}
                    <p className="text-sm text-gray-700 whitespace-pre-wrap break-words">{p.text}</p>
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <button onClick={() => setEditingId(p.id)} className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200">
                      Edit
                    </button>
                    <button onClick={() => remove(p)} className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100">
                      Delete
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
