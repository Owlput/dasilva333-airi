/**
 * Voice Activity Detection (VAD) engine shapes.
 *
 * Moved out of the app's VAD worker so the main-thread adapter
 * (`./adapters/vad`) and the worker (`workers/vad/vad.worker.ts` in the host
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
