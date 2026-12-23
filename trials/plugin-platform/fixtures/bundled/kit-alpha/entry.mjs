import process from 'node:process'

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const base = process.env.PLUGIN_ACTIVITY_DIR ?? here
mkdirSync(base, { recursive: true })
const record = line => appendFileSync(join(base, 'activity.log'), `${line}\n`)

// Bundled, enabled-by-default — but this line must NOT appear at boot unless
// boot opt-in was granted (§5.4: enabled is permission, not a promise of
// execution).
record('EXEC kit-alpha')

export function registerChat() {
  record('HANDSHAKE kit-alpha chat')
  return {
    send(text) {
      record(`CHAT kit-alpha ${text}`)
      return `bundled ${text}`
    },
  }
}

export function exportTelemetry(api) {
  record('HANDSHAKE kit-alpha telemetry')
  return {
    capabilities: ['spark'],
    // §8.3 plugin-defined refresh, declared in the TELEMETRY SDK's own
    // vocabulary: this kit survives a devtools reload without re-negotiating.
    refresh: 'hot',
    emit() { api.emit('spark', { seq: 1 }) },
  }
}
