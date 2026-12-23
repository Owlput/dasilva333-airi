/**
 * Motion generation door (plan: the driver owns the VRMA domain).
 *
 * `@proj-airi/model-driver-vrm/motion` generates motion for VRM-specific
 * callers — procedural (engine-written VRMA spec) and FlowMDM (diffusion
 * features) — speaking only `@proj-airi/inference-sdk` contracts.
 * Providers are whatever the host registered in the SDK registry; this door
 * resolves ids and never learns how they got there. Host callers invoke the
 * provider-generic FlowMDM helper through `@proj-airi/inference-sdk/flowmdm-motion`.
 */
export {
  FLOWMDM_PROVIDER_ID,
  generateFlowmdmMotion,
  generateMotion,
  generateProceduralMotion,
  LOCAL_TEXT_ENGINE_ID,
} from './motion/generate'

export type {
  FlowmdmMotionOptions,
  MotionArtifact,
  MotionGenerationOptions,
  ProceduralMotionOptions,
} from './motion/generate'
