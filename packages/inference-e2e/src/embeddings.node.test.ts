/**
 * The local embedding model on Node's execution provider, with the same fixture
 * documents and queries as `embeddings.browser.test.ts`.
 *
 * The browser suite proves the whole search stack: the worker entry spawns across
 * a package boundary, `configureOrt()` makes ONNX Runtime load the bundled wasm,
 * and the *worker's* policy runs — BM25 alongside vectors, quantised persistence,
 * removal. This suite proves the half that is the model: the same
 * `Xenova/bge-small-en-v1.5` weights through `pipeline('feature-extraction')` on
 * `onnxruntime-node`, so a regression in the model file, the pooling or the
 * normalisation is caught without a browser, and the ranking the memory search
 * depends on is measured against the model itself rather than the worker around it.
 *
 * Worker policy is deliberately not re-implemented here. A second BM25 in a test
 * file would be a copy of the thing under test, not a check on it.
 */

import { pipeline } from '@huggingface/transformers'
import { beforeAll, describe, expect, it } from 'vitest'

import { EMBEDDING_DIMENSIONS, FIXTURE_DOCUMENTS, QUERIES } from './documents'
import { NODE_DEVICE_OPTIONS } from './support/node-device'
import { stamp } from './support/provider'

const MODEL_ID = 'Xenova/bge-small-en-v1.5'

// `any`, as in the worker: resolving the generic return type of
// `pipeline('feature-extraction')` against a declared `FeatureExtractionPipeline`
// exceeds tsc's union budget in this package (TS2590).
let extractor: any
let queryVector: number[] = []
const vectors = new Map<string, number[]>()

/** Mean-pooled and normalised, exactly the call the worker makes. */
async function embed(text: string): Promise<number[]> {
  const output = await extractor(text, { pooling: 'mean', normalize: true })
  try {
    return Array.from(output.data as Float32Array)
  }
  finally {
    // The output tensor holds an ORT buffer; a run that embeds every fixture
    // would otherwise keep all of them alive until the file ends.
    output.dispose?.()
  }
}

function cosine(a: number[], b: number[]): number {
  let dot = 0
  let magnitudeA = 0
  let magnitudeB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    magnitudeA += a[i] * a[i]
    magnitudeB += b[i] * b[i]
  }
  return dot / Math.sqrt(magnitudeA * magnitudeB)
}

/** Every fixture document, by descending cosine similarity to `vector`. */
function rank(vector: number[]): Array<{ id: string, score: number }> {
  return [
    ...vectors.entries(),
  ]
    .map(([id, embedding]) => ({
      id,
      score: cosine(vector, embedding),
    }))
    .sort((a, b) => b.score - a.score)
}

beforeAll(async () => {
  const startedAt = Date.now()
  // No `device` of its own: `NODE_DEVICE_OPTIONS` picks the provider (DirectML
  // pinned to a specific adapter with `AIRI_E2E_GPU=1`, CPU otherwise). The
  // browser suite is what proves the WebGPU/WASM negotiation above it.
  extractor = await pipeline('feature-extraction', MODEL_ID, NODE_DEVICE_OPTIONS)
  stamp('bge-small pipeline ready', startedAt)

  for (const document of FIXTURE_DOCUMENTS)
    vectors.set(document.id, await embed(document.fact ?? ''))
  stamp(`embedded ${vectors.size} fixture documents`, startedAt)

  queryVector = await embed(QUERIES.paraphrase)
})

describe('the embedding model on onnxruntime-node', () => {
  it('answers with unit-normalised vectors of the model\'s width', () => {
    for (const vector of [
      queryVector,
      ...vectors.values(),
    ]) {
      expect(vector).toHaveLength(EMBEDDING_DIMENSIONS)
      expect(vector.every(value => Number.isFinite(value))).toBe(true)

      // `pooling: 'mean', normalize: true` is what layered memory relies on: the
      // cosine similarity it computes downstream is only a dot product because of it.
      const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
      expect(magnitude).toBeGreaterThan(0.99)
      expect(magnitude).toBeLessThan(1.01)
    }
  })

  it('ranks the document a paraphrase describes first', () => {
    // The query shares no content word with the document it has to find ("buy a
    // replacement" vs "stopped heating and was replaced"), so only a real
    // embedding can put it first.
    const ranked = rank(queryVector)
    expect(ranked[0].id).toBe('kettle')

    const scores = ranked.map(hit => hit.score)
    expect(scores).toEqual([...scores].sort((a, b) => b - a))
  })

  it('puts the paraphrase target clearly above the unrelated document', () => {
    const scores = new Map(rank(queryVector).map(hit => [hit.id, hit.score]))
    expect(scores.get('kettle')!).toBeGreaterThan(scores.get('deadline')!)
  })

  it('places the document that names the keyword first', async () => {
    // The browser suite proves BM25 catches a proper noun; this is the same
    // property from the model's side, so a query the embeddings blur but the
    // keyword index catches is not mistaken for a model regression.
    const keywordVector = await embed(QUERIES.keyword)
    expect(rank(keywordVector)[0].id).toBe('cat')
  })

  it('is deterministic for the same text', async () => {
    const again = await embed(QUERIES.paraphrase)
    const worst = Math.max(...again.map((value, index) => Math.abs(value - queryVector[index])))
    expect(worst).toBeLessThan(1e-6)
  })
})
