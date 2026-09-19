#!/usr/bin/env node
// Best-effort: free the given TCP ports before an e2e run, so a process left
// running by a previous crashed/interrupted run doesn't make this run
// silently attach to it instead of a fresh server. (vite.config.ts's
// strictPort turns exactly that situation into a loud "port already in use"
// failure instead of Vite silently drifting to a different port — this
// script is what keeps that failure from happening in the first place.)
//
// Tries a couple of common port-inspection tools in turn and gives up
// quietly if neither is available, mirroring the intent of a plain
// `fuser -k <port>/tcp 2>/dev/null; true` without hard-depending on fuser,
// which isn't installed everywhere (e.g. some minimal containers/sandboxes).
import { execSync } from 'node:child_process'

const ports = process.argv.slice(2)

for (const port of ports) {
  if (run(`fuser -k ${port}/tcp`)) continue
  const pids = output(`lsof -ti tcp:${port}`)
  if (pids) run(`kill -9 ${pids.split('\n').join(' ')}`)
}

function run(cmd) {
  try {
    execSync(cmd, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function output(cmd) {
  try {
    return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return ''
  }
}
