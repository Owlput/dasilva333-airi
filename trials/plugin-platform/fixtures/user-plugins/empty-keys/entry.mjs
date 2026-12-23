import process from 'node:process'

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const base = process.env.PLUGIN_ACTIVITY_DIR ?? here
mkdirSync(base, { recursive: true })

// Must never execute: invalid manifests are listed, not loaded (§4.2).
appendFileSync(join(base, 'activity.log'), `EXEC empty-keys ${process.pid}\n`)
