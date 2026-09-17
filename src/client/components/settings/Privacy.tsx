import { useState } from 'react'

export default function Privacy() {
  const [demoMode, setDemoMode] = useState(() => {
    try { return localStorage.getItem('demoMode') === '1' } catch { return false }
  })

  const handleToggleDemoMode = () => {
    const next = !demoMode
    setDemoMode(next)
    try { localStorage.setItem('demoMode', next ? '1' : '0') } catch { /* ignore */ }
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200">
      <div className="p-6">
        <h3 className="font-medium text-gray-900 mb-1">Privacy</h3>
        <p className="text-sm text-gray-500 mb-4">
          Blur email addresses in your browser throughout the app.
          Useful for demos, video conferencing, or working in public places.
        </p>
        <button
          onClick={handleToggleDemoMode}
          className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${demoMode ? 'text-white bg-indigo-600 hover:bg-indigo-700' : 'text-indigo-600 border border-indigo-300 hover:bg-indigo-50'}`}
        >
          {demoMode ? 'Blur email mode: ON' : 'Blur email mode: OFF'}
        </button>
      </div>
    </div>
  )
}
