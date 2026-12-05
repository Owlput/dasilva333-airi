/**
 * The local embedding engine, end to end.
 *
 * What runs here is not a mock of anything: a real Chromium spawns the real
 * worker entry (`new Worker(new URL('./worker.ts', import.meta.url))`), that
 * worker downloads `Xenova/bge-small-en-v1.5` from Hugging Face, and
 * `configureOrt()` makes ONNX Runtime load the `.wasm` artifact the bundler
 * emitted instead of the CDN copy transformers.js would have fetched.
 *
 * That combination is the one thing no other suite can prove. The build proves
 * the artifacts are emitted; these suites prove they are *consumable* — that the
 * object form of `env.wasm.wasmPaths` resolves at run time, that the worker
 * spawns across a package boundary, and that a real model produces vectors with
 * the shape and orientation the memory search depends on.
 */

import type { EmbeddingDocument } from './documents'

import { configureEmbeddingStatusSink, searchWorker } from '@proj-airi/inference-transformers/embeddings'
import { beforeAll, describe, expect, it } from 'vitest'

import { EMBEDDING_DIMENSIONS, FIXTURE_DOCUMENTS, QUERIES } from './documents'
import { warmTransformersCache } from './warm-model-cache'

let indexedCount = 0

function stamp(label: string, startedAt: number) {
  console.warn(`[e2e] ${label} (+${Date.now() - startedAt}ms)`)
}

beforeAll(async () => {
  // The client's whole lifecycle is invisible otherwise: the model download, the
  // wasm compile and the device it settled on all report through this sink.
  configureEmbeddingStatusSink((modelId, update) => {
    console.warn(`[e2e] engine status: ${modelId} ${JSON.stringify(update)}`)
  })

  const startedAt = Date.now()
  const cache = await warmTransformersCache()
  const seeded = cache.seeded.map(entry => `${entry.file} from ${entry.source}`).join(', ')
  console.warn(`[e2e] model cache: ${cache.reused.length} reused (${cache.reused.join(', ') || 'none'})`)
  if (seeded)
    console.warn(`[e2e] model cache seeded: ${seeded}`)
  stamp('model cache warm', startedAt)

  await searchWorker.init()
  stamp('worker answered init', startedAt)

  // One load, one wasm compile: every case below reads the same resident model.
  indexedCount = await searchWorker.index(FIXTURE_DOCUMENTS)
  stamp(`indexed ${indexedCount} documents`, startedAt)
})

describe('the resident embedding model', () => {
  it('indexes every fixture document', () => {
    expect(indexedCount).toBe(FIXTURE_DOCUMENTS.length)
  })

  it('answers with a unit-normalised vector of the model\'s width', async () => {
    const results = await searchWorker.search(QUERIES.paraphrase, 3)
    const vector = results.queryVector as number[]

    expect(vector).toHaveLength(EMBEDDING_DIMENSIONS)
    expect(vector.every(value => Number.isFinite(value))).toBe(true)

    // `pooling: 'mean', normalize: true` is what layered memory relies on: the
    // cosine similarity it computes downstream is only a dot product because of it.
    const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
    expect(magnitude).toBeGreaterThan(0.99)
    expect(magnitude).toBeLessThan(1.01)
  })

  it('ranks the semantically related document first for a paraphrase', async () => {
    // The query shares no content word with the document it has to find
    // ("buy a replacement" vs "stopped heating and was replaced"), so only a real
    // embedding can put it first — a keyword index cannot.
    const results = await searchWorker.search(QUERIES.paraphrase, 3)
    const hits = results.vectorHits as Array<{ id: string, score: number }>

    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0].id).toBe('kettle')

    const scores = hits.map(hit => hit.score)
    const descending = [...scores].sort((a, b) => b - a)
    expect(scores).toEqual(descending)
  })

  it('still answers on exact keyword overlap alone', async () => {
    // The BM25 half of the ranking is what catches names and identifiers, which
    // embeddings blur. Both halves have to survive the real model load.
    const results = await searchWorker.search(QUERIES.keyword, 3)
    const hits = results.keywordHits as Array<{ id: string, score: number }>

    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0].id).toBe('cat')
  })

  it('returns only the candidate documents, never their vectors', async () => {
    // Shipping 384 floats per candidate back over postMessage is megabytes of
    // structured clone per search; the worker deliberately returns the query
    // vector instead.
    const results = await searchWorker.search(QUERIES.paraphrase, 3)
    const documents = results.documents as Array<Record<string, unknown>>

    expect(documents.length).toBeGreaterThan(0)
    for (const document of documents) {
      expect(document).not.toHaveProperty('embedding')
      expect(typeof document.content).toBe('string')
    }
  })

  it('persists quantised vectors, and no vector at all for a raw turn', async () => {
    const snapshot = await searchWorker.persist() as { documents: EmbeddingDocument[] }

    expect(snapshot.documents).toHaveLength(FIXTURE_DOCUMENTS.length)

    for (const document of snapshot.documents) {
      // Token caches are derived state and are rebuilt on hydrate.
      expect(document).not.toHaveProperty('tokens')
      expect(document).not.toHaveProperty('tokenFreqs')

      if (document.kind === 'raw_turn') {
        // Chat turns are the largest and lowest-value set: they are re-embedded
        // lazily on the next index cycle rather than stored.
        expect(document).not.toHaveProperty('embedding')
        continue
      }

      expect(document.embedding).toHaveLength(EMBEDDING_DIMENSIONS)
      for (const value of document.embedding!) {
        // Four decimal places, quantised in the worker to keep the snapshot small.
        expect(Math.abs(Math.round(value * 10_000) / 10_000 - value)).toBeLessThan(1e-9)
      }
    }
  })

  it('drops a removed document from every later search', async () => {
    await searchWorker.remove('deadline')

    const results = await searchWorker.search(QUERIES.keywordRemoved, 3)
    const documents = results.documents as Array<{ id: string }>

    expect(documents.every(document => document.id !== 'deadline')).toBe(true)
  })
})
