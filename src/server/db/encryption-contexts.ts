// The context (AES-GCM associated data) each encrypted column is sealed with,
// so a value copied into another row or column no longer decrypts. Renaming
// one orphans every value stored under it.

export const tokenContext = (tokenId: string) => `tokens.access_token:${tokenId}`

// Shared by client_secret and prev_client_secret: updateInstanceCredentials moves one into the other in SQL.
export const instanceAppSecretContext = (instanceId: string) => `instances.client_secret:${instanceId}`

// Key first: it has no colon, while the URL does.
export const instanceSettingContext = (key: string, instanceUrl: string) => `instance_settings:${key}:${instanceUrl}`

// Per instance, not per channel: a channel's id doesn't exist until it is inserted.
export const notificationChannelContext = (instanceId: string, column: 'webhook_url' | 'config') =>
  `notification_channels.${column}:${instanceId}`

export const appSettingContext = (key: string) => `app_settings:${key}`
