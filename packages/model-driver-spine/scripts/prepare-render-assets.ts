/**
 * Stage the Spine render e2e's sample: `pnpm -F @proj-airi/model-driver-spine assets`.
 *
 * Download is NOT part of the test run. This script obtains the bytes once through the same catalog
 * `downloadModel` the picker calls and writes them to the gitignored `.fixtures/` directory; the browser lane
 * only reads the cached archive. Re-running is cheap — an existing file is reused, never refetched.
 */
import { access, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { downloadModel, SPINE_DOWNLOADABLE_MODELS } from '../src/catalog'

const target = join(import.meta.dirname, '..', '.fixtures', 'spineboy-4.2.zip')

try {
  await access(target)
  console.info(`[spine] render sample already cached: ${target}`)
}
catch {
  console.info('[spine] downloading the Spineboy 4.2 sample…')
  const file = await downloadModel(SPINE_DOWNLOADABLE_MODELS[0])
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, new Uint8Array(await file.arrayBuffer()))
  console.info(`[spine] cached ${file.name} (${file.size} bytes): ${target}`)
}
