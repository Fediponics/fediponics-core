// Rate-limit budget for the public fetches a logged-out page makes on every
// load (/auth/signup-mode, and any an edition adds), kept in one place so they stay in step.
export const PUBLIC_PAGE_FETCH_LIMIT = {
  windowMs: 15 * 60 * 1000,
  max: 300,
} as const
