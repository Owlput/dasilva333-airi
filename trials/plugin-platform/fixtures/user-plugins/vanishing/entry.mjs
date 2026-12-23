import process from 'node:process'

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const base = process.env.PLUGIN_ACTIVITY_DIR ?? here
mkdirSync(base, { recursive: true })
const record = line => appendFileSync(join(base, 'activity.log'), `${line}\n`)

record('EXEC vanishing')

export function registerChat() {
  record('HANDSHAKE vanishing')
  return {
    send(text) {
      record(`CHAT vanishing ${text}`)
      return text
    },
  }
}
