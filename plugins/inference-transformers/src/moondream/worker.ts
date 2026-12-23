/**
 * Local Moondream2 Vision-Language Model (VLM) Web Worker.
 *
 * Runs Xenova/moondream2 on-device via WebGPU / WASM with ONNX Runtime Web.
 * Speaks the Eventa inference contract:
 * - load is a server-streaming invoke (emits download progress, then ready).
 * - process is a unary invoke that returns the generated natural language response.
 * - unload frees model sessions and tensors.
 */

import type { InferenceDevice, LoadStreamItem, MoondreamLoadRequest } from '@proj-airi/inference-sdk/contract'

import { AutoProcessor, AutoTokenizer, env, Moondream1ForConditionalGeneration, RawImage } from '@huggingface/transformers'
import { defineInvokeHandler, defineStreamInvokeHandler, toStreamHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers/worker'
import { moondreamLoadEvent, moondreamProcessEvent, moondreamUnloadEvent } from '@proj-airi/inference-sdk/contract'
import { resolveInferenceDevice } from '@proj-airi/inference-sdk/hardware'
import { configureOrt } from '@proj-airi/onnx-runner'

// Bundled ONNX artifacts, replacing the CDN wasm paths transformers sets for
// itself at import time.
configureOrt()

const { context } = createContext()

export const VLM_MODEL_ID = 'Xenova/moondream2'

let resolvedDevice: InferenceDevice = 'webgpu'
type MoondreamModel = Awaited<ReturnType<typeof Moondream1ForConditionalGeneration.from_pretrained>>
type MoondreamProcessor = Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>
type MoondreamTokenizer = Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>

let model: MoondreamModel | null = null
let processor: MoondreamProcessor | null = null
let tokenizer: MoondreamTokenizer | null = null
let numImageTokens: number | null = null

function hasDispose(value: unknown): value is { dispose: () => void } {
  return !!value && typeof value === 'object' && 'dispose' in value && typeof value.dispose === 'function'
}

function disposeTensors(...objs: unknown[]) {
  for (const obj of objs) {
    if (!obj)
      continue
    if (hasDispose(obj)) {
      try {
        obj.dispose()
      }
      catch {}
    }
    else if (typeof obj === 'object') {
      for (const value of Object.values(obj)) {
        if (hasDispose(value)) {
          try {
            value.dispose()
          }
          catch {}
        }
      }
    }
  }
}

defineStreamInvokeHandler(context, moondreamLoadEvent, toStreamHandler<MoondreamLoadRequest, LoadStreamItem>(async ({ payload, emit }) => {
  // Determine device
  const negotiated = await resolveInferenceDevice(payload?.device ?? 'webgpu')
  if (negotiated.downgraded)
    console.warn('[Moondream Worker] WebGPU not available, falling back to WASM')
  resolvedDevice = negotiated.device

  env.backends.onnx.logLevel = 'error'
  if (env.backends.onnx.wasm) {
    env.backends.onnx.wasm.proxy = false
  }

  const hfToken = payload?.hfToken
  if (hfToken) {
    (env as typeof env & { customHeaders?: Record<string, string> }).customHeaders = {
      Authorization: `Bearer ${hfToken}`,
    }
  }

  const progressCallback = (progress: unknown) => {
    const p = progress as {
      progress?: number
      file?: string
      status?: string
      name?: string
      loaded?: number
      total?: number
    }
    emit({
      kind: 'progress',
      payload: {
        phase: 'download',
        percent: typeof p?.progress === 'number'
          ? Math.round(p.progress)
          : -1,
        message: p?.file
          ? `Downloading ${p.file}`
          : (p?.status || 'Downloading Moondream2 model weights...'),
        file: p?.file || p?.name,
        loaded: p?.loaded,
        total: p?.total,
      },
    })
  }

  console.info(`[Moondream Worker] Loading Moondream2 on ${resolvedDevice}...`)

  model = await Moondream1ForConditionalGeneration.from_pretrained(VLM_MODEL_ID, {
    device: resolvedDevice,
    dtype: { embed_tokens: 'fp32', vision_encoder: 'q8', decoder_model_merged: 'q4' },
    progress_callback: progressCallback,
  })

  processor = await AutoProcessor.from_pretrained(VLM_MODEL_ID, {
    progress_callback: progressCallback,
  })

  tokenizer = await AutoTokenizer.from_pretrained(VLM_MODEL_ID, {
    progress_callback: progressCallback,
  })

  numImageTokens = null
  console.info(`[Moondream Worker] Successfully initialized Moondream2 on ${resolvedDevice}`)
  emit({
    kind: 'progress',
    payload: {
      phase: 'compile',
      percent: 100,
      message: 'Compiling WebGPU shaders and preparing model sessions...',
    },
  })
  emit({
    kind: 'ready',
    info: { device: resolvedDevice },
  })
}))

defineInvokeHandler(context, moondreamProcessEvent, async ({ imageUrl, prompt }) => {
  if (!model || !processor || !tokenizer) {
    throw new Error('Moondream2 VLM model not loaded. Call load() first.')
  }

  let image: RawImage | null = null
  let visionInputs: Awaited<ReturnType<MoondreamProcessor>> | null = null
  let textInputs: Awaited<ReturnType<MoondreamTokenizer>> | null = null
  let feat: { image_features: { dims: number[] } } | null = null
  let output: Awaited<ReturnType<MoondreamModel['generate']>> | null = null

  try {
    image = await RawImage.fromURL(imageUrl)
    visionInputs = await processor(image)

    const imageTokens: number = numImageTokens ?? await (async () => {
      const featureOutput = await model.sessions.vision_encoder.run({ pixel_values: visionInputs.pixel_values })
      feat = featureOutput
      const count = featureOutput.image_features.dims[1] as number
      numImageTokens = count
      return count
    })()

    const userPrompt = prompt && prompt.trim()
      ? prompt.trim()
      : 'What application or website is open, and what specific window title, active tabs, buttons, code, or text are visible? Do not say "a computer screen displays". Name concrete applications, tabs, and visible text directly.'

    const formattedPrompt = `${'<image>'.repeat(imageTokens)}\n\nQuestion: ${userPrompt}\n\nAnswer:`
    textInputs = await tokenizer(formattedPrompt)

    output = await model.generate({
      ...visionInputs,
      ...textInputs,
      max_new_tokens: 128,
      do_sample: false,
    })

    const decoded = tokenizer.batch_decode(output as Parameters<MoondreamTokenizer['batch_decode']>[0], { skip_special_tokens: false }) as string[]
    const raw = decoded[0] ?? ''
    const answerIdx = raw.lastIndexOf('Answer:')
    let text = (answerIdx >= 0
      ? raw.slice(answerIdx + 'Answer:'.length)
      : raw)
      .replace(/<\|endoftext\|>/g, '')
      .trim()

    text = text
      .replace(/^(A|The)\s+(computer\s+)?(screen|screenshot|desktop|display|image)\s+(displays?|shows?|depicts?|features?)\s+(a|an)?\s*/i, '')
      .trim()

    if (text) {
      text = text.charAt(0).toUpperCase() + text.slice(1)
    }

    return { text }
  }
  finally {
    disposeTensors(visionInputs, textInputs, feat, output)
  }
})

defineInvokeHandler(context, moondreamUnloadEvent, async () => {
  if (model) {
    try {
      await model.dispose?.()
    }
    catch {}
    model = null
  }
  processor = null
  tokenizer = null
  numImageTokens = null
  console.info('[Moondream Worker] Unloaded Moondream2 model.')
})
