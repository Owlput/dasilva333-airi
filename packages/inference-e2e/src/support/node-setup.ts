/**
 * Per-file Node setup: point transformers at the shared disk cache.
 *
 * The browser setup (`browser-setup.ts`) clears origin storage, installs the
 * request router and probes the adapter — none of that exists here. What both
 * modes need is that weights come from `model-cache/` rather than the network,
 * and on Node that is `env` configuration instead of routing. The cache itself
 * lives in `./disk-model-cache`, beside the URL → path mapping the browser
 * router also uses, so both halves read one tree.
 *
 * Two bindings happen here, both because a Node run is a host:
 *
 * 1. **transformers' custom cache**, for the providers that load through it.
 * 2. **The runtime seam's model fetcher** (`@proj-airi/onnx-runner-node`), for the
 *    providers that build their own session from a URL. The Node package cannot
 *    fetch a Hugging Face URL by itself and stay warm, so the host answers that
 *    URL from the same disk tree — which is also what makes a flowmdm or laya
 *    session cost a localhost read instead of a download.
 */

import { env as processEnv } from 'node:process'

import { env } from '@huggingface/transformers'
import { configureOrt, describeNodeOrt } from '@proj-airi/onnx-runner-node'

import { configureTransformersModelCache, createDiskModelCache, downloadModelFile } from './disk-model-cache'
import { cachePathFor, MODEL_CACHE_DIR } from './model-cache'
import { describeNodeDevice, NODE_ACCELERATED_PROVIDER } from './node-device'

const cache = createDiskModelCache({
  root: MODEL_CACHE_DIR,
  onRecord: (record) => {
    console.info(`[inference-e2e] cached ${record.file} (${Math.round(record.bytes / 1024)} kB, ${record.ms} ms, node)`)
  },
})

configureTransformersModelCache(env, cache)

/**
 * Answer a model URL from the disk tree, downloading once on a miss.
 *
 * Mirrors what the browser router does with a redirect, and what the download
 * helper already does for the cache: bytes land in a `.part` file and are renamed
 * only once complete, so a killed run costs one download rather than leaving a
 * truncated model that every later run reads.
 */
async function fetchModelFromCache(url: string): Promise<Uint8Array> {
  const hit = await cache.match(url)
  if (hit)
    return new Uint8Array(await hit.arrayBuffer())

  const proxy = processEnv.AIRI_E2E_PROXY ?? processEnv.HTTPS_PROXY
  await downloadModelFile(url, cachePathFor(new URL(url)), { proxy })

  const stored = await cache.match(url)
  if (!stored)
    throw new Error(`[inference-e2e] ${url} downloaded but the cache does not serve it`)

  return new Uint8Array(await stored.arrayBuffer())
}

configureOrt({
  fetchModel: fetchModelFromCache,
  ...(NODE_ACCELERATED_PROVIDER
    ? { accelerated: NODE_ACCELERATED_PROVIDER }
    : {}),
})

console.info(`[inference-e2e] node model cache installed: weights are read from model-cache/, not the network (device: ${describeNodeDevice()})`)
console.info(`[inference-e2e] onnx runtime seam bound: ${describeNodeOrt()}`)
