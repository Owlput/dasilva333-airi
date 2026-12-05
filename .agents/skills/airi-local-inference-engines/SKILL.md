---
name: airi-local-inference-engines
description: >-
  Load/debug local WebGPU/WASM inference workers: Kokoro, Whisper, WebLLM, Web-RWKV, Moondream, worker protocols, model load queues, GpuResourceCoordinator, VRAM pressure. Provider definitions use airi-provider-core-registry.
---

# AIRI Local Inference Engines (WebGPU & WASM)

This skill provides comprehensive guidelines and exact code paths for local browser-side inference workers using WebGPU, WASM, ONNX Runtime Web, and WebLLM.

## 1. Overview & Surface Map

AIRI executes local neural models directly in the browser via dedicated Web Worker threads. The entries live in per-framework plugin packages (`plugins/inference-*`), one worker per engine:
- **Kokoro TTS Worker**: Local neural speech synthesis (`plugins/inference-kokoro/src/kokoro/worker.ts`).
- **Whisper STT Worker**: Local speech-to-text inference with Eventa server streaming (`plugins/inference-transformers/src/whisper/worker.ts`, adapter at `packages/inference-sdk/src/adapters/whisper.ts`, provider `whisper-local`).
- **WebLLM Worker**: Local LLM text generation (`plugins/inference-web-llm/src/web-llm/worker.ts`).
- **Web-RWKV Worker**: Local RWKV-7 RNN model execution (`plugins/inference-web-rwkv/src/web-rwkv/worker.ts`).
- **Moondream VLM Worker**: Local 1.6B vision-language model inference (`plugins/inference-transformers/src/moondream/worker.ts`, adapter at `packages/inference-sdk/src/adapters/moondream.ts`, provider `moondream-local`).
- **Apple Core AI Bridge**: Hardware-accelerated speculative dialogue and on-device vision via Apple Neural Engine (ANE) and Metal (`NativeAI` bridge).

VRAM budget accounting, WebGPU hardware feature detection, memory pressure telemetry, and worker load queues are coordinated by `GpuResourceCoordinator`.

## 2. Key Code Paths

### Protocol & Coordinator
The infrastructure is the `@proj-airi/inference-sdk` package (`packages/inference-sdk/src/`, source-only, no build step). `stage-ui` imports it as `@proj-airi/inference-sdk/<entry>`, one entry per file name below.

- `packages/inference-sdk/src/contract.ts` — The Eventa wire contract shared by every main-thread adapter and worker: load/generate/transcribe/process/decide/unload events, `LoadStreamItem`, `consumeLoadStream`, `signalWithTimeout`, `createIdleTimeout`. Engine payload types live beside it (`src/engines/web-llm.ts`).
- `packages/inference-sdk/src/gpu-executor.ts` — `GpuExecutor`. The arbitration gate: priority slots (`GPU_PRIORITY`), aging, cooperative yield, abort. Concurrency 1 across loads and inference.
- `packages/inference-sdk/src/gpu-resource-coordinator.ts` — `GpuResourceCoordinator`. Manages estimated VRAM budget accounting, WebGPU device locks, memory pressure telemetry, and LRU worker eviction.
- `packages/inference-sdk/src/gpu-worker-host.ts` — `createGpuWorkerHost`. Resilient single-tenant worker lifecycle wrapper: manages lazy worker creation, exclusive execution locks (`runExclusive`), shared GPU priority execution slots (`runOnGpu`), device-loss telemetry, exponential restart backoff, and **GPU OOM circuit breaker**.
- `packages/inference-sdk/src/coordinator.ts` — The process-wide singletons (`getGPUCoordinator()`, `getGpuExecutor()`) and `MODEL_VRAM_ESTIMATES`.
- `packages/inference-sdk/src/protocol.ts` — Message protocol schemas, error classification (`classifyError`), and worker error sanitization (`serializeWorkerError`).
- `packages/inference-sdk/src/runtime.ts` — The injection surface: `configureInferenceRuntime({ createWorker, updateStatus, removeStatus, nativeModelCache })`, `createEngineWorker(kind)`, `getNativeModelCache()`. Adapters never learn a worker URL, never import Vue/Pinia, and never touch the native plugin; the app injects all three through this module. Status shape: `src/status.ts`.
- `packages/inference-sdk/src/adapters/web-llm-channel.ts` — Single-owner WebLLM coordinator using `airi:inference:web-llm` BroadcastChannel. Elects `mainWindow` as Inference Leader to prevent duplicate VRAM allocation across multiple Electron renderers.
- `packages/inference-sdk/src/adapters/` — Thin engine adapters bridging a worker to the provider contract (e.g. `whisper.ts`, `blip.ts`, `web-llm.ts`). They use the gate/ledger/host and the injected runtime; `cache-utils.ts` and `laya-engine.ts` sit beside them in `src/`.
- `packages/stage-ui/src/libs/inference/runtime.ts` — The app's binding: one `?worker&url` import per engine (the SDK cannot own worker entry points), `updateInferenceStatus`/`removeInferenceStatus` as the status sink, and `NativeAI` as the native model cache. Side-effect module, loaded by `libs/inference/index.ts` above its re-exports of the SDK.

