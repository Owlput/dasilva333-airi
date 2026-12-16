import process from 'node:process'

// Creates the empty bundle-code stub before typechecking when the worker bundle
// has not been built yet (the real content is emitted by emit-bundle-code.mjs).
// Lives as a file because pnpm 12's script shell collapses the `\'` escapes of the
// previous inline `node -e "..."` form on Windows.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const target = join(process.cwd(), 'src', 'bundle-code.ts')
if (!existsSync(target)) {
  writeFileSync(target, 'export const BUNDLED_WORKER_SCRIPT = \'\';\n')
}
