/**
 * Laya's model stage, without a worker.
 *
 * The session, the tokenizer and the `decide` maths — everything that is ONNX
 * Runtime plus a tokenizer, and nothing that is Eventa. The worker
 * (`./worker.ts`) is now the thin shell around this module, which is what lets a
 * Node host drive the same bytes: a test imports this file instead of a copy of
 * it, and the shipping worker imports it too.
 *
 * The split follows the attention guard's `engine/vision.ts`, for the same
 * reason: a model stage that takes its provider from the runtime seam can run
 * wherever that seam is bound.
 *
 * Two things here are deliberately aware of their host's *storage*, not its
 * backend:
 *
 * - a session is built from bytes, which the browser keeps in Cache Storage — the
 *   only way a 414 MB entry survives a throwaway profile is to be re-read from
 *   disk rather than downloaded again;
 * - with no Cache Storage at all (a Node process), the bytes come from
 *   `ort.fetchModel`, which is the same call whose implementation the runtime
 *   seam swaps for a disk-backed one.
 *
 * Neither branch asks what runtime it is talking to, which is the property the
 * seam exists for. The cache *name* comes from `./engine`, so the settings page
 * that reports this cache and the worker that fills it cannot drift apart.
 */

import type { LayaDecideRequest, LoadStreamItem } from '@proj-airi/inference-sdk/contract'

import { AutoTokenizer } from '@huggingface/transformers'

import * as ort from '@proj-airi/onnx-runner'

import { LAYA_CACHE_NAME } from './engine'
import { decodeAnswers, QTYPES, renderOptions, serializeState, toInternal } from './prep'

export type LayaPrecision = 'int8' | 'fp16'
export type LayaBackend = 'wasm' | 'webgpu'

export const LAYA_HF_REPO = 'tozp/laya-onnx'
export const LAYA_INT8_MODEL_FILE = 'model_int8.onnx'
export const LAYA_FP16_MODEL_FILE = 'model_fp16.onnx'

/** What a loaded model stage is: the two things every decision needs. */
export interface LayaModelStage {
  session: ort.InferenceSession
  tokenizer: any
  precision: LayaPrecision
  backend: LayaBackend
}

/** One answer: a member of the question's declared vocabulary, plus its confidence. */
export interface LayaAnswer {
  type?: 'choice' | 'score' | 'noul'
  choice?: string
  score?: number
  confidence?: number
  probabilities?: Record<string, number>
  noul?: number
  legend?: Record<string, string>
}

/** What the worker reports for one decision, before the client narrows it. */
export interface LayaDecideResponse {
  model: string
  answers: Record<string, LayaAnswer>
  usage: { input_tokens: number, output_tokens: number }
  latency_ms: number
}

let activeSession: ort.InferenceSession | null = null
let activeBackend: LayaBackend | null = null
let activeTokenizer: any = null
let activePrecision: LayaPrecision | null = null
let runLock: Promise<unknown> = Promise.resolve()

// Bundled wasm artifacts (browser) or the host's provider policy (Node), one
// thread policy, one place — see `@proj-airi/onnx-runner`.
ort.configureOrt()

/** Cache Storage when this host has it; `null` otherwise, never an error. */
async function openCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined')
    return null
  return await caches.open(LAYA_CACHE_NAME)
}

async function downloadFile(fileName: string, onProgress?: (loaded: number, total: number) => void): Promise<Uint8Array> {
  const fileUrl = `https://huggingface.co/${LAYA_HF_REPO}/resolve/main/${fileName}`
  const cache = await openCache()
  const res = await fetch(fileUrl, { redirect: 'follow' })
  if (!res.ok || !res.body)
    throw new Error(`Failed to download ${fileName}: HTTP ${res.status}`)
  const total = Number(res.headers.get('content-length')) || 0
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done)
      break
    chunks.push(value)
    received += value.length
    onProgress?.(received, total)
  }
  const bytes = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  // NOTICE: a single Cache Storage entry this large (414 MB) is refused by
  // Chromium under a restricted profile with "Unexpected internal error", even
  // with `--unlimited-storage` and a quota several times the file. A *caching*
  // failure must not become a provider outage, so the caller builds the session
  // from these bytes; only the next run pays for the download again.
  try {
    await cache?.put(fileUrl, new Response(bytes, {
      headers: { 'content-length': String(received), 'content-type': 'application/octet-stream' },
    }))
  }
  catch (error) {
    console.warn(`[laya] could not cache ${fileName} (${(error as Error).message}); keeping it in memory only`)
  }
  return bytes
}