### Local Worker Locations
Engine entries moved out of the app into one private, source-only package per framework. Each package exports one `src/<engine>/worker.ts` per engine.

- `plugins/inference-transformers/src/{whisper,vad,blip,moondream,attention-guard,background-removal}/` — `@huggingface/transformers` engines (attention-guard also uses `tesseract.js` for its OCR stage).
- `plugins/inference-onnxruntime/src/{laya,moss,pocket-tts}/` — `onnxruntime-web` engines; `moss/` carries ~9k lines of vendored `.js`.
- `plugins/inference-kokoro/src/kokoro/worker.ts` — Kokoro TTS via `kokoro-js`.
- `plugins/inference-web-llm/src/web-llm/worker.ts` — WebLLM (TVM WebGPU).
- `plugins/inference-web-rwkv/src/web-rwkv/` — Web-RWKV WebGPU worker plus `cache.ts`, `safetensors.ts`, `stop.ts` and the RWKV World vocab JSON.
- `plugins/inference-needle/src/needle/worker.ts` — procedural, no framework dependency.

Still in the app, on purpose: `packages/stage-ui/src/workers/vad/{index,manager,vad}.ts` (main-thread VAD classes), `packages/stage-ui/src/workers/kokoro/{index,types,constants}.ts` (legacy manager + UI model catalog), and `packages/stage-ui/src/libs/workers/search/` (the second worker stack).

Moondream detail: `Moondream1ForConditionalGeneration` from `Xenova/moondream2`; adapter at `packages/inference-sdk/src/adapters/moondream.ts`, chat provider with `/chat/completions` interception at `packages/stage-ui/src/stores/providers/moondream/index.ts`.

### Related Specs
- `docs/design-local-whisper-stt.md` — Comprehensive design doc for Local Whisper STT engine, Eventa worker, GPU queuing, and single-tenant cache.
- `docs/proposal-built-in-llm-webgpu.md` — Technical proposal and harness specification for WebGPU local inference.

## 3. Core SOPs & Guidelines

### 1. Registering a New Local Inference Worker
1. Place the worker entry at `plugins/inference-<framework>/src/<name>/worker.ts`, adding the package if the framework has none yet.
2. Wrap the worker using `createGpuWorkerHost` in the adapter to inherit single-tenant lifecycle management, GPU slot locking (`runOnGpu`), device-loss telemetry, and OOM circuit breaking.
3. Catch all worker errors and serialize them with `serializeWorkerError(error)` before re-throwing or posting to avoid `DataCloneError`.
4. Add a thin adapter in `packages/inference-sdk/src/adapters/`, spawn the worker with `createEngineWorker('<kind>')` from `src/runtime.ts`, and register the worker URL in the app's `packages/stage-ui/src/libs/inference/runtime.ts` (add the kind to `InferenceEngineKind` in the SDK).

### 1b. Where an Engine Binding Lives
- **Worker script** → `plugins/inference-<framework>/src/<name>/worker.ts`. The plugin owns the entry, so Vite must see the literal `?worker&url` import in app code pointing at the package path (cross-package worker URLs are still being proven — see §9.1 of `docs/design-worker-management.md`).
- **Adapter + its types** → `packages/inference-sdk/src/adapters/<name>.ts`; shared I/O shapes go in `src/engines/<name>.ts` so the worker can import them without pulling the adapter.
- **Worker URL + status sink + native cache** → `packages/stage-ui/src/libs/inference/runtime.ts` (injected at import time).
- App code imports the barrel `@proj-airi/stage-ui/libs/inference` (never an adapter file) so the runtime is configured before any adapter runs.
- New generic workers (not engines) should be built on `packages/worker-sdk`: declare a contract with `defineWorkerContract`, serve it with `serveWorker(runtime, connection)`, consume it with `createWorkerClient({ contract, transport })`. The layer is transport-agnostic — `./transport/eventa-main` + `./transport/eventa-worker` for Eventa over a `Worker`, `./transport/in-memory` for the same thread — and owns spawn, prime, capability gating, fault normalization, restart and liveness. Inference engines are **not** migrated onto it yet.

