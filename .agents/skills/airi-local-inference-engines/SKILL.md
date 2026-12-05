---
name: airi-local-inference-engines
description: >-
  Load/debug local WebGPU/WASM inference workers: Kokoro, Whisper, WebLLM, Web-RWKV, Moondream, worker protocols, model load queues, GpuResourceCoordinator, VRAM pressure. Provider definitions use airi-provider-core-registry.
---

# AIRI Local Inference Engines (WebGPU & WASM)

This skill provides comprehensive guidelines and exact code paths for local browser-side inference workers using WebGPU, WASM, ONNX Runtime Web, and WebLLM.

## 1. Overview & Surface Map

AIRI executes local neural models directly in the browser via dedicated Web Worker threads. The entries live in per-framework plugin packages (`plugins/inference-*`), one worker per engine:
- **Kokoro TTS Worker**: Local neural speech synthesis (`plugins/inference-kokoro/src/kokoro/worker.ts`). Its main-thread client, model catalog and voice catalog sit beside it in the same directory — the only engine colocated end to end.
- **Whisper STT Worker**: Local speech-to-text inference with Eventa server streaming (`plugins/inference-transformers/src/whisper/worker.ts`, client at `.../whisper/client.ts`, provider `whisper-local`).
- **WebLLM Worker**: Local LLM text generation (`plugins/inference-web-llm/src/web-llm/worker.ts`).
- **Web-RWKV Worker**: Local RWKV-7 RNN model execution (`plugins/inference-web-rwkv/src/web-rwkv/worker.ts`).
- **Moondream VLM Worker**: Local 1.6B vision-language model inference (`plugins/inference-transformers/src/moondream/worker.ts`, client at `.../moondream/client.ts`, provider `moondream-local`).
- **Embedding Worker**: `Xenova/bge-small-en-v1.5` sentence embeddings for semantic memory search (`plugins/inference-transformers/src/embeddings/worker.ts`, client at `.../embeddings/client.ts`, consumed by `packages/stage-ui/src/libs/search/layered-memory.ts`).
- **FlowMDM Motion Diffusion**: text prompt → CLIP embedding → ONNX denoising loop → VRMA clip (`plugins/inference-onnxruntime/src/flowmdm/`). Runs in its own worker on `@proj-airi/worker-sdk` (streaming `generate` op, GPU slot at `FLOWMDM_GENERATE`, cancellable at step boundaries); `stores/modules/text-to-motion.ts` calls `generateMotion()` and exports the VRMA on the main thread.
- **Apple Core AI Bridge**: Hardware-accelerated speculative dialogue and on-device vision via Apple Neural Engine (ANE) and Metal (`NativeAI` bridge).

VRAM budget accounting, WebGPU hardware feature detection, memory pressure telemetry, and worker load queues are coordinated by `GpuResourceCoordinator`.

## 2. Key Code Paths

### Protocol & Coordinator
The infrastructure is the `@proj-airi/inference-sdk` package (`packages/inference-sdk/src/`, source-only, no build step). `stage-ui` imports it as `@proj-airi/inference-sdk/<entry>`, one entry per file name below.

