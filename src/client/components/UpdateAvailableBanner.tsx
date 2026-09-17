export default function UpdateAvailableBanner({ onRefresh }: { onRefresh: () => void }) {
  return (
    <div className="fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-lg bg-gray-900 text-white text-sm px-4 py-3 shadow-xl">
      <span>A new version is available.</span>
      <button
        onClick={onRefresh}
        className="px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 font-medium"
      >
        Refresh
      </button>
    </div>
  )
}
