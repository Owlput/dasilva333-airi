/**
 * Voice-activity detection for browser audio.
 *
 * Four layers, one package because they only make sense together:
 * - `audio-vad.ts` — the types (`BaseVAD`, `VADEvents`, `VADAudioOptions`) and
 *   `createVADStates`, the microphone → AudioWorklet → VAD graph.
 * - `vad.ts` — the segmentation policy: thresholds, pre/post-speech padding and
 *   the rolling buffer, over probabilities from `client.ts`.
 * - `client.ts` — the provider: an `InferenceProvider` (`activate` / `invoke`) over
 *   the Silero worker — one frame in, one speech probability out.
 * - `process.worklet.ts` — the AudioWorklet that turns 128-frame render quanta
 *   into the 512-sample chunks the policy expects. Consumers load it with
 *   `import url from '@proj-airi/vad/process.worklet?worker&url'`.
 *
 * The model itself is not here: it runs in the VAD worker from
 * `plugins/inference-transformers`, reached through `getVADProvider()`.
 */
export * from './audio-vad'
export * from './vad'
