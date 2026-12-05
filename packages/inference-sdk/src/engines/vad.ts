/**
 * Voice Activity Detection (VAD) engine shapes.
 *
 * Moved out of the app's VAD worker so the engine client
 * (`packages/vad/src/adapter.ts`) and the worker (`plugins/inference-transformers/src/vad/worker.ts`
 * application) share one declaration without either importing the other. The
 * worker script itself stays app-side — the SDK cannot own worker entry points
 * (see `../runtime`).
 */

export interface VADInput {
  buffer: Float32Array
  sampleRate: number
}

export interface VADOutput {
  speechProb: number
}
