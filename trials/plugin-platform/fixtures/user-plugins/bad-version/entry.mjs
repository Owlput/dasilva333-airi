import process from 'node:process'

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const base = process.env.PLUGIN_ACTIVITY_DIR ?? here
mkdirSync(base, { recursive: true })

// This line must NEVER appear: incompatible manifests load no bytes regardless
// of enablement or developer override (§4.2, §7.4).
appendFileSync(join(base, 'activity.log'), `EXEC bad-version ${process.pid}\n`)

export function registerChat() {
  return {
    send: t => t,
  }
}