- `packages/inference-sdk/src/contract.ts` — The Eventa wire contract shared by every main-thread adapter and worker: load/generate/transcribe/process/decide/unload events, `LoadStreamItem`, `consumeLoadStream`, `signalWithTimeout`, `createIdleTimeout`. Engine payload types live beside it (`src/engines/web-llm.ts`).
- `packages/inference-sdk/src/engine-contract/` — The engine contract, mirroring `@proj-airi/stage-renderer-sdk`: `taxonomy.ts` (`EngineKind`: `convert` | `generate` | `decide` | `measure`, plus `Modality`/`Shape`/`Residency`/`Determinism`/`Statefulness`), `manifest.ts` (`InferenceEngineManifest` — kind, modalities, shape, residency, requirements, `entry.worker`, optional `catalog`; `isCompatibleEngineManifest`), `lifecycle.ts` (`ConvertEngine` / `GenerateEngine` / `DecideEngine` / `MeasureEngine`, `ContractResult<T>`, `activate` + `ContractResult`, `toContractFailure` / `unwrapContractResult`, `streamFromProducer`, `EngineRuntime` + kind guards, `drainGenerate`), `registry.ts` (`registerEngine` / `registerEngines`, `listEngineManifests`, `findEngineManifests(query)`, `resolveEngine(id)` — the directory an app fills so callers resolve by capability instead of importing a plugin; the SDK caches no instance). `packages/inference-sdk/src/engine-host.ts` is the southbound seam: `serveInferenceEngine(contract, ops)` in the worker, `createEngineContractClient({ kind, contract })` for an engine that owns its worker, and `bindEngineContractClient({ worker, contract })` for one whose worker is owned by `GpuWorkerHost` — the handle owner always decides spawn and termination, and a bound client refuses to restart. Only FlowMDM's worker uses it so far. The kind picks the interface, so an engine cannot claim two shapes. Kokoro, the local-vision tagger, background removal, MOSS TTS, Pocket TTS and Whisper are migrated as `ConvertEngine`s, and FlowMDM, WebLLM, Web-RWKV, Moondream and Needle as `GenerateEngine`s, Laya and the attention guard (one frame → `BASELINE`/`IGNORE`/`NOTE`/`PROMOTE`) as `DecideEngine`s, and VAD as the `MeasureEngine` (its client is `packages/vad/src/client.ts`).
- `packages/inference-sdk/src/gpu-executor.ts` — `GpuExecutor`. The arbitration gate: priority slots (`GPU_PRIORITY`), aging, cooperative yield, abort. Concurrency 1 across loads and inference.
- `packages/inference-sdk/src/gpu-resource-coordinator.ts` — `GpuResourceCoordinator`. Manages estimated VRAM budget accounting, WebGPU device locks, memory pressure telemetry, and LRU worker eviction.
- `packages/inference-sdk/src/gpu-worker-host.ts` — `createGpuWorkerHost`. Resilient single-tenant worker lifecycle wrapper: manages lazy worker creation, exclusive execution locks (`runExclusive`), shared GPU priority execution slots (`runOnGpu`), device-loss telemetry, exponential restart backoff, and **GPU OOM circuit breaker**.
- `packages/inference-sdk/src/coordinator.ts` — The process-wide singletons (`getGPUCoordinator()`, `getGpuExecutor()`) and `MODEL_VRAM_ESTIMATES`.
- `packages/inference-sdk/src/protocol.ts` — Message protocol schemas, error classification (`classifyError`), and worker error sanitization (`serializeWorkerError`).
- `packages/inference-sdk/src/runtime.ts` — The injection surface: `configureInferenceRuntime({ createWorker, updateStatus, removeStatus, nativeModelCache })`, `createEngineWorker(kind)`, `getNativeModelCache()`. Adapters never learn a worker URL, never import Vue/Pinia, and never touch the native plugin; the app injects all three through this module. Status shape: `src/status.ts`.
- `plugins/inference-web-llm/src/web-llm/channel.ts` — Single-owner WebLLM engine using `airi:inference:web-llm` BroadcastChannel. Elects `mainWindow` as Inference Leader to prevent duplicate VRAM allocation across multiple Electron renderers; a follower window proxies `activate`/`generate` and answers in the same contract shapes (the leader's `ContractFailure` is what crosses the wire).
- `packages/inference-sdk/src/` — the **host**, not the engines: the wire contract, the engine contract (`engine-contract/`), the gate, the ledger, the residency host, the injection surface and `cache-utils`. `src/adapters/` is **gone**: every engine client moved beside its worker on 2026-12-05 (VAD's into `packages/vad/src/client.ts`). They use the gate/ledger/host and the injected runtime; `cache-utils.ts` and `laya-engine.ts` sit beside them in `src/`.
- `packages/stage-ui/src/libs/inference/runtime.ts` — The app's binding: one `?worker&url` import per engine, each off the owning plugin package's `exports` map (the SDK cannot own worker entry points), `updateInferenceStatus`/`removeInferenceStatus` as the status sink, and `NativeAI` as the native model cache. Side-effect module, loaded by `libs/inference/index.ts` above its re-exports of the SDK.
- `packages/onnx-runner/` (`@proj-airi/onnx-runner`) — The one entrypoint for `onnxruntime-web`: re-exports `env`/`InferenceSession`/`Tensor`, bundles the `jsep` wasm + mjs as `?url` assets, and `configureOrt()` sets `wasmPaths`, `numThreads` (COOP/COEP + cores), SIMD and `proxy: false` idempotently. Adopted by every ONNX path: laya, moss, pocket-tts and flowmdm directly, all seven `inference-transformers` workers and Kokoro through `configureOrt()` at module scope — which also replaces the CDN wasm paths transformers.js sets for itself at import time (Kokoro's `kokoro-js` reaches transformers by its own import but lands on the same single `onnxruntime-web` module). An ESLint `no-restricted-imports` block keeps every other package off `onnxruntime-web`.
- `packages/inference-sdk/src/hardware.ts` — The device probe, so no engine re-asks the GPU: `probeDeviceCapabilities()` → `{ webgpu, wasm, opfs }` (all required, because they are the result of looking rather than the unknown-able `EngineCapabilities` a caller passes to `findEngineManifests`), and `resolveInferenceDevice(requested, capabilities?)` → `{ device, downgraded }`. Delegates to `stage-shared`'s `detectWebGPU()`, so the repo still makes one adapter round trip per realm and it is cached there. It replaced six byte-identical `detectWebGPUInWorker()` copies in `inference-transformers`.
- `packages/stage-ui/src/libs/inference/engines.ts` — The second half of that binding: registers all fourteen engines (manifest + loader) into the SDK directory, and owns the singletons for the four engines whose plugin exports a factory (`moss`, `pocket-tts`, the vision tagger, background removal). Imported by the barrel right after `./runtime`.

### Local Worker Locations
Engine entries moved out of the app into one private, source-only package per framework. Each package exports one `src/<engine>/worker.ts` per engine.

- `plugins/inference-transformers/src/{whisper,vad,blip,moondream,attention-guard,background-removal}/` — `@huggingface/transformers` engines (attention-guard also uses `tesseract.js` for its OCR stage).
- `plugins/inference-transformers/src/embeddings/` — bge-small embedding worker **plus its main-thread client** (`client.ts`), the only engine whose client lives beside its worker. It spawns its own entry with `new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })`; a Vite build emits and links the worker chunk when the package is aliased to source, so the app needs no `?worker&url` binding for it. The app injects only a status sink (`configureEmbeddingStatusSink`, wired in `libs/inference/runtime.ts`).
- `plugins/inference-onnxruntime/src/{laya,moss,pocket-tts}/` — `onnxruntime-web` engines; `moss/` carries ~9k lines of vendored `.js`.
- `plugins/inference-onnxruntime/src/flowmdm/` — FlowMDM text-to-motion, the only engine written against `worker-sdk`: `contract.ts` (kind `flowmdm`, streaming `generate`), `worker.ts` (serves it), `client.ts` (GPU slot + cancellation, owns the spawn), `ddimSolver.ts` (loop as an async generator, one event per step), `clipEncoder.ts` (transformers CLIP), `constants.ts` (HML stats, 1.6k lines), `math.ts`, `vrmaExporter.ts` (main-thread VRMA build). Mixed-framework by design: the ONNX denoiser is the engine, CLIP is its text preprocessing. The barrel exports only main-thread entry points — re-exporting the worker internals pulls ORT + transformers into the consumer's main chunk.
- `plugins/inference-kokoro/src/kokoro/worker.ts` — Kokoro TTS via `kokoro-js`.
- `plugins/inference-web-llm/src/web-llm/worker.ts` — WebLLM (TVM WebGPU).
- `plugins/inference-web-rwkv/src/web-rwkv/` — Web-RWKV WebGPU worker plus `cache.ts`, `safetensors.ts`, `stop.ts` and the RWKV World vocab JSON.
- `plugins/inference-needle/src/needle/worker.ts` — procedural, no framework dependency.

Nothing engine-related is left in `packages/stage-ui/src/workers/` — the directory is gone. VAD moved to `packages/vad` (`@proj-airi/vad`: types, `createVADStates`, the `VAD` policy and its AudioWorklet); the Kokoro model/voice catalog **and its main-thread client** moved to `plugins/inference-kokoro/src/kokoro/`. The legacy `kokoro/index.ts` manager, `kokoro/types.ts`, `libs/workers/types.ts`, the `workers/index.ts` barrel, the old `workers/vad/` and `libs/audio/vad.ts` are deleted — do not resurrect them. `packages/stage-ui/src/libs/search/` keeps the memory index and scoring; only its worker moved.

Moondream detail: `Moondream1ForConditionalGeneration` from `Xenova/moondream2`; engine client at `plugins/inference-transformers/src/moondream/client.ts` (`getMoondreamEngine()`), chat provider with `/chat/completions` interception at `packages/stage-ui/src/stores/providers/moondream/index.ts`.

### Related Specs
- `docs/design-local-whisper-stt.md` — Comprehensive design doc for Local Whisper STT engine, Eventa worker, GPU queuing, and single-tenant cache.
- `docs/proposal-built-in-llm-webgpu.md` — Technical proposal and harness specification for WebGPU local inference.

## 3. Core SOPs & Guidelines

### 1. Registering a New Local Inference Worker
1. Place the worker entry at `plugins/inference-<framework>/src/<name>/worker.ts`, adding the package if the framework has none yet.
2. Wrap the worker using `createGpuWorkerHost` in the adapter to inherit single-tenant lifecycle management, GPU slot locking (`runOnGpu`), device-loss telemetry, and OOM circuit breaking.
3. Catch all worker errors and serialize them with `serializeWorkerError(error)` before re-throwing or posting to avoid `DataCloneError`.
4. Put the client beside the worker in the plugin (`src/<name>/client.ts`), spawn the worker with `createEngineWorker('<kind>')` from `@proj-airi/inference-sdk/runtime`, and register the worker URL in the app's `packages/stage-ui/src/libs/inference/runtime.ts` (add the kind to `InferenceEngineKind` in the SDK).

### 1b. Where an Engine Binding Lives
- **Worker script** → `plugins/inference-<framework>/src/<name>/worker.ts`. The plugin owns the entry; the app names it as a cross-package `?worker&url` import off the package's `exports` map (`@proj-airi/inference-transformers/whisper/worker.ts?worker&url`), so a new engine needs both an `exports` entry and a line in `libs/inference/runtime.ts`. The form is proven — a throwaway build of all thirteen emitted a linked chunk per engine — see §9.1 of `docs/design-worker-management.md`.
- **Client + catalogs** → `plugins/inference-<framework>/src/<name>/` beside the worker (`client.ts`, `models.ts`, `voices.ts`). The SDK names the wire contract and injects the host runtime; **it does not own engine clients** — all thirteen clients moved there on 2026-12-05, and `packages/inference-sdk/src/adapters/` no longer exists.
- **Worker URL + status sink + native cache** → `packages/stage-ui/src/libs/inference/runtime.ts` (injected at import time).
- App code imports the barrel `@proj-airi/stage-ui/libs/inference` (never an adapter file) so the runtime is configured before any adapter runs.
- New generic workers should be built on `packages/worker-sdk`: declare a contract with `defineWorkerContract`, serve it with `serveWorker(runtime, connection)`, consume it with `createWorkerClient({ contract, transport })`. The layer is transport-agnostic — `./transport/eventa-main` + `./transport/eventa-worker` for Eventa over a `Worker`, `./transport/in-memory` for the same thread — and owns spawn, prime, capability gating, fault normalization, restart and liveness. Of the engines, **FlowMDM is the only one migrated onto it so far** (`plugins/inference-onnxruntime/src/flowmdm/` is the reference: contract + worker + client, streaming progress, cancellation at step boundaries, GPU slot with `slot.yield()`); the other engines still hand-roll Eventa over `gpu-worker-host`.

### 2. Multi-Window Inference & Single-Owner Leader Architecture
In Electron or multi-tab web, each BrowserWindow or tab possesses an isolated V8 heap.
- **Do not** instantiate independent heavy WebGPU models in secondary renderers (Chat, Dating Sim, Onboarding, Memory).
- Use the single-owner BroadcastChannel pattern (`plugins/inference-web-llm/src/web-llm/channel.ts`): the primary stage window (`mainWindow`) acts as the Inference Leader and hosts the physical Web Worker / GPUDevice. Secondary windows connect as clients, forwarding `activate` and `generate` calls over `BroadcastChannel`.

### 3. GPU Out-of-Memory (OOM) Circuit Breaker
- When an OOM occurs, `classifyError()` marks it as `OOM`.
- `GpuWorkerHost` transitions `phase = 'error'`, sets `isOom = true`, tears down the dead worker, and **halts** `scheduleRestart()`.
- Automatic restart loops after an OOM create an expensive reload storm that repeatedly crashes WebGPU device contexts.
- Subsequent calls while in `isOom` immediately reject with `GPUOutOfMemoryError`.
- To recover, call `host.reset()`, which frees tokens, re-arms the error guard, and resets `isOom = false`.

### 4. Linux WebGPU & Driver Configuration
- In Chromium/Electron, `app.commandLine.appendSwitch('enable-features', ...)` calls must be joined as a single comma-separated string (e.g. `'SharedArrayBuffer,Vulkan'`). Calling `appendSwitch` repeatedly clobbers prior features.
- On Linux with NVIDIA GPUs, Dawn gates `shader-f16` behind `vulkan_enable_f16_on_nvidia`. Without `app.commandLine.appendSwitch('enable-dawn-features', 'vulkan_enable_f16_on_nvidia')`, WGSL shaders with `enable f16;` fail with fatal compile error `extension 'f16' is not allowed in the current environment`.

### 5. Handling Model Shard Downloads
- Report download progress events via `progress` messages containing `loadedBytes` and `totalBytes` so UI progress bars update smoothly (e.g. in Onboarding).

### 6. Automated VRAM Eviction & Standby Hibernation

- **Active LRU Eviction Under Pressure**: `GpuResourceCoordinator` maintains an advisory budget (`estimatedVRAM * 0.70`). When total allocation reaches `CRITICAL_THRESHOLD = 0.95`, the coordinator invokes `getLRUModel()` to evict the oldest inactive model before an unrecoverable `GPUOutOfMemoryError` occurs.
- **Inactivity TTL Countdown**: `createGpuWorkerHost` manages an inactivity timer (default: 15 minutes). If no new inference requests arrive within the TTL window, the worker triggers `.unload()` and releases its `AllocationToken`.
- **Desktop Deep Standby Coordination**: When Electron `powerMonitor` signals extended lock (>10m) or OS `suspend`, background neural workers unmount.
- **Manifest Retention & Fast Re-hydration**: Unloaded workers retain their `lastLoadManifest` (`quantization`, `device`, `modelId`). When the user resumes interaction, the adapter executes `ensureLoaded()` from local OPFS/browser cache, re-mounting the pipeline in < 2s without network overhead. Full spec in `docs/design-vram-eviction-and-standby-hibernation.md`.

### 7. Import boundaries (enforced by ESLint, not by convention)

The root `eslint.config.js` carries two `no-restricted-imports` blocks that encode this document:

- **`onnxruntime-web` / `onnxruntime-node` / `onnxruntime-common` are importable only from `packages/onnx-runner`.** Anywhere else it is either a second pin (old binaries beside new JavaScript) or a hand-written wasm URL — both fail in a browser, never in CI.
- **App code may not import an inference framework at all** (`@huggingface/transformers`, `kokoro-js`, `@mlc-ai/web-llm`, `@cryscan/web-rwkv-wasm`, `tesseract.js`, plus the ORT family) under `packages/stage-ui/src` and `apps/*/src`. The engine registry in `libs/inference/engines.ts` is the way in.

The second rule exists because the MODNet devtools page (`packages/stage-pages/src/pages/devtools/background-removal.vue`, auto-routed by both apps from the merged `routesFolder`) did load `AutoModel.from_pretrained(id, { device: 'webgpu' })` on the main thread — a second copy of the `background-removal` engine, with no ORT configuration and no device negotiation. It now drives the resident engine (`getBackgroundRemovalEngine().activate()` then `.convert(ImageData)`), and that page is the reference for a main-thread consumer of an engine.

## 4. Known Pitfalls & Failure Modes

- **Web Worker `DataCloneError`**: WebGPU error objects (`GPUPipelineError`, `GPUOutOfMemoryError`, `DOMException`) cannot be serialized by browser `structuredClone`. Always pass them through `serializeWorkerError(err)` before posting or throwing across thread boundaries.
- **Multi-Renderer VRAM Duplication**: Spawning local LLM engines in multiple Electron renderer windows duplicates model weights in VRAM (~4 GB each), causing GPU OOM on 8 GB cards. Always route requests through the single-owner leader (`plugins/inference-web-llm/src/web-llm/channel.ts`).
- **OOM Reload Storms**: Never blindly restart a worker after `GPUOutOfMemoryError`. `GpuWorkerHost` halts restarts on OOM; downstream callers must handle the rejection and offer smaller models or manual retries.
- **WebGPU Memory Leaks**: Failing to call `.destroy()` on `GPUBuffer` or ONNX `InferenceSession` objects during worker reload causes VRAM exhaustion and browser tab crashes.
- **Worker Script Bundling**: Worker scripts must be bundled with Vite using `new Worker(new URL('...', import.meta.url), { type: 'module' })` to support cross-origin worker loading.
- **Transformers.js AutoModel Class Gap**: `AutoModelForVision2Seq` in `@huggingface/transformers` does not support `moondream1` architecture directly (`Unsupported model type: moondream1`). It must be instantiated via direct class load: `Moondream1ForConditionalGeneration.from_pretrained(modelId, { dtype: { embed_tokens: 'fp32', vision_encoder: 'q8', decoder_model_merged: 'q4' } })`.
- **Web-RWKV In-Browser Quantization (`from_reader` vs `from_prefab`)**: In-browser on-the-fly quantization (`quantize_mat_int8.wgsl`, `quantize_mat_nf4.wgsl` via `Session.from_reader()`) corrupts weights due to WebGPU buffer synchronization race conditions. The WGSL matrix multiplication kernels are healthy; deliver quantized models via pre-quantized CBOR `.prefab` files (`Session.from_prefab()`), saving 38%–58% download size and VRAM with 5s load times. See `docs/design-web-rwkv-quantization-architecture.md`.

## 5. Verification Workflows

- **Inference Suite Tests**: `pnpm -F @proj-airi/inference-sdk test` — the host suites (protocol, wire contract, engine contract, engine registry, engine host seam, runtime injection surface, device probe, gate, ledger, residency host, composed stack, `cache-utils`): `inference-sdk` 12 files / 164 tests. Engine suites travel with their engine: `inference-kokoro` 2 files / 29 tests, `inference-transformers` 2 / 23, `inference-web-llm` 1 / 5, `inference-needle` 1 / 7, `inference-web-rwkv` 2 / 29, `onnx-runner` 2 / 11 (thread policy + the environment `configureOrt()` writes).
- **End-to-end, real model, real browser**: `pnpm -F @proj-airi/inference-e2e test` — **17 browser suites / 86 tests**: one per engine (all fourteen) plus browser capabilities, the ONNX artifacts and the embedding index. Each engine suite spawns the real worker and loads the real model; the strongest check is a Kokoro→Whisper round trip (synthesise a sentence, resample 24 kHz→16 kHz, transcribe, require two of five distinct words to survive). Opt-in and deliberately **not** in the root `vitest.config.ts` project list. Two modes: the default hides the WebGPU adapter so every engine takes its real WASM path, and `AIRI_E2E_GPU=1` launches full Chromium (`channel: 'chromium'`; the default `chromium_headless_shell` has no GPU process) for `web-llm`, `web-rwkv`, `blip` and the whisper round trip. Model files are served from a gitignored `model-cache/` by a router that **redirects** to the dev server — a fulfilled body dies at Chromium's 100 MB DevTools-pipe budget — so a warm run downloads nothing; `AIRI_E2E_PROXY` routes the one-time downloads through a proxy. Three suites skip with a named blocker: `blip`/`moondream` (`RawImage.fromURL` returns 0×0) and `laya` (a 414 MB Cache Storage entry does not fit an ephemeral Playwright profile). Playwright browsers are a one-time `pnpm -F @proj-airi/inference-e2e exec playwright install chromium`.
  - Browser-mode traps this package already solves, worth copying rather than rediscovering: a package that spawns its own worker must be **aliased to source and excluded from `optimizeDeps`** (pre-bundled, its `new URL('./worker.ts', import.meta.url)` points into `.vite/deps/` and the worker 404s with an empty error message); and a dependency the worker reaches after load triggers a re-optimize **reload** that kills it, so set `noDiscovery: true` with an explicit `include` list.
- **Lint boundaries**: `pnpm exec eslint <changed files>`. The two `no-restricted-imports` blocks live in the root `eslint.config.js` (§7); a one-line probe import is the fastest way to confirm a rule still fires.
- **Worker Layer Tests**: `pnpm -F @proj-airi/worker-sdk test` — 6 suites / 64 tests over both transports; `pnpm -F @proj-airi/worker-sdk typecheck`.
- **Typecheck**: `pnpm -F @proj-airi/inference-sdk typecheck`, `pnpm -F @proj-airi/stage-ui typecheck`, and `pnpm -F @proj-airi/inference-<framework> typecheck` for each plugin package. Note that a stale `?worker&url` path is **invisible** to `tsc` (Vite's client types declare a wildcard module for it) and only fails at build time.
- **Lint boundaries**: `pnpm exec eslint <changed files>`. The two `no-restricted-imports` blocks live in the root `eslint.config.js` (§7); a one-line probe import is the fastest way to confirm a rule still fires.
- **Hardware Check**: Test WebGPU availability in DevTools console via `navigator.gpu.requestAdapter()`.

### Authoritative Design & Architecture Documents

- [docs/design-local-whisper-stt.md](docs/design-local-whisper-stt.md) — Local Whisper Speech-to-Text (STT) architecture and unified WebGPU design.
- [docs/proposal-built-in-llm-webgpu.md](docs/proposal-built-in-llm-webgpu.md) — WebGPU local inference harness specification.
- [docs/design-web-rwkv-quantization-architecture.md](docs/design-web-rwkv-quantization-architecture.md) — Web-RWKV local quantization architecture, empirical cleanroom matrix, and prefab distribution pipeline.
- [docs/design-attention-ecology-screen-watching.md](docs/design-attention-ecology-screen-watching.md) — Attention ecology & screen watching local WebGPU / System-1 salience guard.
- [docs/proposal-toggle4-rework-and-rwkv-harness.md](docs/proposal-toggle4-rework-and-rwkv-harness.md) — Toggle4 rework and RWKV harness proposal.
- [docs/project-rwkv-kimi.md](docs/project-rwkv-kimi.md) — RWKV Kimi project.
- [docs/project-rwkv-cleanroom-harness-plan.md](docs/project-rwkv-cleanroom-harness-plan.md) — RWKV cleanroom harness plan.
- [docs/proposal-moss-tts-nano-provider-unified-webgpu.md](docs/proposal-moss-tts-nano-provider-unified-webgpu.md) — MOSS TTS nano provider unified WebGPU proposal.
- [docs/research-moss-tts-nano-report.md](docs/research-moss-tts-nano-report.md) — MOSS TTS nano research report.
- [docs/design-vram-eviction-and-standby-hibernation.md](docs/design-vram-eviction-and-standby-hibernation.md) — VRAM eviction, LRU pressure reclamation, and multi-tier standby hibernation specification.
- [docs/design-worker-management.md](docs/design-worker-management.md) — the generic worker layer (`packages/worker-sdk`: contract registry, `serveWorker`, `createWorkerClient`, prime handshake, transport seam, restart and liveness) with local inference as its first consumer and the semantic-search worker as its second. Covers the entry inventory, the `plugins/inference-*` split by framework, the migration status, and the adaptation gap.

## Related Skills & References

- **Key Documents**: [[design-local-whisper-stt]], [[proposal-built-in-llm-webgpu]], [[design-web-rwkv-quantization-architecture]], [[design-attention-ecology-screen-watching]], [[proposal-toggle4-rework-and-rwkv-harness]], [[project-rwkv-kimi]], [[project-rwkv-cleanroom-harness-plan]], [[proposal-moss-tts-nano-provider-unified-webgpu]], [[research-moss-tts-nano-report]], [[design-vram-eviction-and-standby-hibernation]]
