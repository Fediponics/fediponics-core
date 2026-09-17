import 'dotenv/config'
import { createCoreApp, startServer } from './create-app.js'

// OSS server entry point: the core moderation app with no SaaS extensions.
// `dotenv/config` is imported first so a local .env (FEDIPONICS_ENCRYPTION_KEY,
// DB_PATH, PORT, …) is loaded before any module reads process.env.
const app = createCoreApp()
await startServer(app)
