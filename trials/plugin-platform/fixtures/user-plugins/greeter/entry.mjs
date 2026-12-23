import process from 'node:process'

import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Each fixture logs execution to its own activity.log (or PLUGIN_ACTIVITY_DIR).
// An EXEC line proves bytes ran, which discovery and boot must not do
// (§5.2, §5.4). Unique paths also avoid the ESM cache.
const here = dirname(fileURLToPath(import.meta.url))
const base = process.env.PLUGIN_ACTIVITY_DIR ?? here
const record = line => appendFileSync(join(base, 'activity.log'), `${line}\n`)

record(`EXEC greeter ${process.pid}`)

let handshakeCount = 0

// The chat SDK's own entrypoint vocabulary; the platform never sees this name.
export function registerChat(_api) {
  handshakeCount += 1
  record(`HANDSHAKE greeter attempt-${handshakeCount}`)
  return {
    send(text) {
      record(`CHAT greeter ${text}`)
      return `hello ${text}`
    },
  }
}
