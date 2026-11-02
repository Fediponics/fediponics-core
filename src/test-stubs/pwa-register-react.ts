// Stands in for vite-plugin-pwa's virtual module, which only exists in the app build.
export function useRegisterSW(): { updateServiceWorker: (reloadPage?: boolean) => Promise<void> } {
  return { updateServiceWorker: async () => {} }
}
