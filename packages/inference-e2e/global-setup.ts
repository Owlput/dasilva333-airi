/**
 * Prepares the disk cache and reports what it holds, so a cold run announces
 * itself instead of looking slow for no reason.
 *
 * Nothing is downloaded here on purpose. The router
 * (`src/support/commands.ts`) records every model file the engines actually ask
 * for, which is why this suite has no list of files to keep in sync: the cache
 * is populated by the browser that needs it, and a second run reads it from
 * disk. A Node pre-download would have to guess the same URLs the engines
 * build — and guess wrong the moment an engine changes a dtype or a revision.
 */

import { mkdir, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { MODEL_CACHE_DIR } from './src/support/model-cache'

async function sizeOf(directory: string): Promise<{ files: number, bytes: number }> {
  let files = 0
  let bytes = 0
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  }
  catch {
    return { files, bytes }
  }
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      const nested = await sizeOf(path)
      files += nested.files
      bytes += nested.bytes
      continue
    }
    files += 1
    bytes += (await stat(path)).size
  }
  return { files, bytes }
}

export default async function setup(): Promise<void> {
  await mkdir(MODEL_CACHE_DIR, { recursive: true })

  const { files, bytes } = await sizeOf(MODEL_CACHE_DIR)
  if (files === 0)
    console.info('[inference-e2e] model cache is empty: this run downloads every model file it needs and keeps it')
  else
    console.info(`[inference-e2e] model cache: ${files} files, ${Math.round(bytes / 1024 / 1024)} MB in ${MODEL_CACHE_DIR}`)
}
