/**
 * Motion generation door (the driver owns the VRMA domain).
 *
 * `@proj-airi/model-driver-vrm/motion` generates motion for VRM-specific
 * callers: procedural (LLM-written VRMA spec) and FlowMDM (diffusion features).
 * Callers supply the host's InferenceApi in the options; providers are queried
 * by capability, then filtered by name. The pure VRMA exporter is owned here.
 */
export {
  exportFlowMDMToVRMA,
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