async function ensureSession(
  precision: LayaPrecision,
  targetEp: LayaBackend,
  emit?: (item: LoadStreamItem) => void,
): Promise<ort.InferenceSession> {
  if (activeSession && activePrecision === precision && activeBackend === targetEp)
    return activeSession
  if (activeSession && (activePrecision !== precision || activeBackend !== targetEp)) {
    activeSession = null
    activeBackend = null
    activePrecision = null
  }
  if (activeSession)
    return activeSession

  ort.configureOrt()
  const targetFile = precision === 'fp16' ? LAYA_FP16_MODEL_FILE : LAYA_INT8_MODEL_FILE
  const fileUrl = `https://huggingface.co/${LAYA_HF_REPO}/resolve/main/${targetFile}`
  const cache = await openCache()
  const cached = cache ? await cache.match(fileUrl) : undefined
  let bytes: Uint8Array
  if (cached) {
    bytes = new Uint8Array(await cached.arrayBuffer())
  }
  else if (cache) {
    bytes = await downloadFile(targetFile, (loaded, total) => emit?.({
      kind: 'progress',
      payload: { phase: 'download', percent: total > 0 ? Math.round((loaded / total) * 100) : -1, message: targetFile, file: targetFile, loaded, total },
    }))
  }
  else {
    // No Cache Storage: the host owns where model bytes come from. In the Node
    // lane that is the disk cache the browser router also fills.
    bytes = await ort.fetchModel(fileUrl)
  }
  if (bytes.byteLength < 50_000_000) {
    await cache?.delete(fileUrl).catch(() => {})
    throw new Error(`Laya model is truncated (${bytes.byteLength} bytes). Evicted; retry load.`)
  }

  emit?.({ kind: 'progress', payload: { phase: 'compile', percent: -1, message: `Compiling ${targetFile} (${targetEp})...` } })
  const executionProviders: string[] = targetEp === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm']
  // NOTICE: fp16 ModernBERT trips SimplifiedLayerNormFusion at level 'all'
  // (GetIndexFromName: InsertedPrecisionFreeCast not found); 'basic' skips it.
  const optLevel: 'basic' | 'all' = precision === 'fp16' ? 'basic' : 'all'
  try {
    activeSession = await ort.InferenceSession.create(bytes, { executionProviders, graphOptimizationLevel: optLevel })
  }
  catch {
    activeSession = await ort.InferenceSession.create(bytes, { executionProviders, graphOptimizationLevel: 'disabled' })
  }
  activeBackend = targetEp
  activePrecision = precision
  return activeSession
}

async function ensureTokenizer(emit?: (item: LoadStreamItem) => void): Promise<any> {
  if (activeTokenizer)
    return activeTokenizer
  emit?.({ kind: 'progress', payload: { phase: 'download', percent: -1, message: 'Loading Laya tokenizer...' } })
  activeTokenizer = await AutoTokenizer.from_pretrained(LAYA_HF_REPO)
  return activeTokenizer
}

/** The precision a load request names; `int8` when it names neither. */
export function precisionFromPayload(payload?: { model?: string, dtype?: string }): LayaPrecision {
  const m = payload?.model ?? ''
  if (m.includes('fp16'))
    return 'fp16'
  const d = payload?.dtype ?? ''
  if (d.includes('fp16'))
    return 'fp16'
  return 'int8'
}

export interface LoadLayaModelOptions {
  precision: LayaPrecision
  backend: LayaBackend
  emit?: (item: LoadStreamItem) => void
}

/**
 * Build (or reuse) the resident model stage.
 *
 * Idempotent for the same precision and backend, which is what lets `decide` call
 * it unconditionally: the worker's load handler and every decision share one
 * session, and switching precision replaces it.
 */
export async function loadLayaModel(options: LoadLayaModelOptions): Promise<LayaModelStage> {
  const [session, tokenizer] = await Promise.all([
    ensureSession(options.precision, options.backend, options.emit),
    ensureTokenizer(options.emit),
  ])
  return { session, tokenizer, precision: options.precision, backend: options.backend }
}

/** Drop the resident stage. The host reclaims the runtime's memory. */
export function unloadLayaModel(): void {
  // NOTICE: ort exposes no session dispose; dropping refs lets the worker GC
  // tensors, while host.terminate() reclaims the WASM SAB itself.
  activeSession = null
  activeTokenizer = null
  activePrecision = null
  activeBackend = null
}

/**
 * Answer every question in one request.
 *
 * One forward pass: the questions are batched, each option is a marker position
 * the model scores, and the result is decoded back into one answer per question.
 */
