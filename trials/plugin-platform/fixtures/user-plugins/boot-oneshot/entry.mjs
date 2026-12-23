import process from 'node:process'

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const base = process.env.PLUGIN_ACTIVITY_DIR ?? here
mkdirSync(base, { recursive: true })
const record = line => appendFileSync(join(base, 'activity.log'), `${line}\n`)

record(`EXEC boot-oneshot ${process.pid}`)

export function registerChat() {
  record('HANDSHAKE boot-oneshot')
  return {
    send(text) {
      record(`CHAT boot-oneshot ${text}`)
      return `tick ${text}`
    },
  }
}
