/**
 * The cooperation contract between the FlowMDM worker and its client.
 *
 * Both sides import this module: the worker builds its handler table from it,
 * the client derives its typed method from it, and neither writes a message
 * shape by hand. Adding a stage to the pipeline means adding an event variant
 * here, which then fails to compile on whichever side has not handled it.
 *
 * Served through `@proj-airi/worker-sdk`, so the transport (Eventa over a
 * `Worker` today, in-memory in tests, something else later) is not part of this
 * file's vocabulary.
 */

import { defineWorkerContract, streamOp } from '@proj-airi/worker-sdk/contract'

/** One generation request. */
export interface FlowMdmGenerateRequest {
  prompt: string
  /** HumanML3D frame count. */
  seqLen: number
  /**
   * DDIM steps to denoise with.
   *
   * A solver hyperparameter the caller chooses, not a property of the ONNX graph:
   * fewer steps trade fidelity for latency. It is an *input* so the caller knows
   * the denominator of every progress report before the run starts, instead of
   * learning it from the worker partway through.
   */
  numSteps: number
}

/** Human-readable narration of a stage the worker is entering. */
export interface FlowMdmLogEvent {
  type: 'log'
  message: string
}

/** One completed DDIM step. */
export interface FlowMdmProgressEvent {
  type: 'progress'
  /** 1-based index of the step that just finished; the total is `request.numSteps`. */
  step: number
  timestep: number
}

/** The motion array: `seqLen` frames of 263 HumanML3D features. */
export interface FlowMdmResultEvent {
  type: 'result'
  features: Float32Array
}

export type FlowMdmEvent = FlowMdmLogEvent | FlowMdmProgressEvent | FlowMdmResultEvent

/**
 * `generate` streams rather than answers once because the pipeline has three
 * observable stages and a DDIM loop: the caller wants progress while it runs,
 * and wants to be able to stop it between steps.
 */
export const flowMdmContract = defineWorkerContract({
  kind: 'flowmdm',
  ops: {
    generate: streamOp<FlowMdmGenerateRequest, FlowMdmEvent>(),
  },
})