export async function decideWithLayaModel(
  model: LayaModelStage,
  req: LayaDecideRequest,
): Promise<LayaDecideResponse> {
  const { session, tokenizer } = model
  const start = performance.now()

  const qids = Object.keys(req.questions)
  if (qids.length === 0)
    throw new Error('runLayaSystemOne: at least one question is required')

  const clsId = tokenizer.cls_token_id ?? 50281
  const sepId = tokenizer.sep_token_id ?? 50282
  const maskId = tokenizer.mask_token_id ?? 50284
  const padId = tokenizer.pad_token_id ?? 50283
  const maxLen = 512
  const headMaxLen = 192

  const encodeText = (txt: string): number[] => {
    const out = tokenizer(txt, { add_special_tokens: false })
    const data = out.input_ids.ort_tensor?.cpuData || out.input_ids.data
    return Array.from(data, (v: any) => Number(v))
  }

  const items = qids.map((qid) => {
    const q = toInternal((req.questions as any)[qid])
    const opts = renderOptions(q)
    const scrub = (s: string) => s.split('[MASK]').join(' ')
    let headIds = encodeText(`${q.t} question: ${scrub(q.ins)}`)
    let optIds = opts.map(o => [maskId, ...encodeText(` ${scrub(o)}`).slice(0, 48)])
    const total = (xs: number[][]) => xs.reduce((s, o) => s + o.length, 0)
    let optBudget = headMaxLen - total(optIds)
    if (optBudget < 16) {
      const per = Math.max(4, Math.floor((headMaxLen - 16) / Math.max(1, optIds.length)))
      optIds = optIds.map(o => o.slice(0, per))
      optBudget = headMaxLen - total(optIds)
    }
    headIds = headIds.slice(0, Math.max(8, optBudget))
    const seq = [clsId, ...headIds, sepId]
    const markers: number[] = []
    for (const o of optIds) {
      markers.push(seq.length)
      seq.push(...o)
    }
    seq.push(sepId)
    const room = Math.max(0, maxLen - seq.length - 1)
    const st = encodeText(scrub(serializeState(req.state))).slice(0, room)
    seq.push(...st, sepId)
    return { q, ids: seq.slice(0, maxLen), markers: markers.filter(m => m < maxLen), qtype: QTYPES[q.t] ?? 0 }
  })

  const n = items.length
  const L = maxLen
  const K = Math.max(...items.map(it => it.markers.length))
  const inputIds = new BigInt64Array(n * L).fill(BigInt(padId))
  const attention = new BigInt64Array(n * L)
  const markerPos = new BigInt64Array(n * K)
  const markerMask = new Uint8Array(n * K)
  const qtype = new BigInt64Array(n)
  let nTokens = 0
  items.forEach((it, i) => {
    it.ids.forEach((v, j) => {
      inputIds[i * L + j] = BigInt(v)
      attention[i * L + j] = 1n
    })
    nTokens += it.ids.length
    it.markers.forEach((m, j) => {
      markerPos[i * K + j] = BigInt(m)
      markerMask[i * K + j] = 1
    })
    qtype[i] = BigInt(it.qtype)
  })

  const inputTensor = new ort.Tensor('int64', inputIds, [n, L])
  const attentionTensor = new ort.Tensor('int64', attention, [n, L])
  const markerPosTensor = new ort.Tensor('int64', markerPos, [n, K])
  const markerMaskTensor = new ort.Tensor('bool', markerMask, [n, K])
  const qtypeTensor = new ort.Tensor('int64', qtype, [n])

  let out: Record<string, ort.Tensor> | null = null
  try {
    let release!: () => void
    const next = new Promise<void>(r => release = r)
    const prev = runLock
    runLock = next
    await prev.catch(() => {})
    try {
      out = await session.run({
        input_ids: inputTensor,
        attention_mask: attentionTensor,
        marker_pos: markerPosTensor,
        marker_mask: markerMaskTensor,
        qtype: qtypeTensor,
      })
    }
    finally {
      release()
    }
  }
  finally {
    inputTensor.dispose?.()
    attentionTensor.dispose?.()
    markerPosTensor.dispose?.()
    markerMaskTensor.dispose?.()
    qtypeTensor.dispose?.()
  }

  try {
    const logitsTensor = out!.logits || (out as any).output
    const logits = logitsTensor?.data
    if (!(logits instanceof Float32Array))
      throw new Error('Laya worker: unexpected logits dtype')
    const answers = decodeAnswers(logits, items, K, qids)
    return {
      model: `laya-${model.precision}${model.backend === 'webgpu' ? '-webgpu' : ''}`,
      answers,
      usage: { input_tokens: nTokens, output_tokens: 0 },
      latency_ms: Math.round(performance.now() - start),
    }
  }
  finally {
    if (out) {
      for (const t of Object.values(out))
        (t as any)?.dispose?.()
    }
  }
}
