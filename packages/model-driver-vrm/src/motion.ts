/**
 * Motion generation door (plan: the driver owns the VRMA domain).
 *
 * `@proj-airi/model-driver-vrm/motion` is what a host imports to *generate*
 * motion — procedural (engine-written VRMA spec) and FlowMDM (diffusion
 * features) — speaking only `@proj-airi/inference-sdk` contracts. Providers
 * are whatever the host registered in the SDK registry; this door resolves
 * ids and never learns how they got there.
 */
export {
  FLOWMDM_PROVIDER_ID,
  LOCAL_TEXT_ENGINE_ID,
  generateFlowmdmMotion,
  generateMotion,
  generateProceduralMotion,
} from './motion/generate'

export type {
  FlowmdmMotionOptions,
  MotionArtifact,
  MotionGenerationOptions,
  ProceduralMotionOptions,
} from './motion/generate'
