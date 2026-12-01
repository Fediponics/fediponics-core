import 'dotenv/config'
import { createCoreApp, startServer } from './create-app.js'
import { registerRemoteSignalsHook } from './signals-remote-hook.js'

// OSS server entry point: the core moderation app with no SaaS extensions.
// `dotenv/config` is imported first so a local .env (FEDIPONICS_ENCRYPTION_KEY,
// DB_PATH, PORT, …) is loaded before any module reads process.env.
// Shared signals from Fediponics, when FEDIPONICS_API_KEY is set.
registerRemoteSignalsHook()
const app = createCoreApp()
await startServer(app)
