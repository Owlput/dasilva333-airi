import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Each fixture folder logs EXECUTION into its own activity.log (or the
// scenario directory via PLUGIN_ACTIVITY_DIR) — the presence of an EXEC line is
// the empirical proof that BYTES RAN, which discovery and boot must not do
// (§5.2, §5.4). Distinct folder paths also defeat the ESM module cache so
// repeated scenarios import fresh.
const here = dirname(fileURLToPath(import.meta.url))
const base = process.env.PLUGIN_ACTIVITY_DIR ?? here
const record = line => appendFileSync(join(base, 'activity.log'), `${line}\n`)

record(`EXEC greeter ${process.pid}`)

let handshakeCount = 0

// The chat SDK's own entrypoint vocabulary; the platform never sees this name.
export function registerChat(api) {
  handshakeCount += 1
  record(`HANDSHAKE greeter attempt-${handshakeCount}`)
  return {
    send(text) {
      record(`CHAT greeter ${text}`)
      return `hello ${text}`
    },
  }
}
