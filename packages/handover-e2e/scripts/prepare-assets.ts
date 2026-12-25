/**
 * Fixture staging, OUTSIDE the test lifecycle: `pnpm -F @proj-airi/handover-e2e assets`.
 *
 * The suite boots fast and deterministically because globalSetup only reads staged bytes. Direct
 * assets download once from their authoritative URLs. The Spine/MMD samples reuse an already
 * downloaded driver `.fixtures/` cache when present; otherwise they go through the same catalog
 * `downloadModel` the pickers call. Downloads get the network's clock, tests get the suite's.
 * Re-running is cheap: everything already in `.fixtures/` is reused, never refetched.
 */

import { access, copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { downloadModel as downloadMMDModel, MMD_MODEL_GENE_LIGHT } from '../../model-driver-mmd/src/catalog'
import { downloadModel as downloadSpineModel, SPINE_MODEL_SPINEBOY } from '../../model-driver-spine/src/catalog'
import { ensureLive2DFixtures, FIXTURES_DIR } from '../src/support/fixture-server'

await ensureLive2DFixtures()

const repoRoot = resolve(import.meta.dirname, '../../..')

async function ensureDriverSample(fileName: string, driver: string, download: () => Promise<File>): Promise<void> {
  const target = join(FIXTURES_DIR, fileName)
  try {
    await access(target)
    console.info(`[handover-e2e] ${fileName}: reused .fixtures/${fileName}`)
    return
  }
  catch {}

  const driverCache = join(repoRoot, 'packages', `model-driver-${driver}`, '.fixtures', fileName)
  try {
    await access(driverCache)
    await mkdir(FIXTURES_DIR, { recursive: true })
    await copyFile(driverCache, target)
    console.info(`[handover-e2e] ${fileName}: copied from the driver sample cache`)
    return
  }
  catch {}

  const file = await download()
  await writeFile(target, new Uint8Array(await file.arrayBuffer()))
  console.info(`[handover-e2e] ${fileName}: downloaded ${(file.size / 1024).toFixed(0)} KB into .fixtures`)
}

await ensureDriverSample(SPINE_MODEL_SPINEBOY.fileName, 'spine', () => downloadSpineModel(SPINE_MODEL_SPINEBOY))
await ensureDriverSample(MMD_MODEL_GENE_LIGHT.fileName, 'mmd', () => downloadMMDModel(MMD_MODEL_GENE_LIGHT))
