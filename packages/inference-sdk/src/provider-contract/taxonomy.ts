/**
 * What a neural network does with information.
 *
 * The primary axis is the promise the output makes about the input:
 *
 * - `convert` — the output carries the same information in another
 *   representation. Judged by fidelity: nothing may be added that the input did
 *   not carry. There is a right answer to compare against.
 * - `generate` — the output is content that was never in the input. Judged by
 *   quality, not fidelity: there is no right answer, only better and worse ones.
 * - `decide` — the output is one outcome from a bounded set. Judged by accuracy
 *   and latency; preserving the input is not the goal.
 * - `measure` — the output is a reading of the input over time. Judged by
 *   calibration: there is no answer to be right about, only a signal to trust.
 *
 * The first two are the familiar split (fidelity vs creativity). The other two
 * are what a provider does when its output is not a representation of the input
 * at all: `decide` picks from a declared vocabulary (a probe, a gate, an act),
 * and `measure` reports a number per frame (speech probability, salience).
 *
 * Where the providers in this repo land:
 *
 * | kind       | providers                                                                |
 * | ---------- | ---------------------------------------------------------------------- |
 * | `convert`  | kokoro, pocket-tts, moss (text→audio); whisper (audio→text);           |
 * |            | blip (image→text); embeddings (text→vector); background-removal        |
 * |            | (image→image); mediapipe (image→pose)                                   |
 * | `generate` | web-llm, web-rwkv (text→text); moondream (image+text→text);            |
 * |            | flowmdm (text→motion); needle (prompt→filler sentence)                 |
 * | `decide`   | laya (decide/act); attention-guard (one frame → BASELINE | IGNORE |   |
 * |            | NOTE | PROMOTE, with its hash/CLIP/OCR stages as evidence)             |
 * | `measure`  | vad (speech probability per frame)                                     |
 *
 * Needle is the case that separates `generate` from `decide` without a doubt:
 * its answer is a sentence ("Let me see...") with no vocabulary to check it
 * against, so it is generation even though the caller treats it as a probe. Its
 * rule-based fallback picks a line from a fixed list, but a degraded path does
 * not reclassify a provider. Attention-guard is the mirror image: it runs OCR and
 * CLIP internally, yet what it *answers* is one of four outcomes, so the whole
 * cascade is one decider rather than a converter plus a decider.
 *
 * Conversion is not always lossless — a transcript drops prosody, a matte drops
 * the background — but the intent is representation, not invention. That is the
 * line: a converter that invents is broken; a generator that invents is working.
 */
export type ProviderKind = 'convert' | 'generate' | 'decide' | 'measure'

/**
 * The representation a provider reads or writes.
 *
 * A multimodal provider names several modalities in `reads`; it still writes one.
 * `vector` is an embedding, `label` a discrete outcome, `signal` a measurement.
 *
 * `chat` is the one compound artifact: a turn — its text, the tool calls it asked
 * for, why it ended, and what it cost — rather than a bare `string`. It is a
 * modality because the answer shape is part of what a caller asks for, and
 * `text` stays the bare-string artifact. It is legal on both sides: a provider
 * that consumes a message sequence declares `reads: ['chat']`, one that answers
 * with a turn declares `writes: 'chat'`. The concrete types live in `../chat`;
 * this taxonomy only names the axis.
 *
 * `pose` is one frame of tracked landmarks: body, hands and face. It is not
 * `motion` (FlowMDM's generated motion feature clip) and not `label` (a
 * bounded decision); a tracker preserves what it observed in the frame.
 */
export type Modality
  = | 'text'
    | 'audio'
    | 'image'
    | 'video'
    | 'pose'
    | 'vector'
    | 'motion'
    | 'label'
    | 'signal'
    | 'chat'

/**
 * How results arrive.
 *
 * Independent of `ProviderKind` in principle, but the kind pulls hard: generation
 * is incremental by nature, measurement is continuous, and conversion settles
 * into one artifact even when the worker streams pieces to build it (kokoro
 * accumulates audio segments into one buffer, whisper joins transcript
 * segments).
 *
 * - `unary` one answer, then done.
 * - `streaming` incremental pieces where order is the meaning.
 * - `progressive` iterative refinement; earlier steps may be superseded.
 * - `continuous` unbounded, latest-wins, no terminal answer.
 */
export type Shape = 'unary' | 'streaming' | 'progressive' | 'continuous'

/**
 * Who keeps the weights alive between calls.
 *
 * - `resident` loaded on demand and held by the host until the inactivity TTL or
 *   VRAM pressure evicts it — every provider on `GpuWorkerHost`.
 * - `perCall` nothing is kept; the provider is constructed for one invocation.
 * - `alwaysOn` started once and never released while the app runs (`vad`).
 */
export type Residency = 'resident' | 'perCall' | 'alwaysOn'

/**
 * Whether the same input may be expected to produce the same output.
 *
 * This is what makes a result cacheable: a `deterministic` provider can be keyed
 * by input hash through `../cache-key`, a `sampled` one cannot — caching it
 * would hand the same completion to every later turn.
 */
export type Determinism = 'deterministic' | 'sampled'

/**
 * Whether a provider remembers anything between invocations.
 *
 * - `stateless` every call stands alone.
 * - `session` the provider carries conversation or KV state across calls and must
 *   be told when to drop it.
 */
export type Statefulness = 'stateless' | 'session'

/**
 * Axes that are deliberately *not* types here:
 *
 * - **Hardware** is `InferenceProviderRequirements` in `./manifest` — a
 *   precondition, not a behaviour: the same `convert` provider may be webgpu or
 *   wasm.
 * - **Urgency** is `GPU_PRIORITY` in `../gpu-executor` — a property of the call
 *   (a caption must not wait behind a 30 s diffusion), not of the provider.
 * - **Quality metric** (WER, PSNR, MOS) belongs to whoever consumes the output;
 *   a provider declaring one would be claiming a number it cannot measure.
 * - **Remote vs on-device** is a provider concern. The contract describes the
 *   shape of the work, so an HTTP provider that synthesizes speech implements
 *   `convert` the same way a worker does; locality never enters the type.
 */
