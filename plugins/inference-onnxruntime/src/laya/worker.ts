/**
 * The Laya worker shell.
 *
 * It owns the Eventa connection and nothing else: the session, the tokenizer and
 * the decision maths live in `./model.ts`, which is browser-free on purpose so a
 * Node host can drive the same bytes without a worker. What stays here is what
 * only makes sense inside a worker — the load stream, the ready event and the
 * request/response handlers.
 */

import type { InferenceDevice, LayaDecideRequest, LoadModelRequest, LoadStreamItem } from '@proj-airi/inference-sdk/contract'

import { defineInvokeHandler, defineStreamInvokeHandler, toStreamHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers/worker'
import { layaDecideEvent, layaLoadEvent, layaUnloadEvent } from '@proj-airi/inference-sdk/contract'

import { decideWithLayaModel, loadLayaModel, precisionFromPayload, unloadLayaModel } from './model'

export { LAYA_FP16_MODEL_FILE, LAYA_HF_REPO, LAYA_INT8_MODEL_FILE } from './model'

const { context } = createContext()

defineStreamInvokeHandler(context, layaLoadEvent, toStreamHandler<LoadModelRequest, LoadStreamItem>(async ({ payload, emit }) => {
  const precision = precisionFromPayload(payload)
  const wantWebGpu = payload?.device === 'webgpu'
  await loadLayaModel({
    precision,
    backend: wantWebGpu ? 'webgpu' : 'wasm',
    emit,
  })
  emit({
    kind: 'ready',
    info: {
      device: (wantWebGpu ? 'webgpu' : 'wasm') as InferenceDevice,
      metadata: { precision },
    },
  })
}))

defineInvokeHandler(context, layaDecideEvent, async (req: LayaDecideRequest) => {
  const model = await loadLayaModel({
    precision: req.precision ?? 'int8',
    backend: req.useWebGpu ? 'webgpu' : 'wasm',
  })
  return await decideWithLayaModel(model, req)
})

defineInvokeHandler(context, layaUnloadEvent, async () => {
  unloadLayaModel()
})
