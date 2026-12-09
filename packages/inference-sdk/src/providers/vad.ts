/**
 * Voice Activity Detection (VAD) provider shapes.
 *
 * Moved out of the app's VAD worker so the provider client
 * (`packages/vad/src/client.ts`) and the worker (`packages/vad/src/worker.ts`)
 * share one declaration without either importing the other. The worker entry
 * belongs to the provider package, not to the SDK (see `../runtime`).
 */

export interface VADInput {
  buffer: Float32Array
  sampleRate: number
}

export interface VADOutput {
  speechProb: number
}
