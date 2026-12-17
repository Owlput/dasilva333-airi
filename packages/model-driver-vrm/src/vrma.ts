/**
 * The VRMA door: spec schema, LLM prompt contract, and the GLB motion compiler
 * in one public entry. VRMA is the VRM driver's animation format — everything
 * that reads or writes it belongs here, not in generic UI utils.
 *
 * NOTICE: consumers import this lazily (`await import('@proj-airi/model-driver-vrm/vrma')`).
 * The compiler rides on three.js math, and a static chain from any boot module
 * would re-pin ~730 KB of three into first paint — which is exactly how
 * `stage-ui`'s utils barrel used to drag it into the web boot graph.
 */
export { buildVRMA } from './vrma-builder'
export { VRMA_SYSTEM_PROMPT, type VRMAMotionSpec, VRMAMotionSpecSchema } from './vrma-schema'
