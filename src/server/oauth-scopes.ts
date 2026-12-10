// The Mastodon OAuth scopes this app asks for. Granular read scopes, not
// `read`: that would also cover the moderator's own notifications,
// bookmarks, lists and the like, which nothing here uses.

// What a plain sign-in gets; write needs an explicit /auth/elevate.
export const READ_SCOPES = 'read:accounts read:statuses admin:read'
// write:reports files user reports, which admin:write doesn't cover.
export const FULL_SCOPES = 'read:accounts read:statuses read:search write:statuses write:media write:reports admin:read admin:write'
