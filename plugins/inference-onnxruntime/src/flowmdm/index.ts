/**
 * FlowMDM text-to-motion pipeline: prompt → CLIP embedding → ONNX diffusion →
 * VRMA motion clip.
 *
 * This lives in the onnxruntime plugin because the generative model is the
 * FlowMDM ONNX graph (`dasilva333/flowmdm-onnx`) executed by
 * `onnxruntime-web`. The CLIP text encoder in `./clipEncoder` is a
 * `@huggingface/transformers` preprocessing step for that graph, not a second
 * provider: it is 512 floats, single forward pass, no session of its own. Splitting
 * the two across packages would break the pipeline's cohesion for the sake of a
 * framework label, so the mixed dependency is deliberate.
 *
 * Division of labour:
 * - `worker.ts` runs CLIP, the ONNX session and the DDIM loop off the main
 *   thread, served through `@proj-airi/worker-sdk` against `./contract`.
 * - `client.ts` owns the GPU slot, the typed call and cancellation.
 * - `vrmaExporter.ts` stays on the main thread — pure CPU work over ~63 KB.
 *
 * This barrel is deliberately narrow: only what a main-thread consumer may use.
 * `getClipEmbedding`, `getDenoisingSession` and `runDdimLoop` are worker
 * internals and are imported by `./worker` directly — re-exporting them here
 * would pull `onnxruntime-web` and `@huggingface/transformers` into every
 * consumer's main bundle, because Rollup keeps a re-exported module's imports
 * even when the re-export is unused.
 */
export type { FlowMdmProvider, GeneratedMotion } from './client'
export { createFlowMdmProvider, DEFAULT_FLOWMDM_STEPS, FLOWMDM_MODEL_ID, FLOWMDM_PROVIDER_MANIFEST, getFlowMdmProvider } from './client'
export type {
  FlowMdmEvent,
  FlowMdmGenerateRequest,
  FlowMdmLogEvent,
  FlowMdmProgressEvent,
  FlowMdmResultEvent,
} from './contract'
export { flowMdmContract } from './contract'
export { exportFlowMDMToVRMA } from './vrmaExporter'
