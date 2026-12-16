import process from 'node:process'

// Embeds the built worker bundle (dist/index.mjs) as a string module so the
// deployer can inline it into Cloudflare Workers. Same logic as the former
// inline `node -e "..."` build step, extracted for shell-escape safety (pnpm 12).
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const code = readFileSync(join(process.cwd(), 'dist', 'index.mjs'), 'utf8')
writeFileSync(join(process.cwd(), 'src', 'bundle-code.ts'), `export const BUNDLED_WORKER_SCRIPT = ${JSON.stringify(code)};\n`)
