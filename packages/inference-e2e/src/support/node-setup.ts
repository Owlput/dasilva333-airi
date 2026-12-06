/**
 * Per-file Node setup: point transformers at the shared disk cache.
 *
 * The browser setup (`browser-setup.ts`) clears origin storage, installs the
 * request router and probes the adapter — none of that exists here. The one thing
 * both modes need is that weights come from `model-cache/` rather than the
 * network, and on Node that is `env` configuration instead of routing. The cache
 * itself lives in `@proj-airi/inference-sdk/node-model-cache`, beside the URL →
 * path mapping the browser router also uses, so both halves read one tree.
 */

import { env } from '@huggingface/transformers'
import { configureTransformersModelCache, createDiskModelCache } from '@proj-airi/inference-sdk/node-model-cache'

import { MODEL_CACHE_DIR } from './model-cache'
import { describeNodeDevice } from './node-device'

const cache = createDiskModelCache({
  root: MODEL_CACHE_DIR,
  onRecord: (record) => {
    console.info(`[inference-e2e] cached ${record.file} (${Math.round(record.bytes / 1024)} kB, ${record.ms} ms, node)`)
  },
})

configureTransformersModelCache(env, cache)

console.info(`[inference-e2e] node model cache installed: weights are read from model-cache/, not the network (device: ${describeNodeDevice()})`)