### 2. Multi-Window Inference & Single-Owner Leader Architecture
In Electron or multi-tab web, each BrowserWindow or tab possesses an isolated V8 heap.
- **Do not** instantiate independent heavy WebGPU models in secondary renderers (Chat, Dating Sim, Onboarding, Memory).
- Use the single-owner BroadcastChannel pattern (`web-llm-channel.ts`): the primary stage window (`mainWindow`) acts as the Inference Leader and hosts the physical Web Worker / GPUDevice. Secondary windows connect as clients, forwarding `loadModel` and `generate` calls over `BroadcastChannel`.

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

## 4. Known Pitfalls & Failure Modes

- **Web Worker `DataCloneError`**: WebGPU error objects (`GPUPipelineError`, `GPUOutOfMemoryError`, `DOMException`) cannot be serialized by browser `structuredClone`. Always pass them through `serializeWorkerError(err)` before posting or throwing across thread boundaries.
- **Multi-Renderer VRAM Duplication**: Spawning local LLM engines in multiple Electron renderer windows duplicates model weights in VRAM (~4 GB each), causing GPU OOM on 8 GB cards. Always route requests through the single-owner leader (`web-llm-channel.ts`).
- **OOM Reload Storms**: Never blindly restart a worker after `GPUOutOfMemoryError`. `GpuWorkerHost` halts restarts on OOM; downstream callers must handle the rejection and offer smaller models or manual retries.
- **WebGPU Memory Leaks**: Failing to call `.destroy()` on `GPUBuffer` or ONNX `InferenceSession` objects during worker reload causes VRAM exhaustion and browser tab crashes.
- **Worker Script Bundling**: Worker scripts must be bundled with Vite using `new Worker(new URL('...', import.meta.url), { type: 'module' })` to support cross-origin worker loading.
- **Transformers.js AutoModel Class Gap**: `AutoModelForVision2Seq` in `@huggingface/transformers` does not support `moondream1` architecture directly (`Unsupported model type: moondream1`). It must be instantiated via direct class load: `Moondream1ForConditionalGeneration.from_pretrained(modelId, { dtype: { embed_tokens: 'fp32', vision_encoder: 'q8', decoder_model_merged: 'q4' } })`.
- **Web-RWKV In-Browser Quantization (`from_reader` vs `from_prefab`)**: In-browser on-the-fly quantization (`quantize_mat_int8.wgsl`, `quantize_mat_nf4.wgsl` via `Session.from_reader()`) corrupts weights due to WebGPU buffer synchronization race conditions. The WGSL matrix multiplication kernels are healthy; deliver quantized models via pre-quantized CBOR `.prefab` files (`Session.from_prefab()`), saving 38%–58% download size and VRAM with 5s load times. See `docs/design-web-rwkv-quantization-architecture.md`.

## 5. Verification Workflows

- **Inference Suite Tests**: `pnpm -F @proj-airi/inference-sdk test` — the infrastructure suites (protocol, contract, gate, ledger, residency host, composed stack) plus the engine-adapter suites that moved here (`src/adapters/*.test.ts`, `src/cache-utils.test.ts`). `pnpm -F @proj-airi/stage-ui test:run src/libs/inference/` now finds no suites: everything under `libs/inference/` is the app binding and its barrel.
- **Worker Layer Tests**: `pnpm -F @proj-airi/worker-sdk test` — 6 suites / 64 tests over both transports; `pnpm -F @proj-airi/worker-sdk typecheck`.
- **Typecheck**: `pnpm -F @proj-airi/inference-sdk typecheck`, `pnpm -F @proj-airi/stage-ui typecheck`, and `pnpm -F @proj-airi/inference-<framework> typecheck` for each plugin package. Note that a stale `?worker&url` path is **invisible** to `tsc` (Vite's client types declare a wildcard module for it) and only fails at build time.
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
