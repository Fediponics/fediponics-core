/// <reference types="node" />
import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'

afterEach(cleanup)

// Silences '[auth] INSTANCE_DOMAIN is not set' console noise from every test
// that builds a single-instance app via buildTestApp()/createCoreApp()
// without caring about the single-instance lock itself — the large majority
// of server route tests. Tests that specifically exercise the lock (e.g.
// auth-routes.test.ts, create-app.test.ts's reconcileSingleInstance suite)
// already set/delete process.env.INSTANCE_DOMAIN themselves immediately
// before building their app, so this default never affects their assertions
// — it only fills the gap for tests that never touch the var at all.
if (!process.env.INSTANCE_DOMAIN) process.env.INSTANCE_DOMAIN = 'test.social'

// HMAC secrets are stored encrypted, so any test touching a hashed cache needs a key.
if (!process.env.FEDIPONICS_ENCRYPTION_KEY) process.env.FEDIPONICS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')
