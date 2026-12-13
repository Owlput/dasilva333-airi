# AIRI Rosetta Stone

Concept-to-file-path index for rapid context retrieval. Use this to find where anything lives — UI, data, providers, modules, audio, memory, or the integration plumbing between them.

> **Relationship to `.agents/skills/`:** The skills directory contains deep-dive domain guides (staged entry points, pitfalls, SOPs). This Rosetta Stone is the dense index layer — use it to locate where something lives; load the corresponding skill for implementation procedure.

---

## 0. Reading Order & Index (Read This First)

> **Stop head-sampling.** This document is long by design. Do **not** read only the first ~200 lines. Find the § you need below, jump straight to it, and read that section in full. Each section is self-contained.
>
> | If you are working on… | Go to § |
> | :--- | :--- |
> | App startup, window managers, DI wiring, the `eventa` contract | **1, 6 (providers)** |
> | Any visible window/island/chat surface (Control Strip, Stage, Chatbox, islands) | **2, 3, 4** |
> | Anything persisted — cards, chat logs, memory, sync, IndexedDB/localStorage keys | **5** (+ catalog) |
> | Swapping LLM/TTS/STT/vision/image backends, `defineProvider`, local model inference | **6** |
> | Feature modules (card-embedded vs standalone) — consciousness, speech, hearing, vision, discord, etc. | **7** |
> | TTS output, STT input, voice profiles, UST, audio capture | **8** |
> | Long/short-term memory, lifetime synthesis, echo chips, salience/dreaming | **9** |
> | LLM orchestration, ACT pipeline, tool calls, system-prompt composition, dating sim | **10** |
> | Discord bot, slash commands, vision routing | **11** |
> | MCP servers, tool bridges, stdio services | **12** |
> | Cross-window state sync — the **canonical BroadcastChannel registry (28 channels as of this pass)** | **13** |
> | Repo layout — "which package/app owns X" | **14** |
> | Decoding slang a user/agent used ("the tamagotchi", "the brain", "the strip") | **15** |
> | Hard-won pitfalls & failure modes (binary proxies, eventa serializer, eager watchers) | **16** |
> | Removed/legacy surfaces & why they no longer exist (**controls-island, scenes/Stage.vue**) | **17** |
>
> **Glossary of load-bearing terms** (search these exact strings):
> - **`eventa` / `defineInvokeEventa`** — typed IPC/RPC between main & renderer. §6 contract, §16 pitfalls.
> - **`unstorage` + `localforage`** — two IndexedDB layers: structured (`local:`) vs binary blobs. §5.
> - **`BroadcastChannel`** — cross-window sync. Two API styles: `useBroadcastChannel` (VueUse) and `new BroadcastChannel`. Naming is inconsistent (`airi-*` vs `airi:*` vs `airi::*`). §13.
> - **`defineProvider()`** — modular backend registry. §6.
> - **`AiriCard` / `AiriExtension`** — character card schema (CCv2/CCv3 + `extensions.airi`). §3, §7.
> - **`stage-tamagotchi`** — the Electron desktop app (NOT the legacy Tauri `crates/`). §14.
> - **Window managers vs UI** — every window has a main-process *manager* (`main/windows/<name>/`) and a renderer *page/component*. §2 pairs them.

---



## 1. Application Entry & Wiring

| Concept | Path | Notes |
| :--- | :--- | :--- |
| **DI composition root** | `apps/stage-tamagotchi/src/main/index.ts` | Where services are injected via `injeca`. Start here to trace how a service gets wired. |
| **Eventa IPC contract** | `apps/stage-tamagotchi/src/shared/eventa.ts` | All typed IPC/RPC event definitions between main and renderer. |
| **Window managers** | `apps/stage-tamagotchi/src/main/windows/` | One dir per window. Primary: `main/` (control strip), `stage/`, `chat/`, `caption/`, `widgets/`, `settings/`. Auxiliary: `about/`, `beat-sync/`, `customizer/`, `dashboard/`, `devtools/`, `inlay/`, `notice/`, `onboarding/`, plus `shared/` helpers. |
| **Renderer bootstrap** | `apps/stage-tamagotchi/src/renderer/` | `App.vue`, `router.ts`, layouts at `layouts/settings.vue` |
| **Renderer build config** | `apps/stage-tamagotchi/electron.vite.config.ts` | Vite config + route definitions for the Electron renderer |
| **Web app entry** | `apps/stage-web/src/App.vue` | `pages/`, `layouts/`; router config via `vite.config.ts` |
| **Main process services** | `apps/stage-tamagotchi/src/main/services/airi/` | discord, widgets (comfyui, artistry-bridge), mcp-servers |

---

## 2. Core UI & Surfaces

| Concept | Path |
| :--- | :--- |
| **Control Strip (Main Window)** | `apps/stage-tamagotchi/src/main/windows/main/index.ts` (Electron) | `packages/stage-ui/src/components/scenarios/layout/ControlStrip.vue` (UI) |
| **Actor Stage (Floating Island)** | `apps/stage-tamagotchi/src/main/windows/stage/index.ts` (Electron) | `packages/stage-ui/src/components/scenes/RendererStage.vue` (UI) |
| **Chatbox Window** | `apps/stage-tamagotchi/src/main/windows/chat/index.ts` (Electron) | `apps/stage-tamagotchi/src/renderer/pages/chat.vue` (UI) \| `apps/stage-tamagotchi/src/renderer/components/InteractiveArea.vue` (Host) |
| **Control Island (Original)** | ❌ **DEPRECATED / REMOVED** — `stage-islands/controls-island/` removed in `e10223f2e`. Replaced by `ControlStripHost.vue` (scenes) + `controls-island` settings store. |
| **Gemini Control Island** | ❌ **DEPRECATED / REMOVED** — `gemini-controls.vue` removed in `e10223f2e`. Gemini Bidi session moved to `packages/stage-ui/src/stores/modules/live-session.ts` + `pages/notice/gemini.vue` panel. |
| **Whisperbox (Input)** | `packages/stage-ui/src/components/scenarios/chat/WhisperDock.vue` |
| **Resource Island** | `apps/stage-tamagotchi/src/renderer/components/stage-islands/resource-status-island/index.vue` |
| **VRM Character** | `packages/stage-ui-three/src/components/Model/VRMModel.vue` |
| **Live2D Character** | `packages/stage-ui-live2d/src/components/scenes/live2d/Canvas.vue` | `packages/stage-ui-live2d/src/components/scenes/live2d/Model.vue` (renderer + DSL VM adapter; exposes `getDslState`/`dispatchDsl`/`selectDslChoice`) |
| **Live2D DSL Playground** | `apps/stage-web/src/pages/playground/live2d.vue` (plan §4 — sandboxed `/playground/live2d`; intimacy keyed `__playground__/<name>`) |
| **Spine Character** | `packages/stage-ui-spine/src/components/scenes/Spine.vue` | `packages/stage-ui-spine/src/components/scenes/spine/Model.vue` | Spec: [`docs/design-spine-model.md`](./design-spine-model.md) |
| **MMD Character** | `packages/stage-ui-mmd/src/components/scenes/MMD.vue` | `packages/stage-ui-mmd/src/components/scenes/mmd/Model.vue` |
| **Gemini Panel** | `apps/stage-tamagotchi/src/renderer/pages/notice/gemini.vue` (UI) | `packages/stage-ui/src/stores/modules/live-session.ts` (Bidi WebSocket) |
| **System Tray** | `apps/stage-tamagotchi/src/main/tray/index.ts` |
| **Caption Overlay** | `apps/stage-tamagotchi/src/renderer/pages/caption.vue` (UI) | `apps/stage-tamagotchi/src/main/windows/caption/` (Manager) |
| **Widgets Host** | `apps/stage-tamagotchi/src/renderer/pages/widgets.vue` | `apps/stage-tamagotchi/src/main/windows/widgets/index.ts` (Manager) |
| **Stage-Mate (Unity Companion)** | `apps/stage-mate/` (Sidecar Runtime) \| `apps/stage-tamagotchi/src/main/services/airi/stage-mate/index.ts` (Service) \| Spec: [`docs/project-gunslinger-sidecar-mod.md`](./project-gunslinger-sidecar-mod.md) |
| **Onboarding V3 (Canonical)** | `packages/stage-ui/src/components/scenarios/dialogs/onboarding/v3/onboarding-v3.vue` (UI) \| `apps/stage-tamagotchi/src/renderer/pages/onboarding-v3.vue` (Page `/onboarding-v3`) \| `apps/stage-tamagotchi/src/main/windows/onboarding/index.ts` (Electron Window) \| Spec: [`docs/design-onboarding-v3.md`](./design-onboarding-v3.md). Walkthrough test: `scripts/tests/onboarding-ui-harness/` (mounts the panel behind a mocked host; `tour` walks all 19 chapters to the finale commit). *(V2 under `v2/` is deprecated reference)* |

---

## 3. Settings & Editing

| Concept | Path |
| :--- | :--- |
| **AIRI Card Editor** | `packages/stage-pages/src/pages/settings/airi-card/index.vue` |
| **Character Wizard (Guided)** | `packages/stage-pages/src/pages/settings/airi-card/guided.vue` |
| — Identity Tab | `.../tabs/CardCreationTabIdentity.vue` |
| — Behavior Tab | `.../tabs/CardCreationTabBehavior.vue` |
| — Generation Tab | `.../tabs/CardCreationTabGeneration.vue` |
| — Acting Tab | `.../tabs/CardCreationTabActing.vue` |
| — Artistry Tab | `.../tabs/CardCreationTabArtistry.vue` |
| — Modules Tab | `.../tabs/CardCreationTabModules.vue` |
| — Proactivity Tab | `.../tabs/CardCreationTabProactivity.vue` |
| **Vision Settings** | `packages/stage-pages/src/pages/settings/modules/vision.vue` | `visionStore` |
| **Module Settings Pages** | `packages/stage-pages/src/pages/settings/modules/` |
| **Provider Config Pages** | `packages/stage-pages/src/pages/settings/providers/` — one `[providerId].vue` per category, each rendering `ProviderSettingsPage`; there is no page per provider |
| **Provider Settings Form** | `packages/stage-ui/src/components/scenarios/providers/provider-settings-page.vue` (+ `provider-config-fields.vue`) — renders whatever the definition's `fields` declare |
| **Provider Form Contract** | `packages/inference-sdk/src/provider-form.ts` — `ProviderFormFields<TConfig>`, `ProviderFieldSpec`, `defaultsFromFields` |
| **Docs Viewer Sidebar** | `apps/stage-tamagotchi/src/renderer/constants/docs-sidebar.ts` |
| **Docs Viewer Router** | `apps/stage-tamagotchi/src/renderer/pages/settings/docs/[...path].vue` |

---

## 4. Chatbox Elements

| Concept | Path |
| :--- | :--- |
| **Chat History (Host)** | `packages/stage-ui/src/components/scenarios/chat/history.vue` |
| **Assistant Bubble** | `packages/stage-ui/src/components/scenarios/chat/assistant-item.vue` |
| **User Bubble** | `packages/stage-ui/src/components/scenarios/chat/user-item.vue` |
| **Bubble Actions Menu** | `packages/stage-ui/src/components/scenarios/chat/components/action-menu/index.vue` — Reka-based right-click/long-press menu offering copy, delete, edit, retry, fork, and journal moment options |
| **Bubble Render Parts** | `packages/stage-ui/src/components/scenarios/chat/response-part.vue` (Reasoning drawer); `packages/stage-ui/src/components/scenarios/chat/tool-call-block.vue` (Tools) |
| **Reasoning Drawer Width** | `assistant-item.vue` gives reasoning-bearing bubbles and `ChatActionMenu` full width within the placement cap. `response-part.vue` clips an out-of-flow, right-anchored text track; measurements only toggle the leading fade. Do not derive a sliced preview from its own intrinsic width. |
| **Director Note Bubble** | `packages/stage-ui/src/components/scenarios/chat/DirectorNoteBubble.vue` |
| **Chat Layout (Widget)** | `packages/stage-layouts/src/components/Widgets/ChatArea.vue` — main chat container, ACT bubble styling, image attachment state |
| **Journal Strip (Chips)** | `apps/stage-tamagotchi/src/renderer/components/InteractiveArea.vue` — scrollable image/text/episode previews |
| **Mood / Vibe Indicator** | `apps/stage-tamagotchi/src/renderer/components/InteractiveArea.vue` — emotional baseline display |
| **Toolbar Strip** | `apps/stage-tamagotchi/src/renderer/components/InteractiveArea.vue` — buttons: Grounding, Memory, Trash, Send |
| **Image Attachments (Drop Zone)** | `packages/ui/src/components/form/textarea/basic-text-area.vue` — file drop handling |

---

## 5. Data Layer & Persistence

The canonical reference for every storage key, type, and sync behavior is **[`docs/data-catalog.md`](./data-catalog.md)**. Below are the key entry points.

### Architecture
- **Unified storage layer**: `packages/stage-ui/src/database/storage.ts` — `unstorage` with two IndexedDB mounts (`local:` for data, `outbox:` for sync queue). All writes automatically enqueue sync operations.
- **Database repos**: `packages/stage-ui/src/database/repos/` — one file per domain (characters, chat sessions, text journal, short-term memory, lifetime memory, provisioning sessions, echo chips, director notes, providers).

### Key Namespaces (quick reference)
| Namespace | Stores | Sync Behavior |
| :--- | :--- | :--- |
| `local:airi-cards` | All character cards | Merged per-card by timestamp |
| `local:chat/sessions/{id}` | Full chat records | Merged messages + conflict detection |
| `local:chat/index/{userId}` | Session index (organized by character) | Merged per-session |
| `local:memory/text-journal/{userId}` | Long-term memory entries | Merged by ID |
| `local:memory/short-term/{userId}` | Daily summary blocks | Merged by ID |
| `local:memory/lifetime/{characterId}` | Eternal thread artifacts | Universe-scoped key (`{characterId}:{universeId}`); data merged by artifact id (LWW) |
| `local:memory/echo-chips/{userId}` | Semantic bursts | Merged by ID |
| `local:director/sessions/{id}` | Director notes | Full LWW, conflict-protected |
| `local:characters` | Community character catalog | Full LWW |
| `local:providers` | Provider configurations | Full LWW |
| `local:sync-metadata/*` | Internal sync tracking | Skipped by sync |
| `local:model-drivers.…` | Model-driver host records: models, profiles, prompts, tombstones, migration markers (`HOST_STORAGE_KEYS` in `packages/stage-renderer-sdk/src/host/core/keys.ts`) | Merged by record. **`.`-separated** (rule + rationale in P3-D24); scan with `HOST_STORAGE_KEYS.rootPrefix`, never the bare root |
| `local:airi-driver.{driverId}.…` | One driver's own namespace (`driverStorageRoot`), relative keys only | Out of AIRI's backup until the driver transfer bundle; **`.`-separated** because `unstorage` rewrites `/` to `:` (P3-D24) |

### Binary Assets (localforage — separate IndexedDB)
| Asset | Key Pattern | Store File |
| :--- | :--- | :--- |
| Background images | `bg-{nanoid}` | `packages/stage-ui/src/stores/background.ts` |
| Display models (VRM/Live2D/Spine/MMD) | `display-model-{nanoid}` | `packages/stage-ui/src/stores/display-models.ts` |
| Stickers | `sticker-data-{id}` | `packages/stage-ui/src/stores/stickers.ts` |
| Custom VRM animations | `custom-vrma-animation-{id}` | `packages/stage-ui-three/src/stores/custom-vrm-animations.ts` |

### Sync Provider
- **Orchestrator**: `packages/stage-ui/src/stores/sync-engine.ts` — `StorageClient` interface, merge logic, reconciliation for backgrounds and models.
- **Storage backends**: `ElectronFSClient` (local filesystem) and `S3StorageClient` (S3-compatible, including R2).

---

## 6. Provider System

The provider architecture lets TTS, LLM, STT, vision, and image generation backends be registered as interchangeable "providers."

For a complete, categorized index of every registered provider, see **[`docs/provider-catalog.md`](./provider-catalog.md)**.

> **Modular Provider Registry:** Providers are defined modularly under `plugins/provider-online/src/providers/<provider-id>/index.ts` (cloud vendors) or `plugins/provider-local/src/providers/<provider-id>/index.ts` (on-device engines) using `defineProvider()`. Both packages register into one shared table and export `listProviders()`; each also exports `src/plugin.ts` built with `defineProviderPlugin`, so no app source names a provider package. **Providers and engines load on demand:** `stage-tamagotchi` and `stage-web` front these seams through the plugin platform — `registerProviderCatalogueAcquisition`/`registerEngineCatalogueAcquisition`, backed by bundled plugin records (desktop: `apps/stage-tamagotchi/src/renderer/libs/plugin-host/`; web: `apps/stage-web/src/libs/plugin-bundled-records.ts`, the P5-era flip that gives web the P1 architecture — first-party providers become toggleable records there, and a disabled record really removes its providers, a law the glob could never enforce); `stage-pocket` still registers a lazy `import.meta.glob` of `plugins/provider-*/src/plugin.ts` (catalogue) and `src/engines.ts` (services) with `registerProviderCatalogueLoaders`/`registerEngineCatalogueLoaders`. Either way boot carries no provider module, verified at zero. The pull happens when the user opens Settings or onboarding, when a stored faculty selection already exists, or when a feature is used; the catalogue is exactly what the modules yielded. Surfaces render what is missing instead of failing silently (`useProviderAvailability` + `ProviderRequirementNotice`). Configurations and user catalog instances are persisted in IndexedDB via `providersRepo`.

### Core Files
| Concept | Path |
| :--- | :--- |
| **Provider Registry & API** | `plugins/provider-online/src/providers/registry.ts` — the shared table (`defineProvider()`, `listProviders()`, `getDefinedProvider()`); `plugins/provider-local/src/providers/registry.ts` re-exports it. |
| **Provider Definitions** | `plugins/provider-online/src/providers/<id>/index.ts` and `plugins/provider-local/src/providers/<id>/index.ts` — config `fields`, UI metadata, `cache`/`defaults`/`provides` declarations, and validators (e.g. `openai/`, `ollama/`, `kokoro-local/`, `web-rwkv/`, `web-llm/`). |
| **App-side Catalogue** | `packages/stage-ui/src/stores/providers/catalog.ts` — `setProviderDefinitionSource` (called once by the app) plus `listProviderDefinitions()`/`getProviderDefinition()`; `stores/providers/derived.ts` answers the queries that replace id comparisons. |
| **Provider Pull (lazy)** | `packages/stage-ui/src/libs/inference/catalogue.ts` — `registerProviderCatalogueAcquisition` (plugin-platform backed: tamagotchi, stage-web) or `registerProviderCatalogueLoaders` (glob: stage-pocket); memoised `ensureProviderCatalogue`/`pullProviderCatalogueIfRegistered`, reactive `readProviderCatalogueState`; the app entry registers one or the other. |
| **Engine Pull (lazy)** | `packages/stage-ui/src/libs/inference/engines.ts` — the same shape (and the same two registration variants) for `plugins/provider-*/src/engines.ts`: `requireEngineCapability('streamInputTranscription' \| 'embeddingSearchWorker' \| ...)` awaits the pull, then hands back the capability. |
| **Unavailable State UI** | `packages/stage-ui/src/composables/use-provider-availability.ts` + `components/scenarios/providers/provider-requirement-notice.vue` — says whether the modules are not pulled yet or no provider is set up, and offers the matching load/configure action. |
| **Precache Barrier (web)** | `apps/stage-web/vite.config.ts` — `InferencePrecacheBarrier`: the service worker must not undo the on-demand contract, so a bundle-graph pass treats chunks holding `plugins/provider-*`/`plugins/inference-*` modules as walls, hands everything reachable only through them (plus their exclusively-referenced wasm/worker assets, to a fixed point) to workbox `globIgnores`, and gives the same files a `CacheFirst` runtime route. The app-shell VAD worker stays precached by design: it is app code, not a provider plugin. |
| **Provider Store & Catalog** | `packages/stage-ui/src/stores/provider-catalog.ts` — Pinia store for configured catalog instances. |
| **Provider Type Definitions** | `plugins/provider-online/src/types.ts` — the contract (`ProviderDefinition`, `ModelInfo`, `VoiceInfo`); `packages/stage-ui/src/stores/providers/definition.ts` is the structural mirror the app codes against. |
| **Database Persistence Repo** | `packages/stage-ui/src/database/repos/providers.repo.ts` — persists configured provider instances in `local:providers`. |

### Provider Contract
Every provider implements this shape (defined in `providers.ts`):
```typescript
interface ProviderMetadata {
  id: string
  category: 'chat' | 'embed' | 'speech' | 'transcription' | 'vision'
  tasks: string[]
  deployment: 'local' | 'cloud'
  defaultOptions: () => Record<string, unknown>
  createProvider: (config) => Provider | Promise<Provider>
  capabilities: {
    listModels?: (config) => Promise<ModelInfo[]>
    listVoices?: (config) => Promise<VoiceInfo[]>
    loadModel?: (config, hooks?) => Promise<void>
    getSpeechCapabilities?: (config) => Promise<SpeechCapabilitiesInfo | null>
    supportsSSML?: boolean
    supportsPitch?: boolean
  }
  validators: {
    validateProviderConfig: (config) => Promise<ProviderValidationResult>
  }
}
```

### Inference Protocol (Local Models)
- **SDK**: `packages/inference-sdk/` (`@proj-airi/inference-sdk`) — the engine-agnostic local inference infrastructure, source-only with no build step. Entry points mirror the file names below, so `@proj-airi/inference-sdk/contract` etc. resolve straight to source.
- **Wire contract**: `packages/inference-sdk/src/contract.ts` — Eventa events and payloads for every on-device provider (load, generate/transcribe/process/decide, unload), plus `consumeLoadStream`, `signalWithTimeout`, `createIdleTimeout`. Provider payload types that used to sit with their worker are here: `src/providers/web-llm.ts`.
- **Protocol helpers**: `packages/inference-sdk/src/protocol.ts` — error classification (`classifyError`, `classifyDeviceLossReason`), abort/timeout errors, request ids, worker error sanitization.
- **Coordinator singleton**: `packages/inference-sdk/src/coordinator.ts` — process-wide ledger and gate (`getGPUCoordinator()`, `getGpuExecutor()`), plus the per-model VRAM estimates.
- **GPU Resource Coordinator**: `packages/inference-sdk/src/gpu-resource-coordinator.ts` — VRAM bookkeeping, pressure telemetry, LRU eviction, device-loss fallback.
- **Gate**: `packages/inference-sdk/src/gpu-executor.ts` — priority + aging arbitration at concurrency 1, cooperative yield, abort.
- **Residency host**: `packages/inference-sdk/src/gpu-worker-host.ts` — lazy spawn, restart backoff, OOM circuit breaker, inactivity TTL, device-loss promotion.
- **Model catalog & timeouts**: `packages/inference-sdk/src/constants.ts`.
- **Injection surface**: `packages/inference-sdk/src/runtime.ts` — `configureInferenceRuntime({ updateStatus, removeStatus, nativeModelCache })`, `updateInferenceStatus`, `removeInferenceStatus`, `getNativeModelCache()`. The two things the SDK cannot own (reactive status state, the native bridge) are injected here once. Worker scripts were the third until 2026-12-06 and are gone: every provider spawns its own entry, so the SDK enumerates no provider kinds and maps no URLs. Status shape: `src/status.ts`. Provider metadata: `src/providers/` (`web-llm.ts`, `vad.ts`). Per-engine catalogs and clients live with their provider in `plugins/inference-*`; Kokoro is the first fully colocated one. Cache keys: `src/cache-key.ts`. Model *stores* are downstream, and the SDK holds none: `src/cache-contract.ts` names what the SDK needs from one (`owns`/`measure`/`has`/`clear`, optional Web-Cache-shaped `match`/`put`, plus `perModel` so a settings surface can tell a single-slot engine from a per-model one — the provider↔scope relation is a provider declaration (`ProviderDefinition.cache`), never a store field; the module imports nothing), `src/cache-registry.ts` is the directory a host or provider fills, and `src/cache-utils.ts` answers `isModelCached`/`getModelCacheSize`/`clearModelCache`/`clearSingleModelCache` over whatever was registered — no provider name, no storage layout, no platform API. The implementations are `src/cache-stores.ts` (`createCacheStorageStore` / `createOpfsStore` / `createWebRwkvStore` / `createWebLlmStore` / `createNativeStore`) — parameterised, so they still contain no provider name and no layout; the browser host's scopes (names and `owns` predicates) are `packages/stage-ui/src/libs/inference/stores.ts`, and the e2e browser lane registers the three its assertions read in `packages/inference-e2e/src/support/runtime.ts`. The cache UI is split the same way: `components/scenarios/settings/model-cache-manager.vue` is an index (one row per scope, links to the providers that declare it, a delete prompt only for a scope no provider claims), and `components/scenarios/providers/provider-cache-section.vue` is the editor (that provider's `listModels`, each model's cached state via `cacheKey` → `store.has`, per-model remove, `store.download` when it exists). The Node lane's disk cache (URL → path mapping, a `match`/`put` cache over a directory, a streamed proxy-aware download, and the `env` wiring that makes `@huggingface/transformers` read it) is the harness's `packages/inference-e2e/src/support/disk-model-cache.ts`, which writes the same layout the e2e browser router serves.
- **Provider contract**: `packages/inference-sdk/src/provider-contract/` — `ProviderKind` (`convert` | `generate` | `decide` | `measure`), the manifest a provider declares before it runs, the four runtime interfaces, the result every provider answers with (`./stream` — one `ProviderStream` of `Progress<M>` = `{ value, done, session? }`, a unary answer being a stream of one; `break` is cancellation and a failure rejects, never a payload variant — with `./artifacts` fixing the value type per modality), and the registry an application fills so a caller resolves a provider by capability instead of importing a plugin. The two stream readers live outside the contract, in `packages/inference-sdk/src/consume.ts` (`./consume`): `settle` requires the item marked `done` (a stream that ends without one is `INFERENCE_FAILED`, not the last partial item), `latest` is last-write-wins for a `continuous` provider — so the contract says how a provider answers and never how a caller reads it. `packages/inference-sdk/src/session.ts` (`./session`) is the third caller-side helper: `invokeSession` feeds a stream of inputs to one provider as one session. `packages/inference-sdk/src/provider-host.ts` is the pair seam for the worker: the provider declares a contract, the SDK supplies the transport. See *Provider Contract (What a Network Does)* below.
- **ONNX runtime**: `packages/onnx-runner/` (`@proj-airi/onnx-runner`) — the one entrypoint for `onnxruntime-web`. It re-exports the runtime (`env`, `InferenceSession`, `Tensor`), bundles the `jsep` `.wasm` + `.mjs` as `?url` assets, and exposes `configureOrt()` — an idempotent environment configuration (artifacts, thread count from COOP/COEP + cores, SIMD, proxy off). Every ONNX path imports this instead of `onnxruntime-web`, so the runtime and its binaries cannot disagree: the four custom-loop providers import it directly, the seven `inference-transformers` workers and Kokoro call `configureOrt()` at module scope, and an ESLint `no-restricted-imports` block keeps every other package off `onnxruntime-web` (enforced, not documented). `./node-device` is the provider policy both halves read: `resolveExecutionProviders()` answers CPU or DirectML on a named DXGI adapter (index 0 is the integrated GPU on a hybrid machine, which is why the adapter is a parameter), and it is pure — no imports, no environment — so the caller owns its own flags. The Node *runtime* is a separate package, `packages/onnx-runner-node/` (`@proj-airi/onnx-runner-node`, one pinned `onnxruntime-node`): a Node host aliases `@proj-airi/onnx-runner` to it at build time, so a provider keeps importing the browser name and never learns which half answered. Deliberately **not** in the SDK: the SDK also serves online providers and must not learn that ONNX exists.
- **Device probe**: `packages/inference-sdk/src/hardware.ts` — `probeDeviceCapabilities()` (`{ webgpu, wasm, opfs }`) and `resolveInferenceDevice(requested)` (the "ask for the GPU, fall back to WASM" policy every provider worker used to re-implement). Delegates to `stage-shared`'s `detectWebGPU()`, so there is one adapter round trip per realm.
- **WebGPU detection**: `packages/stage-shared/src/webgpu/detect.ts`.
- **Generic worker lifecycle**: `packages/worker-sdk/` (`@proj-airi/worker-sdk`) — contract (`defineWorkerContract`, `unaryOp`/`streamOp`), serve shell (`serveWorker`), client (`createWorkerClient`: lazy spawn, single-flight prime, capability gate, fault normalization, bounded restart, liveness), fault vocabulary (`WorkerFault`, `WorkerFaultError`), and the transport seam (`src/transport/types.ts`). **Transport-agnostic**: the layer knows nothing about threads or Eventa; `./transport/eventa-main` + `./transport/eventa-worker` are the Web Worker implementation and `./transport/in-memory` is the same-thread one. 6 suites / 64 tests.
- **Provider plugins**: the 13 worker entries moved out of the app into one private, source-only package per framework — `plugins/inference-transformers` (whisper, vad, blip, moondream, attention-guard, background-removal), `plugins/inference-onnxruntime` (laya, moss, pocket-tts), `plugins/inference-kokoro`, `plugins/inference-web-llm`, `plugins/inference-web-rwkv`, `plugins/inference-needle`. One entry per provider inside each package; 28 files / 16,396 lines in total.
- **Workers and clients**: a provider's worker (`plugins/inference-*/src/<provider>/worker.ts`) and its main-thread client (`…/client.ts`) live in the same plugin, and the SDK owns **no provider code** — it names the wire contract, the provider contract and the host (gate, ledger, residency host, runtime injection). `packages/inference-sdk/src/adapters/` is **gone**: every client moved beside its worker on 2026-12-05, VAD's into `packages/vad/src/client.ts`, and `cache-utils.ts` stayed in the SDK as host infrastructure. The app's binding is **`packages/stage-ui/src/libs/inference/runtime.ts`** — the status sink and `NativeAI`, nothing else. **A provider spawns its own worker**: `new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })` written inside `plugins/inference-*/src/<provider>/client.ts`, so no package above it names a worker script (`embeddings` and `flowmdm` have done this since they were written; the other eleven followed on 2026-12-06, and `createEngineWorker`/`InferenceEngineKind` were deleted). The build obligation this creates is the one a `?worker&url` map used to hide: every `inference-*` plugin must be **aliased to source** and **excluded from `optimizeDeps`** in each app, because a pre-bundled client's `import.meta.url` rewrite lands in `.vite/deps/`, where no worker exists — the provider then hangs on its first request with an empty error. All three apps and both e2e configs carry that alias/exclude pair.

- **Worker management**: [`docs/design-worker-management.md`](./design-worker-management.md) — the generic worker layer (contract registry, `serveWorker` shell, `createWorkerClient`, prime handshake, transport seam), with local inference as its first consumer and the semantic-search worker as the second that keeps it honest. Covers the entry inventory, the plugin split by framework, and the migration phases. The injection seam, the generic layer and the provider move are shipped; FlowMDM is the first provider migrated onto the generic layer, and the app's thirteen worker URLs now point at the plugin packages (§9.1 of that document).

### Provider Contract (What a Network Does)

`packages/inference-sdk/src/provider-contract/` (`@proj-airi/inference-sdk/provider-contract`) — the taxonomy a provider is described on and the interface it must implement. Same split as `@proj-airi/stage-renderer-sdk`: the SDK names the declaration (`InferenceProviderManifest`) and the interface (`InferenceProvider`, one member: `invoke`) plus its erased form for the directory (`ProviderRuntime`), the `plugins/inference-*` package owns the provider.

- **Four kinds, one axis — and one method.** Every provider is exactly one of `convert`, `generate`, `decide`, `measure`; the kind is manifest data the directory queries (`findProviderManifests({ kind })`) and describes what the provider promises, not a second method a consumer must learn. Every provider answers one call, `invoke(input, options)` → `ProviderStream<M, V>`, so a consumer that resolved by capability holds `InferenceProvider<'audio'>` and never learns which kind produced the clip. The four per-kind interfaces and `ProviderRuntime`'s union were deleted on 2026-12-06: each provider now extends `InferenceProvider<M, In, V>` directly, and `ProviderRuntime` is that interface with the payload erased (`InferenceProvider<Modality, any, any>`) for the registry's loader. Three adapters keep a provider's implementation one line: `unary(run)` for a call that answers once, `fromText(run)` for a generator whose deltas are items, `fromGenerate(run, adapt)` for an artifact that arrives whole (progress forwarded to the invoke's `onProgress`, never an item). `kind` and `shape` survive as queryable data, not as dispatch.

  | Kind | Promise | Judged by | Call |
  |---|---|---|---|
  | `convert` | same information, another representation | fidelity | one artifact |
  | `generate` | content that was never in the input | quality | many items, the last `done` |
  | `decide` | one outcome from a bounded, documented set | accuracy, latency | one answer, `done` |
  | `measure` | a reading of the input over time | calibration | one reading per frame, never `done` |

  The first two are the familiar fidelity/creativity split. The other two are what a provider does when its output is not a representation of the input at all — `decide` picks from a vocabulary (a probe, a gate, an act), `measure` reports a number per frame (speech probability, salience).

- **Every call names a profile.** `ProviderInvokeOptions` and `ProviderActivationOptions` carry a required `profileId` (`packages/inference-sdk/src/provider-contract/profile.ts`): one configured instance of a provider — endpoint, credential, knobs — not a property of the implementation. The id is opaque and minted by the application; **the provider owns everything else** — content, schema, validation and id policy — and the provider keeps the values in the `ProviderStorage` (`./storage`) its host handed it, already scoped to that provider. `createProfileStore(storage, declaration)` (`./profile-store`) is the primitive it builds `listProfiles` / `readProfile` / `saveProfile` / `removeProfile` with; `readProfile` omits what the declaration marks `secret`, and an empty secret on save keeps the stored one. The host's half is only an isolated key space (`packages/stage-ui/src/libs/inference/provider-storage.ts`, `settings/provider-store/<providerId>/`) plus the **active binding** (`packages/stage-ui/src/libs/inference/profiles.ts`, `settings/inference/active-profile/v1`) — the caller's choice, not provider state, the same split `@proj-airi/stage-renderer-sdk` uses for `HostModelProfileRecord` beside the renderer's own content. `getProviderSettings(id)` answers the declaration without resolving the provider, so a form is drawn before an instance exists; a provider that declares nothing has exactly one profile and passes `DEFAULT_PROVIDER_PROFILE_ID`, so no record is written for the fourteen local providers. **The panel is `packages/stage-pages/src/pages/settings/providers/inference/index.vue`**, reached from the providers index.

- **Online provider definitions are their own package.** `plugins/provider-online/src/` (`@proj-airi/provider-online`) holds one directory per vendor — `302-ai`, `anthropic`, `openai`, `ollama`, … — each exporting a `defineProvider` registration: id, tasks, the zod schema its config form is drawn from, the client factory that builds the vendor's provider, and the validators that ask the service whether the config works. `provider-online/src/types.ts` is the contract (`ProviderDefinition`, `ProviderInstance`, `ModelInfo`, `VoiceInfo`, `System1Provider`), `./validators/run` plans and runs the checks, `./tool-schema` sanitizes tool declarations. **A definition is not chat-shaped**: `tasks` decides the category, so the speech vendors live here too — `providers/elevenlabs/`, `deepgram-tts/`, `microsoft-speech/`, `alibaba-cloud-model-studio/`, `index-tts-vllm/`, `aws-polly-tts/`, `volcengine/`, `openrouter-audio-speech/`, `player2-speech/`, `minimax-speech/`, `mimo-audio-speech/` and `google-gemini-audio-speech/` each ship their zod config, client factory, model and voice lists and `capabilities.speech` (`supportsSSML`, `supportsPitch`, which `packages/stage-ui/src/stores/providers/converters.ts` maps onto `ProviderMetadata.capabilities` so the speech store's gates keep working), and the app's registry admits speech definitions instead of keeping its own copy. A vendor whose transport does not look like `POST /audio/speech` keeps the OpenAI speech surface and adapts inside its own `fetch`: Polly rewrites the body and signs it, OpenRouter and Gemini turn their answer into PCM16 and wrap it in a WAV header (the wrap is shared in `provider-online/src/audio/wav.ts`, not duplicated per vendor), MiniMax and MiMo unwrap SSE / chat-completion audio. The three things a definition cannot know — the active chat session, how to renew a rejected credential, and which credential the app already holds for *another* provider (Google issues one AI Studio key for chat and speech) — reach it through `configureProviderOnline` (`./runtime`), which never imports a store: `packages/stage-ui/src/libs/providers/runtime.ts` fills the hooks, the credential ones with dynamic imports, and the session *value* is registered by the store that owns it (`stores/chat/session-store.ts` calls `setProviderSessionIdSource(() => activeSessionId.value || undefined)`), so the dependency points chat → catalogue. A definition that needs a credential the host already has asks `sharedCredential(providerId)`; it must never read `window.localStorage` itself, which is exactly what the Gemini speech vendor did before it moved. It did not, briefly: importing the chat store from the runtime module put the whole chat graph — repos, memory stores and, through `stores/modules/airi-card`, the Live2D Vue components — behind a barrel the catalogue and its suites import, and a Node suite died transforming `Live2dGimmickDeck.vue`. The app's seam is `packages/stage-ui/src/libs/providers/` (`index.ts` re-exports the package and imports `./runtime` to fill the hooks), so consumers keep one import path while the 200 kB of vendor knowledge lives in a package.

- **Corpus**: `convert` — kokoro, pocket-tts, moss (text→audio), whisper (audio→text), blip (image→text), embeddings (text→vector), background-removal (image→image). `generate` — web-llm, web-rwkv (text→text), moondream (image+text→text), flowmdm (text→motion), needle (prompt→filler sentence: free-form text, so a generator even though its caller treats it as a probe). `decide` — laya, attention-guard (one frame → `BASELINE`/`IGNORE`/`NOTE`/`PROMOTE`, with its hash/CLIP/OCR stages as the evidence it answers with). `measure` — vad.
- **Other axes, carried as data on the manifest, not as separate interfaces**: `reads`/`writes` (`Modality`), `shape` (`unary` | `streaming` | `progressive` | `continuous` — generation is incremental, measurement continuous, conversion settles into one artifact even when the worker streams pieces), `residency` (`resident` | `perCall` | `alwaysOn`), `determinism` (what `cache-key` may cache), `statefulness` (`stateless` | `session`).
- **Chat is the compound artifact**: a turn is not a `string` — it carries the text, its reasoning and the tool calls the caller has to run — so chat is its own modality (`writes: 'chat'`; a conversation input declares `reads: ['chat']`), its types live in `packages/inference-sdk/src/chat.ts` (`./chat`), and `settleChat` drains a stream to `ChatTurn` (`content`, `reasoning`, `toolCalls`). The stream is four items — `text-delta`, `reasoning-delta`, `tool-call`, `finish` — so neither reasoning nor a call is ever recovered from text, and the union grows by adding an item rather than by reusing one. One `invoke` is one turn whose history is the payload: a generation that stopped on a tool call is continued inside it, with the tool answered through `ProviderInvokeOptions.executeTool`, so the model reads the result before it asks again. The provider parses its service's wire and its model family's own template; the SDK parses nothing. What a service needs echoed back verbatim — a `reasoning_content`, an Anthropic `signature`, a Gemini `thoughtSignature` — stays inside the provider, keyed by the call's `session`, and never reaches the stream or the transcript.
- **A session is a call option, and a stream of inputs can be one**: `ProviderInvokeOptions.session?: string` names the conversation a call belongs to — opaque to the SDK, keyed by the provider for whatever continuity it has — and `Progress.session` echoes it, so several sessions over one provider stay tellable apart. `invokeSession(provider, session, inputs, options?)` (`packages/inference-sdk/src/session.ts`, `./session`) is the caller's half: one `invoke` per source item, the same key every time, the caller's other options passed through, the next item pulled only after the previous call's stream ended, and `break` returning both ends. It is not a payload field because a payload is carried verbatim, and copying it loses what a class keeps in internal slots (`ImageData`).
- **Deliberately not axes**: hardware is `InferenceProviderRequirements` (a precondition, not a behaviour); urgency is `GPU_PRIORITY` (a property of the call); a quality metric belongs to whoever consumes the output; remote-vs-local is a provider concern, so an HTTP provider that synthesizes speech implements `convert` exactly like a worker does.
- **Failures carry a behaviour, and name the cause as data**: an `invoke` reports a failure as a rejection carrying `InferenceContractError` (`.behavior`, `.code`, `.details`), reusing the wire's `ErrorPayload`, so a caller branches on `retry` / `fallback` / `stop` / `cancel` without a try/catch per provider and without the SDK owning an enum of every service's status codes — a remote provider says `AUTH` or `HTTP_429` as a free-form `code` and puts `status`/`retryAfterMs` in `details`. `behaviorOf(code)` is the bridge from the local vocabulary (`OOM`, `DEVICE_LOST`, `TIMEOUT`, …) that `classifyError` still answers, `isRetryable(failure)` is the one predicate that reads it, and a failure that already crossed a contract boundary is forwarded unchanged — behaviour, code and details — rather than re-classified by message. `settle` (`./consume`) propagates that same rejection rather than inventing a second one. Loading and unloading are not streams, so they answer `ContractResult<T>` (`{ ok: true, value }` | `{ ok: false, error }`) instead. A measurement has no terminal value at all, so a failed frame rejects too, and the consumer that already treats a failed frame as "not speech" keeps doing so.
- **What the provider can offer is pulled, not declared**: `catalog()` → `Promise<ContractResult<ProviderCatalog>>`, optional on `InferenceProvider`, answers models and selections (`ProviderSelectionDescriptor` — voices, languages) when a caller actually needs a list. It is the one thing the manifest deliberately does not carry: a remote provider cannot name its models before it has asked its service with a credential, and a local one whose catalog ships with its weights answers without loading them. Nothing caches the answer — a caller that wants a fresh list asks again, and the app's persisted listing stays the app's. Kokoro is the reference implementation (models + voices from the package). The manifest's `entry.worker` is gone too: no code ever read it, and every provider spawns its own entry since 2026-12-06.
- **An online provider is a wrapper, not a second contract**: the SDK stays xsai-free and credential-free — the `plugins/inference-*` packages are local providers, and the remote one is a package that imports its provider library and answers the same `invoke`, one turn per call. Not built yet; [`docs/design-online-providers.md`](./design-online-providers.md) holds the xsai facts, the single-generation shape and the rejected stubs.
- **Loading is its own member, not part of the invoke**: `activate({ model, signal, onProgress })` → `ContractResult<ProviderActivationReport>`, present on every provider that keeps weights between calls (`perCall` and `alwaysOn` providers have none). `model` is an `ProviderModelDescriptor.id` from the catalog the provider answers, so a caller never learns a quantization or a device string, and the report names what is *actually* resident after a device fallback so the caller's selection stays honest.
- **Three boundary helpers**: `toContractFailure(error, phase)` converts a throw into a failure inside a provider (and preserves the code of a failure that already crossed a contract boundary, so a proxy can forward one unchanged); `unwrapContractResult(result)` converts a failure back into a throw where the consumer's API cannot return one (a provider `fetch`, a preload task), re-raising `CANCELLED` and `TIMEOUT` as the canonical `AbortError` / `TimeoutError` so the existing downstream checks still match; `streamFromProducer(run)` bridges a push-style producer — a worker callback, a channel message — into the internal `GenerateEvent` stream that `fromText` / `fromGenerate` adapt into an `invoke`, so each provider does not re-implement the queue.
- **Status**: all fourteen provider clients *are* the provider interface — kokoro (`getKokoroProvider()`, `InferenceProvider<'audio', KokoroConvertInput>`), the local vision tagger (BLIP), background removal, MOSS TTS and Pocket TTS likewise for audio and image artifacts; Whisper (`getWhisperProvider()`) for audio→text; FlowMDM (`getFlowMdmProvider()`), WebLLM (`getWebLlmProvider()`), Web-RWKV (`getWebRwkvProvider()`), Moondream (`getMoondreamProvider()`) and Needle (`getNeedleProvider()`) as text or motion providers; Laya (`getLayaProvider()`) and the attention guard (`getAttentionGuardProvider()`) as deciders, whose `'label'` value they name concretely (`LayaDecision`, `AttentionGuardProcessResult`); and VAD (`getVADProvider()`, in `packages/vad/src/client.ts`) as `InferenceProvider<'signal', VadMeasureInput, SignalSample>`. The embeddings client is not a provider surface: it is a memory index, and it stays one. Their `kind` lives only on the manifest now — there is no `convert`/`generate`/`decide`/`measure` method left to call, and no provider suite or e2e suite calls one. Every consumer reads `settle(provider.invoke(...))` (or `latest(...)` where the provider is `continuous` — VAD's per-frame reading), so a result's type follows from the modality the query asked for rather than from the provider: audio providers yield the decoded `AudioClip` (`encodeWav(clip)` in `./wav` builds the container a player wants — it was three copies before, one per TTS client, which is the shape of this consolidation), and a decider's outcome arrived through `findProviders({ writes: 'label' })` is `ModalityValue.label` = `unknown` — a structured record, not a string — so that caller narrows the value itself. A long-running invoke reports its stages on the `onProgress` of the call, never as stream items.
- **Resolution is a directory, not a switch**: a provider is registered once, where the app already owns the worker URLs (`packages/stage-ui/src/libs/inference/provider-registry.ts`), as a manifest plus a loader that returns the client. `findProviderManifests({ kind, reads, writes, shape, residency, determinism, statefulness, capabilities })` answers a capability question without naming a provider — that is how preload decides RWKV is preloadable on this device, from `requirements.webgpu` rather than a comment about its backend; `findProviders({ writes })` answers the same match resolved, with the iterator's value type narrowed by the query's literal modality (`findProviders({ writes: 'audio' })` → `InferenceProvider<'audio'>[]`, whose `invoke` yields `AudioClip`), which is the call a consumer that does not care which provider answers should make; `resolveProvider(id)` returns the `ProviderRuntime` for the call sites where the user genuinely chose one provider; `listProviderManifests()` is what a settings surface enumerates. Registration refuses a manifest from another contract minor and refuses a second provider claiming an id as a different kind, while a same-kind re-registration *replaces*, so a re-evaluated binding module (Vite HMR, a test importing the barrel twice) does not fail. The SDK caches nothing: the loader is the provider's own singleton, so lifetime stays with whoever owns the provider — and for the four providers their plugin ships as a factory (`moss`, `pocket-tts`, the vision tagger, background removal) that singleton now lives beside the registration in `provider-registry.ts`, so one registration means one worker.
- **The worker is hidden by the seam, and its handle has one owner.** `provider-host.ts` (`@proj-airi/inference-sdk/provider-host`) supplies both halves: `serveInferenceProvider(contract, ops)` inside the worker, and a client on the main thread — `createProviderContractClient({ createWorker, contract })` when the provider owns its worker, `bindProviderContractClient({ worker, contract })` when something else does. The rule is that **whoever holds the `Worker` handle decides spawn and termination**, because `worker.onerror` is the crash detector and `worker.terminate()` is the kill switch. `GpuWorkerHost` stays that owner for the nine hosted providers, and its `createRpc(worker)` is exactly where the bound client goes: one spawn, one crash detector, one restart policy — the host's. A bound client refuses `restart.attempts > 0`, since two respawn policies on one handle mean two workers and two copies of the model in VRAM. The nine hosted providers are converted one at a time; none is converted yet, so `GpuWorkerHost.createRpc` still returns the provider's hand-rolled Eventa context. **All fourteen providers now sit on `GpuWorkerHost`**: the four that were hostless — moss, pocket-tts, needle and vad — adopted it on 2026-12-06 with its GPU half deliberately unused (`allocate`/`runOnGpu` are adapter-opt-in calls, so nothing pretends to hold VRAM), which gives them spawn ownership, crash detection, restart backoff and one `terminate()`, and VAD keeps the executor slot and ledger token it had already wired by hand. TTL is disabled for all four (`inactivityTtlMs: null`): none has an "unload the weights, keep the worker" op, so an idle eviction would only buy a re-download. Only FlowMDM is served through the *seam*; the other thirteen still drive their own worker messages.

### Local TTS Reference (Kokoro)
- **Worker**: `plugins/inference-kokoro/src/kokoro/worker.ts`
- **Provider**: `plugins/inference-kokoro/src/kokoro/client.ts` — `getKokoroProvider()`: an `InferenceProvider<'audio', KokoroConvertInput>` (`activate` / `invoke`), owning the load queue, GPU coordinator and device-loss promotion. Model catalog: `models.ts`; voice catalog: `voices.ts`. The WAV container a player wants is the SDK's `encodeWav` (`./wav`), applied by whoever consumes the clip.
- **Provider page**: `packages/stage-pages/src/pages/settings/providers/speech/[providerId].vue` (one page for the category; the provider's own settings come from its `fields` in `plugins/provider-local/src/providers/kokoro-local/index.ts`)

### Local VLM Reference (Moondream2)
- **Worker**: `plugins/inference-transformers/src/moondream/worker.ts`
- **Provider**: `plugins/inference-transformers/src/moondream/client.ts` — `getMoondreamProvider()`: an `InferenceProvider<'text', MoondreamGenerateInput>` (`activate` / `invoke`), one closed catalog entry (`Xenova/moondream2`), and the answer arrives whole so the manifest's `shape` is `unary` while its `kind` stays `generate`. Worker lifecycle, priority queuing and the OOM breaker come from `createGpuWorkerHost`.
- **Provider store**: `packages/stage-ui/src/stores/providers/moondream/index.ts` — `createMoondreamChatProvider` implementing `ChatProvider` with `/chat/completions` interception.
- **Provider page**: `packages/stage-pages/src/pages/settings/providers/chat/[providerId].vue` (one page for the category; the provider's own settings come from its `fields` in `plugins/provider-local/src/providers/moondream-local/index.ts`)

### Local LLM Reference (Web-RWKV)
- **Worker**: `plugins/inference-web-rwkv/src/web-rwkv/worker.ts` — WebGPU RNN executor using `@cryscan/web-rwkv-wasm`.
- **Provider**: `plugins/inference-web-rwkv/src/web-rwkv/client.ts` — `getWebRwkvProvider()`: an `InferenceProvider<'text', WebRwkvGenerateRequest>` (`activate` / `invoke`) plus the salience probe as a provider extra (`stateDelta`), and owns the OPFS cache, VRAM estimates, load tokens and quantization resolution.
- **Provider store**: `packages/stage-ui/src/stores/providers/web-rwkv/index.ts` — `createWebRwkvChatProvider` with single-slot model caching and streaming chat loops.
- **Provider page**: `packages/stage-pages/src/pages/settings/providers/chat/[providerId].vue` (one page for the category; the provider's own settings come from its `fields` in `plugins/provider-local/src/providers/web-rwkv/index.ts`)
- **Domain skill**: [`.agents/skills/airi-rwkv-webgpu-engine/SKILL.md`](../.agents/skills/airi-rwkv-webgpu-engine/SKILL.md)
- **Quantization Architecture**: See [`docs/design-web-rwkv-quantization-architecture.md`](./design-web-rwkv-quantization-architecture.md). Always use `Session.from_prefab` for quantized models (Int8/NF4); `Session.from_reader` in-browser shader quantization corrupts weights.

---

## 7. Module System

AIRI's "modules" are feature domains stored in `packages/stage-ui/src/stores/modules/`. They come in two flavors:

### Card-Embedded Modules
These are serialized inside the AIRI card (`extensions.airi`) and travel with the character profile.

| Module | Store File | Config Location |
| :--- | :--- | :--- |
| **Consciousness (LLM)** | `packages/stage-ui/src/stores/modules/consciousness.ts` | `extensions.airi.modules.consciousness` (provider, model) |
| **Speech (TTS)** | `packages/stage-ui/src/stores/modules/speech.ts` | `extensions.airi.modules.speech` (provider, model, voice_id, pitch, rate, ssml, language) |
| **VRM** | (card editor only) | `extensions.airi.modules.vrm` (source: file/url) |
| **Live2D** | (card editor only) | `extensions.airi.modules.live2d` (source, expressions, model params, motion mappings) |
| **Artistry (Image Gen)** | `packages/stage-ui/src/stores/modules/artistry.ts` | `extensions.airi.artistry` (provider, model, prompt, spawnMode, autonomous) |
| **Generation** | (card editor only) | `extensions.airi.generation` (maxTokens, temperature, topP, contextWidth, compaction) |
| **Acting** | (card editor only) | `extensions.airi.acting` (modelExpressionPrompt, speechExpressionPrompt, idleAnimations) |
| **Heartbeats / Proactivity** | `packages/stage-ui/src/stores/proactivity.ts` (runtime) | `extensions.airi.heartbeats` (interval, prompt, schedule) |
| **Screen Watching** | `packages/stage-ui/src/stores/modules/screen-watcher.ts` (runtime) | `extensions.airi.screenWatching` (sourceId, interval, gatingMode, sentinel, interestTags; see `docs/design-attention-ecology-screen-watching.md`) |
| **Short-Term Memory** | `packages/stage-ui/src/stores/memory-short-term.ts` (runtime) | `extensions.airi.shortTermMemory` (windowSize, tokenBudgetPerDay) |

### Standalone Modules
These use `localStorage` for settings and are **not** serialized inside the AIRI card.

| Module | Store File | Settings Page | Settings Key |
| :--- | :--- | :--- | :--- |
| **Hearing (STT)** | `packages/stage-ui/src/stores/modules/hearing.ts` | `modules/hearing.vue` | `settings/hearing/*` |
| **Vision (VLM)** | `packages/stage-ui/src/stores/modules/vision.ts` | `modules/vision.vue` | `settings/vision/*` |
| **Discord** | `packages/stage-ui/src/stores/modules/discord.ts` | `modules/messaging-discord.vue` | `settings/discord/*` |
| **Twitter** | `packages/stage-ui/src/stores/modules/twitter.ts` | — | `settings/twitter/*` |
| **Live Session (Gemini)** | `packages/stage-ui/src/stores/modules/live-session.ts` | `notice/gemini.vue` | `settings/gemini/*` |
| **Artistry Autonomous** | `packages/stage-ui/src/stores/modules/artistry-autonomous.ts` | — | in-memory (director notes in IndexedDB) |
| **Gaming: Factorio** | `packages/stage-ui/src/stores/modules/gaming-factorio.ts` | — | `settings/factorio/*` |
| **System 1 (Jev / Laya)** | `packages/stage-ui/src/stores/modules/system-one.ts` | `modules/system-one.vue` | `settings/system-one/*` (fast non-autoregressive discrete decisions; see `docs/design-jev-integrations.md`) |

### Module Wiring Pattern
Each module typically follows:
1. A **Pinia store** in `stores/modules/` with `useLocalStorage`-backed settings (or IndexedDB via `storage`)
2. A **provider adapter** in the provider system (for LLM/TTS/STT/Vision modules)
3. A **settings page** in `packages/stage-pages/src/pages/settings/modules/`
4. For card-embedded modules: a slot in `extensions.airi.*` inside `AiriExtension`

---

## 8. Audio Pipeline

### TTS Flow (Output)
```
LLM output text → VoiceProfile (effects + UST transforms) → SpeechProvider.speech().fetch() → Worker inference → PCM → WAV → Playback
```

Implementation guides: [speech runtime](../.agents/skills/airi-speech-runtime/SKILL.md) owns intents, host lifetime, cancellation and playback ordering; [conversational pacing](../.agents/skills/airi-conversational-pacing/SKILL.md) owns filler policy, preparation and answer handoff.

### Thinking filler recovery

`libs/pacing/turn-pacing-coordinator.ts` keeps retry diagnostics (`cacheMissReason` / `cacheMissError`) separate from terminal `cutoffReason`; setting the latter on a recoverable miss prevents the playback bridge from admitting subsequent fillers. In `use-turn-pacing.ts`, coordinator cancellation callbacks stop bridge preparation/playback without recursively canceling the turn. `pacing-playback-bridge.ts` checks cancellation after cache lookup and decode, and persists fallback bytes only after successful decoding and duration validation. `maxFillerSynthesisBudgetMs` independently budgets uncached phrases, so saved `maxSynthesisBudgetMs` values only constrain dynamic asides. Keep the synthesis budget defaults and bounds aligned across `types/pacing.ts`, `types/card.schema.ts`, and the card editor.

### STT Flow (Input)
```
Microphone → VadDetector → AudioBuffer → STTProvider inference → text → chatOrchestrator.ingest
```

### Key Files
| Concept | Path |
| :--- | :--- |
| **Speech provider selection** | `packages/stage-ui/src/stores/modules/speech.ts` — active provider, model, voice, pitch, rate, SSML, language |
| **Hearing provider selection** | `packages/stage-ui/src/stores/modules/hearing.ts` — active provider, model, auto-send, detection mode (VAD/manual), device settings |
| **Speech runtime** | `packages/stage-ui/src/stores/speech-runtime.ts` — wraps `createSpeechPipelineRuntime()` |
| **Audio context / character speaking** | `packages/stage-ui/src/stores/audio.ts` — `audio-context` and `character-speaking` stores |
| **Audio input devices** | `packages/stage-ui/src/stores/settings/audio-device.ts` |
| **Voice profiles** | `settings/speech/voice-profiles` (localStorage) — `VoiceProfile[]` with effects (pitch, rate, volume, equalizer, ASMR, radio, robot, reverb, spatial) and UST (universal speech transformer) config |
| **UST processing** | Packaged within the provider fetch flow — strips asterisks, mutes narrative brackets, replaces tildes, strips emojis before text reaches TTS |
| **Audio Studio** | [`feat-audio-studio.md`](./feat-audio-studio.md) — full spec for the voice profile management UI |
| **Kokoro worker** | `plugins/inference-kokoro/src/kokoro/worker.ts` — reference local TTS implementation |
| **Kokoro client** | `plugins/inference-kokoro/src/kokoro/client.ts` — load queue, GPU coordinator, device-loss promotion, WAV encoding |
| **Whisper worker** | `plugins/inference-transformers/src/whisper/worker.ts` — reference local STT implementation |
| **Whisper adapter** | `plugins/inference-transformers/src/whisper/client.ts` |
| **Generic worker lifecycle** | `packages/worker-sdk/` — contract, serve shell, client, transports; see [`design-worker-management.md`](./design-worker-management.md) |
| **Audio Studio UST proposal** | [`proposal-higgs-audio-v3-tts-integration.md`](./proposal-higgs-audio-v3-tts-integration.md) |
| **MOSS-TTS-Nano proposal** | [`proposal-moss-tts-nano-provider-unified-webgpu.md`](./proposal-moss-tts-nano-provider-unified-webgpu.md) |
| **Conversational Pacing & Thinking Fillers proposal** | [`proposal-conversational-pacing-thinking-fillers.md`](./proposal-conversational-pacing-thinking-fillers.md) — dynamic audio thinking fillers, CoT cue interception, post-CoT text velocity |
| **GPT-SoVITS ONNX analysis** | [`analysis-gpt-sovits-onnx-webgpu-viability.md`](./analysis-gpt-sovits-onnx-webgpu-viability.md) — technical evaluation & ONNX WebGPU vetting checklist |
| **Text-to-Motion design** | [`design-text-to-motion.md`](./design-text-to-motion.md) (supercedes `proposal-text-to-vrma-system.md`) |
| **Audio pipelines (transcribe)** | `packages/audio-pipelines-transcribe/` — audio transcription pipeline implementations |
| **Audio pipelines (general)** | `packages/pipelines-audio/` — general audio pipeline utilities |
| **Model drivers** | `packages/model-driver-lipsync/` (lipsync) | `packages/model-driver-mediapipe/` (face/body tracking) |

---

## 9. Memory Systems

### Long-Term Memory (Text Journal)
- **Store**: `packages/stage-ui/src/stores/memory-text-journal.ts`
- **Repo**: `packages/stage-ui/src/database/repos/text-journal.repo.ts` — `local:memory/text-journal/{userId}`
- **Tool integration**: `apps/stage-tamagotchi/src/renderer/stores/tools/builtin/text-journal.ts` — exposes `create` and `search` actions to the LLM
- **Search index**: `packages/stage-ui/src/libs/search/layered-memory.ts` — `Transformers.js` / Orama / Voy, stored in separate `airi-search-index` IndexedDB

### Knowledge Graph (Entity Ledger)
- **Store**: `packages/stage-ui/src/stores/entity-ledger.ts`
- **Repo**: `packages/stage-ui/src/database/repos/entity-ledger.repo.ts` — `local:entity-ledger:{characterId}`
- **Priming Provider**: `packages/stage-ui/src/libs/search/ledger-priming.ts` — Turn knowledge extraction, System 1 zero-shot entity classification, candidate mention proposal
- **Core Lib**: `packages/stage-ui/src/libs/search/entity-ledger.ts` — in-memory normalized Maps (`entities`, `claims`, `sources`, `byAlias`, `byObjectPredicate`)
- **Inspector Modal**: `packages/stage-pages/src/pages/settings/modules/components/EntityDetailModal.vue` — cognitive audit trail, dialogue turn provenance, manual classification, noise deletion

### Short-Term Memory (Daily Summaries)
- **Store**: `packages/stage-ui/src/stores/memory-short-term.ts`
- **Repo**: `packages/stage-ui/src/database/repos/short-term-memory.repo.ts` — `local:memory/short-term/{userId}`
- **Settings**: `packages/stage-pages/src/pages/settings/modules/memory-short-term.vue`
- **Config**: `extensions.airi.shortTermMemory` — `windowSize` (default 3) and `tokenBudgetPerDay` (default 1000)
- **Rebuilding**: `rebuildFromHistory()` and `rebuildToday()` process daily buckets scoped to the character's `tokenBudgetPerDay`

### Lifetime Memory (Eternal Thread)
- **Store**: `packages/stage-ui/src/stores/memory-lifetime.ts`
- **Repo**: `packages/stage-ui/src/database/repos/lifetime-memory.repo.ts`
- **Provisioning session repo**: `packages/stage-ui/src/database/repos/provisioning-session.repo.ts`
- **Pipeline**:
  1. `collectSourceDocs()` aggregates data across three tiers: raw turn history (`chatSessionsRepo`), short-term memory blocks (`shortTermMemoryRepo`), long-term journal entries (`textJournalRepo`)
  2. Chunking processes documents in chunks defined by `contextLimitTokens` (~64K tokens default), extracting key facts using `ChunkArchiveJsonSchema`
  3. Base synthesis flattens facts and writes the first canonical profile via `buildBaseArchivePrompt` with `LifetimeArchiveJsonSchema`
  4. **Pass 1 (Dedupe & Core Framing)**: Compresses base content into bullet lists using `DistillPass1Schema`; desired bullet counts scaled dynamically by `ratio = targetTokens / 1000`
  5. **Pass 2 (Caveman Refinement)**: Final compaction to `targetTokens`, removing articles/pleasantries, pruning duplicates
- **Modals**: `packages/stage-pages/src/pages/settings/modules/components/LifetimeProvisioningModal.vue` | `LifetimeHistoryModal.vue`

### Echo Chips
- **Store**: `packages/stage-ui/src/stores/echo-chips.ts`
- **Repo**: `packages/stage-ui/src/database/repos/echo-chips.repo.ts` — `local:memory/echo-chips/{userId}`
- **Salience Gate (provenance)**: Echo-Chips now rides on a 0.1B RWKV-7 WebGPU state-vector salience sensor (Phase 4b provenance: L9–L11 Δh vote-2of3 @ 1.5× gave Recall 0.818 / Precision 0.90 / F1 0.857 / FPR 0.125). It marks high-intensity turns before the Echo-Chips batch is considered; the 0.1B model itself does **not** generate the tags (Phase 3 showed 0/14 structured output — capability ceiling on raw prompt completion).

### Director Notes

Implementation guide: [Director orchestration](../.agents/skills/airi-director-orchestration/SKILL.md) covers Studio Base/Layer ownership, actor manifestations and decision/note lifecycle.

- **Repo**: `packages/stage-ui/src/database/repos/director-notes.repo.ts` — `local:director/sessions/{sessionId}`
- **Autonomous execution**: `packages/stage-ui/src/stores/modules/artistry-autonomous.ts`

### Proactivity / Heartbeats
- **Store**: `packages/stage-ui/src/stores/proactivity.ts` — idle heartbeat loop, sensor compilation, registered tool resolution

---

## 10. Provider & Subsystems

| Concept | Path |
| :--- | :--- |
| **ACT Pipeline (Parser)** | `packages/stage-ui/src/composables/llm-marker-parser.ts` |
| **ACT Pipeline (Execution)** | `packages/stage-ui-three/src/composables/vrm/expression.ts` |
| **Artistry / ComfyUI** | `apps/stage-tamagotchi/src/main/services/airi/widgets/providers/comfyui.ts` |
| **Artistry Bridge** | `apps/stage-tamagotchi/src/main/services/airi/widgets/artistry-bridge.ts` |
| **Scene / Background Layer** | `packages/stage-ui/src/components/scenes/RendererStage.vue` (Layer; the four format scenes it draws in a window with no driver adapter are `RendererStageLegacy.vue` beside it) | `packages/stage-pages/src/pages/settings/scene/index.vue` (UI) |
| **Model Driver Contract (RFC 0002)** | `packages/stage-renderer-sdk/src/index.ts` — contract shapes plus the transport-free renderer adapter in `src/host/`; decisions in `DECISIONS-PHASE0.md`, `DECISIONS-PHASE1.md` and `DECISIONS-PHASE2.md` next to it |
| **Model Driver Host Core & Service** | `packages/stage-renderer-sdk/src/host/index.ts` (`@proj-airi/stage-renderer-sdk/host`) — registry, cue broker, live mounts, records/prompts, backup, and the transport-free host service; no DOM, no Electron. Decisions in `DECISIONS-PHASE1.md` and `DECISIONS-PHASE2.md` beside it |
| **Model Driver Host Resources (Electron main)** | `apps/stage-tamagotchi/src/main/services/model-drivers/index.ts` — binds windows, eventa transport and `{userData}/model-drivers/state.json` to the SDK's host service |
| **Model Driver IPC Contract** | `apps/stage-tamagotchi/src/shared/model-drivers-eventa.ts` — renderer↔main; re-exported from `shared/eventa.ts` |
| **Model Driver Renderer Adapter** | `packages/stage-renderer-sdk/src/host/adapter.ts` — per window: identity, mounts, cue channel, provider entries, and the per-driver storage namespaces composed from the window's primitives; written against `HostClient` (`host/client.ts`), no transport of its own (P1-D24, P1-D25) |
| **Model Driver Eventa Transport** | `apps/stage-tamagotchi/src/renderer/libs/model-drivers/eventa-client.ts` — the only place the adapter's `HostClient` is implemented over typed IPC |
| **Model Driver Loader Table** | `apps/stage-tamagotchi/src/renderer/libs/model-drivers/loaders.ts` — the only renderer-side place a driver package is imported; one kind-keyed table (`resolve(kind, specifier)`) covering five entry kinds (`provider`, `mount`, `panels`, `picker`, `import`); the interface it implements is `packages/stage-renderer-sdk/src/host/loaders.ts` |
| **Model Driver Mount Host** | `packages/stage-ui/src/components/scenes/MountHost.vue` — the host container for one mount: registry-issued id, readiness, contract props, the `LoadCue` sent on `ready-for-model`, and the four exposed queries. Decisions in `DECISIONS-PHASE2.md` |
| **Live2D Renderer Seam (driver-internal)** | `packages/model-driver-live2d/src/renderer/` — the one interface the driver manipulates a renderer through (P3-D36): `interface.ts` (`Live2DRenderer`: load, expression, motion, profile, gaze, caption, reset, capture, queries, pointer, visibility, pause, dispose, state, change feed), `create-renderer.ts` (builds one from an element plus `HostServices`; owns the storage reads, profile adoption, live settings/parameters/theme subscriptions and the one-shot thumbnail; takes no mount id and imports no window singleton), `cues.ts` (the only file that knows what a `CueEnvelope` is, translated onto those members). Cue control is `Live2DMount.vue` calling `applyCueEnvelope`; direct control is any driver code that owns an element calling the same members, with no registry, mount or manager involved. Its refusal vocabulary is executable in Node (`renderer/cues.test.ts`, a fake renderer). **Expressions are the driver's layer, not the library's** (P3-D39): `src/live2d/expression.ts` resolves a key against the model's own definitions (name → case → file basename → legacy emotion clusters), applies an `intensity` as a post-pass over what `expressionManager.update()` just wrote, and holds it for a `durationMs` that ends back at the profile's **resting** face; the library's manager is only the blend provider, and it is patched at that call because it is the one window after `saveParameters()` where a write is discarded by `loadParameters()` |
| **Live2D Authoring (driver-internal)** | `packages/model-driver-live2d/src/authoring/` — the byte half of L-HACK (P3-D37, P3-D38): `edits.ts` (staged atlas swaps per model, in memory — an edit is the pending half of an export, not a setting), `export.ts` (`exportPatchedArchive`: patches the stored zip at the path its settings file names, at the key the archive already stores; no re-encode, no invented entries), `blueprint.ts` (`readBlueprint`: the stored `model3.json` read out — declared files, expressions, motion groups, groups, hit areas, and which of them the archive does not carry; it writes nothing), `live.ts` (the driver's own index of the renderers it is drawing in this window, keyed by **surface** — a caller names a surface and mount identity is not stable, §8.2 — registered by `mount/Live2DMount.vue` and read only by driver UI). Its counterpart on the drawing side is `Live2DAuthoring` in `src/renderer/interface.ts` (`atlases`, `replaceAtlas`, `drawables` — atlas index, UV box, part, orders, blend, masks — `setDrawableHidden`, `parts`, `setPartHidden`, `parameters`), a second interface on the same object as `Live2DRenderer` so a cue layer cannot swap a texture and an editor cannot play a motion. Two levels matter when reading it: `internalModel.coreModel` is the Cubism **framework wrapper**, and `drawables`/`parts`/`parameters` live on `coreModel.getModel()` (`view.core()`), so reading the wrapper finds nothing. Pure maths (UV extent, blend bits, part subtree) is `src/live2d/geometry.ts`; the panel is `src/panels/Live2DHackPanel.vue` (drawables tree, atlases, forge, parameter deck, blueprint). The AI forge is deliberately absent — it needs AIRI's artistry, which a driver has no port for |
| **VRM Driver (driver package)** | `packages/model-driver-vrm/` — the second real stage driver, same seven-entry split as Live2D (`./manifest ./manager ./provider ./mount ./panels ./picker ./import ./locales`). Three/`@pixiv/three-vrm` per instance (`src/vrm/view.ts`: legacy load order — zero expression weights, unmapped-morph registration, `frustumCulled=false`, `VRMLookAtQuaternionProxy`, faceFront orient, collider-excluding Box3 metrics, head-anchored centre, `(height/3)/tan(20°)` framing at fov 40; blink 0.18 s on 1–6 s; spring-bone reset before the first update). The renderer seam mirrors P3-D36 (`src/renderer/`: `interface.ts` / `create-renderer.ts` / `cues.ts`, and `renderer/cues.test.ts` runs the whole refusal vocabulary in Node over a fake renderer); expressions hold `DEFAULT_EXPRESSION_HOLD_MS` 2000 at the cue layer (P3-D39), the rest face paints only while no transient emote is held, and a GAZE cue overrides pointer-follow until a reset. Storage: `model.{id}`(+`.bytes`, `.profile.{pid}`(+`.prompt`), `.vrma.{vid}`+`.bytes`), `settings.view` = `{maxFps,autoBlink,mouseTracking}` — the legacy ~38 window-global keys arrive **retained, never read** (P3-D25; `followSpeed` is dropped, not migrated). Probe is a pure GLB reader (`import-probe.ts`: `readGlbJsonChunk`/`inspectGlb` — VRM 0.x preset+name ∪ 1.0 preset+custom ∪ morph-target fallback, `clip#{i}` animation keys, collider-node meshes excluded); custom VRMAs import through the motion panel and republish the prompt with `regenerate`. The preview skip lives in `writePreviewIfNeeded` (the caller), not in `writeModelPreview` (P3-D21, same split as live2d). Panels: appearance/motion/render/prompt/capabilities (no inspection panel until the V-HACK authoring layer ports). Wiring: `shared/model-driver-specifiers.ts`, five `loaders.ts` rows, `locales.ts` merge, bundled record in `plugins/bundled.ts`, `externalizeDeps.exclude`, dev route `renderer/pages/devtools/model-driver-vrm.vue` |
| **MMD Driver (driver package)** | `packages/model-driver-mmd/` — the third real stage driver, same seven-entry split (`./manifest ./manager ./provider ./mount ./panels ./picker ./import ./locales`). Three/`three-stdlib` MMDLoader+MMDAnimationHelper per instance, Ammo physics through `ammojs-typed` (`mmd/ammo.ts`). The format facts the plan under-called: a PMX/PMD **archive is one model** (a zip is stored verbatim; loose files are re-packed with lowercased basenames because the loader resolves textures by basename), motions are separate VMD files (the 14 builtin VMDs stay app static assets — the motion panel imports files like VRM imports VRMAs), and MMDLoader prepends the blob model URL as texture base, so the URL modifier must run on `blob:` requests (only `data:` — embedded toon — passes through; NOTICE ported verbatim from `composables/mmd/loader.ts`). The render core decomposed into pure Node-tested modules (`mmd/paths|slots|expressions|camera-fit|gaze|blink|motion`) with `mmd/view.ts` the only Three-facing file; slot discovery is runtime (`capabilityDiscovery: 'runtime'`), the 14 logical slots and `MORPH_CANDIDATES`/`EMOTION_MORPHS` moved out of `stage-ui-mmd`. Storage: `model.{id}`(+`.bytes`, `.profile.{pid}`(+`.prompt`), `.motion.{mid}`(+`.bytes`); the record caches `morphs/resolvedSlots/gazeBones/materials/motions` so panels and prompts never need a live mount, and `MMDProfileBody` carries placement, `materialOpacity`, `expression`, `idleMotion`, `morphOverrides` — the legacy `settings/mmd/*` collision (two stores, one key) is recorded in `profile.ts`, and the ~38 window-global keys arrive retained, never read. `CAPTION` is **undeclared and refused** `unsupported-cue` (a PMX has no text surface); GAZE `poi` stays undeclared with hit areas; MOTION completion echoes only for a finished one-shot — a loop resolves `handled:false` with no echo. Wiring mirrors VRM exactly: specifiers, five loader rows, locales merge, bundled record, `externalizeDeps.exclude`, dev route `renderer/pages/devtools/model-driver-mmd.vue`. Suites run under the Node fallback runner (`packages/stage-renderer-sdk/scripts/run-suites.mjs`): 18 files, 210 assertions, with the import suite driving real JSZip in Node. See `packages/stage-renderer-sdk/notes/model-driver-migration.md` §MMD for the source map |
| **Spine Driver (driver package)** | `packages/model-driver-spine/` — the fourth real stage driver, same seven-entry split (`./manifest ./manager ./provider ./mount ./panels ./picker ./import ./locales`). `@esotericsoftware/spine-webgl` per instance with **three alias-installed versions** (4.0/4.1/4.2): the skeleton's own version string picks the runtime at load (`spine/runtime.ts` + `spine/version.ts`; every runtime is patched `GLTexture.DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = true`, and 4.2's numeric `Physics.update` argument is honoured only there). The format facts the plan under-called: **one ZIP carries N variants** (every folder-local skeleton+atlas pair is a named outfit — `setVariant` reloads, `setSkin` is one call, the profile picks both), a skeleton **is** the motion library (nothing to import beside the archive; loose skeleton+atlas+pages get re-packed **case-preserving** because atlas page lines match case-sensitively), and the `model0.json` sidecar's tactile vocabulary (`hit_areas`/`motions`) is **parsed and cached, never acted on** — the tactile engine stays deferred with `hitAreas: false`, same ruling as VRM/MMD. The legacy Downloader bug (rawDataUris treats `blob:null/<uuid>` as base64) ports with both halves: an in-memory path ∪ filename map patched onto `downloadText/downloadBinary` **before** canvas construction. The render core decomposed into pure Node-tested modules (`spine/layout|version|atlas|animations|model0|pose-fit`) with `spine/view.ts` the only runtime-facing file; the four-stage animation fuzzy chain, the skin fallback (`Normal → default → skins[0]`, resolved visually, never written back), PMA auto-detect from the atlas header block, and the virtual `model0` motion keys are view/record facts. Storage: `model.{id}`(+`.bytes`, `.profile.{pid}`(+`.body`, `.prompt`)), `settings.view` = `{maxFps, renderScale, mixDuration}`; the ~15 per-format window-global keys arrive retained, never read. `CAPTION` **and** `GAZE` are undeclared and refused `unsupported-cue` (a skeleton has no text surface and no eye-bone convention — the legacy head-pose anchored the speech bubble only); ACT's grammar hardened past the legacy split-on-equals: modifiers bind to the *preceding* action, unknown verbs swallow their modifiers, a token cannot leak prose. Wiring mirrors MMD exactly: specifiers, five loader rows, locales merge, bundled record, `externalizeDeps.exclude`, dev route `renderer/pages/devtools/model-driver-spine.vue`. Suites run under the Node fallback runner: 15 files, 160 assertions, the import suite driving real JSZip in Node. See `packages/stage-renderer-sdk/notes/model-driver-migration.md` §Spine for the source map |
| **Model Driver Pointer** | `packages/stage-renderer-sdk/src/host/core/pointer.ts` — the one conversion, per mount: a DOM event from `MountHost`'s listeners **or** the platform cursor a window reports through `usePlatformCursor` (`packages/stage-ui/src/libs/model-drivers/platform-cursor.ts`, called by `pages/index.vue` and `pages/actor.vue`; the OS cursor itself is polled in main). The event's `source` names the measurement, a renderer that steers by the cursor follows `PLATFORM` once it has one, a new subscriber is seeded with the current position, and a `leave` means "no pointer" for the element source (P2-D16, P3-D31) |
| **Model Driver Card Binding & Prompt** | `packages/stage-ui/src/libs/model-drivers/binding.ts` (the card read/write/clear seam; never writes the frozen `modules.displayModelId`), `prompt.ts` (assembly reads the store only; activation reconciliation; arbitration returns the pair for the card), `packages/stage-renderer-sdk/src/host/core/{binding,prompt-service}.ts` (the pure table and the reconciliation machine) |
| **Model Driver Migration Service** | `packages/stage-ui/src/libs/model-drivers/migration.ts` — ports-only runner: storage gate, character-bound-first queue, one model per pass, resume by driver provenance, park-on-failure, partial terminal. Kept as infrastructure: all four drivers currently declare `migration: false` and implement neither `migrate` nor `restoreLegacy` (redesign v23), so a run answers `unsupported` per model |
| **Model Driver Host Surfaces** | `packages/stage-ui/src/components/scenarios/settings/model-drivers/` — panel frame, driver picker frame, `DriverModelDialog.vue` (the host binding dialog: lists enabled drivers, offers the driver's picker **or** AIRI's own list, writes `extensions.airi.avatar`), AIRI picker, unavailable-model view, migration screen, prompt arbitration dialog, and `ModelImportPanel.vue` (the host import dialog, which calls each driver's `import` entry); plus `packages/stage-ui/src/components/scenes/MountHost.vue`, the only element that renders a driver mount. Placed today: `RendererStage.vue` is driver-only in any window with an adapter (a bound card's `MountHost`, or `UnavailableModelView` for every other card) and does **not** touch prompts at all (reconciliation and arbitration belong to the chat interface; the stage only renders), Settings → Model and the stage's unavailable view open `DriverModelDialog`, and `AiriModelPicker` is the dialog's fallback source (chosen when the driver reports `noPicker`). Still unplaced: `MigrationScreen` (P2-D18, P3-D18, P3-D22, P3-D26) and `PromptArbitrationDialog` (the stage no longer mounts it; it is waiting on the chat surface). Their keys: host surfaces `settings.pages.models.model-drivers.*`, the stage overlay `stage.model-drivers.prompt-arbitration.*`; a driver's own records ship in its package (`packages/model-driver-live2d/src/locales/`, `./locales`, keys `model-drivers.live2d.*`) and the app merges them in `apps/stage-tamagotchi/src/renderer/libs/model-drivers/locales.ts` + `renderer/modules/i18n.ts`; `libs/model-drivers/reason.ts` maps every `UnavailableModelReason` to its key |
| **Model Driver Host Provision** | `packages/stage-ui/src/libs/model-drivers/host.ts` (`provideModelDriverHost`/`useModelDriverHost`, the injection key every host surface reads — the adapter **and** the window's `HostPromptService`), `prompt.ts`'s `bindCardModel` (bind + snapshot reconciliation in one write, §5.4) and `avatar-state.ts` (`useCardAvatarState`: `resolveAvatarState` over `hostState`'s driver status plus the refusal a mount reported; no row pull before mounting — the list is AIRI's inventory, P3-D34). The app entry (`apps/stage-tamagotchi/src/renderer/App.vue`) starts the adapter after first paint and provides both; a window without one answers `driver-missing` |
| **Model Driver Speech Frames** | `packages/stage-renderer-sdk/src/host/speech.ts` — observation-only latest-wins bus; the Stage-Mate sidecar relay is the single main crossing. Guard: `src/host/transport.test.ts` |
| **Model Driver Architecture Guards** | `scripts/assert-model-driver-guards.mjs` + `scripts/architecture-guards/legacy-patterns.json` (the single exempt patterns file; allowlist generated at Phase 2 start and shrinks only) |
| **VRM Architecture Spike** | `apps/stage-tamagotchi/src/renderer/pages/devtools/model-driver-vrm-spike.vue` + `packages/stage-renderer-sdk/VRM-SPIKE.md` — gates Phase 3; deleted in Phase 6 |
| **Shared Background Window** | `apps/stage-tamagotchi/src/main/windows/background/` (+ `src/renderer/background.html`, `background.main.ts`); lifecycle/quit policy in `background/policy.ts` |
| **Main-bundle DOM-free Assertion** | `scripts/assert-main-dom-free.mjs` — CI: fails if a renderer runtime module is reachable from the main entry, and if a driver manager module (`src/driver/manager.ts`, plus the SDK's `testing/stub-driver.ts`) imports a renderer-only package. Its OK line reports both counts, because a file set that silently matches nothing passes for the wrong reason |
| **Background Picker Dialog** | `packages/stage-ui/src/components/scenarios/dialogs/stage-background-picker/StageBackgroundPicker.vue` |
| **Image Journal Store** | `packages/stage-ui/src/stores/background.ts` |
| **Stage Style / Gallery** | `packages/stage-pages/src/pages/settings/scene/index.vue` |
| **Model Position / Lights** | `packages/stage-ui/src/components/scenarios/settings/model-settings/vrm.vue` (legacy VRM path only — a driver-bound card's settings are the driver's panels, P3-D25) |
| **Model Driver Live Values** | `packages/stage-renderer-sdk/src/host/shared-value.ts` — `HostServices.sharedValue` and the `airi:model-driver:{driverId}:shared` channel. In-memory values, versioned per key, carried to every window, never persisted; the durable record is `HostServices.storage`. The whole lifecycle (write, delivery, version comparison, removal, commit, late joiners, disposal, failures) is `packages/stage-renderer-sdk/SHARED-VALUES.md` (P3-D27, P3-D28) |
| **Model Motion Policy** | `packages/model-driver-live2d/src/motion.ts` — per model (`settings.model.{modelId}.motion`): idle *rotate* vs *hold*, the rotation pool and its order, and whether a motion's own audio plays. Honoured at the library's one idle request (`src/live2d/pipeline.ts` patches `startRandomMotion`) and at motion start (`src/live2d/view.ts` patches `getSoundFile`); a settings or preview window stays silent (`isMotionAudioAudible`, from `HostRuntimeInfo.windowKind`). Panel: `src/panels/Live2DMotionPanel.vue` (P3-D40) |
| **Live2D Prompt Authoring** | `packages/model-driver-live2d/src/prompt.ts` — generation from the catalogue, `inspectAuthoredPrompt` (the pair that would publish, and the names it would drop), `saveAuthoredPrompt`, and the per model+profile publication. Panel: `src/panels/Live2DPromptPanel.vue` — catalogue palette inserts at the caret, published pair shown while typing (P3-D41) |
| **Settings Sidebar** | The settings layout (`packages/stage-layouts/src/layouts/settings.vue`) resolves its `<aside>` from `route.meta.sidebar`: absent → the app-wide navigation (`SettingsMasterDetail/SettingsSidebarNav.vue`); an id → the sidebar injected under it (`SettingsMasterDetail/settings-sidebar.ts` — `registerSettingsSidebar`/`resolveSettingsSidebar`, `model-panels` registered by this package); `none`/`false` → no aside, content full width. Settings → Model is `sidebar: model-panels`, and its sidebar draws the driver's panels the page published in `packages/stage-ui/src/libs/settings-sidebar.ts` (items, active id, `select`), falling back to the app-wide nav until then. Below `lg` there is no aside, so the page keeps `DriverPanelHost`'s own selector (P3-D42) |
| **Model Settings Slot** | `packages/stage-ui/src/components/scenarios/settings/model-settings/index.vue` — one surface for every window: `DriverPanelHost` (the driver's own panels, its settings UI) + `MountHost` as the preview in a window with a driver adapter, and a card with no binding (or a window with **no** host at all — web/pocket production roots) gets `UnavailableModelView`. The legacy per-format panel, the legacy scenes and the HACK inspectors are **detached** (redesign v24): `ModelSettingsLegacyPreview.vue`/`ModelSettingsLegacyControls.vue`/`live2d.vue`/`vrm.vue`/`spine.vue`/`mmd.vue`/`ModelCustomizer.vue`/`LHackerPanel.vue`/`HackerPanel.vue` survive only as the frozen island cluster inside this directory — self-contained, no live importer, re-exported by no barrel (`model-settings/index.ts` says so). The Live2D renderer's own knobs live in the driver (`packages/model-driver-live2d/src/settings.ts`: `settings.view`, `settings.model.{modelId}.parameters`), honoured by `src/live2d/pipeline.ts` (blink, gaze, parameter overrides at the motion seam) and `src/live2d/view.ts` (frame cap, shadow), published as **live values** (`HostServices.sharedValue`) while a control moves and committed to `HostServices.storage` when the interaction ends — on the appearance panel that is an explicit Save over a draft (P3-D29), on the render and parameters panels it is the end of the drag. Decisions: `DECISIONS-PHASE3.md` P3-D25, P3-D26, P3-D27, P3-D28, P3-D29 |
| **Control Island State** | `packages/stage-ui/src/stores/settings/controls-island.ts` (Shared) | `apps/stage-tamagotchi/src/renderer/stores/controls-island.ts` (Renderer) |
| **VRM Animations** | `packages/stage-ui-three/src/assets/vrm/animations/index.ts` (Assets; frozen island — redesign v24 detached every host importer; the driver's own VRMA catalogue is `model.{id}.vrma.*` in `packages/model-driver-vrm/src/storage.ts`) | `packages/stage-ui-three/src/stores/model-store.ts` (State; frozen) |
| **Custom VRM Animations** | `packages/stage-ui-three/src/stores/custom-vrm-animations.ts` |
| **Spine Store** | `packages/stage-ui-spine/src/stores/spine.ts` — model loading, animation state |
| **MMD Store** | `packages/stage-ui-mmd/src/stores/mmd.ts` — model loading, animation state |
| **Character Artistry DNA** | `packages/stage-ui/src/constants/prompts/character-defaults.ts` |
| **STT / Microphone** | `apps/stage-tamagotchi/src/renderer/pages/index.vue` (Tamagotchi) | `apps/stage-web/src/pages/index.vue` (Web) |
| **Gemini Live (Bidi WebSocket)** | `packages/stage-ui/src/stores/modules/live-session.ts` |
| **LLM Meta-Tools** | `apps/stage-tamagotchi/src/renderer/stores/tools/builtin/` |
| **Multi-Step Tool Gating** | `packages/stage-ui/src/stores/llm.ts` — `maxSteps: 10` |

### System Prompt Builder

The "system prompt builder" is the composition layer that templates all the moving parts — character card fields, acting prompts, artistry instructions, memory context, and runtime overlays (like dating sim storyline guidance) — into a single system prompt at runtime.

| Concept | Path |
| :--- | :--- |
| **Core builder** | `packages/stage-ui/src/stores/modules/airi-card.ts` — `buildSystemPrompt()` (line 1170). Composes: `card.systemPrompt` + nickname + description + personality + scenario + greetings + acting prompts + artistry widget instruction + dating sim storyline (if active). Exported as computed `systemPrompt` on the store. |
| **Session enrichment** | `packages/stage-ui/src/stores/chat/session-store.ts` — `refreshActiveSystemMessage()` (line 745). Takes the base system prompt and further injects memory context (short-term summaries, lifetime memory), environmental awareness, and context awareness. Manages persona blocks (head + tail) to prevent prompt pollution across sessions. |
| **Short-term memory injection** | `packages/stage-ui/src/stores/chat/session-store.ts` — `buildShortTermMemoryContext()` (line 199). Slices daily summaries by `windowSize` and appends as hidden context. |
| **Dating sim hooks** | `packages/stage-ui/src/stores/modules/airi-card.ts` — `buildSystemPrompt()` checks `datingSimStore.enabled` and `activeStoryline`, then injects: storyline premise, character appearances for the story, scene/setting. Disables the default `card.scenario` when dating sim is active. |
| **Producer composables** | `packages/stage-ui/src/composables/use-producer.ts` — composes system prompts for interactive roleplay scenarios. |
| **Artistry autonomous** | `packages/stage-ui/src/stores/modules/artistry-autonomous.ts` — composes system prompts for visual interest grading. |
| **Memory lifetime** | `packages/stage-ui/src/stores/memory-lifetime.ts` — composes system prompts for the lifetime memory synthesis pipeline. |
| **Live session** | `packages/stage-ui/src/stores/modules/live-session.ts` — injects `systemPrompt` into Gemini Live WebSocket context. |

### Dating Sim Provider

A game layer on top of the Actor Stage with deep Live2D integration. Implements Amagami-inspired mechanics (intimacy, tension, action points, time-of-day) with branching choices, storyline presets, and mood-driven character reactions.

| Concept | Path |
| :--- | :--- |
| **Store** | `packages/stage-ui/src/stores/dating-sim.ts` — game state, variables, choices, settings, mood computation |
| **Overlay UI** | `packages/stage-ui/src/components/scenes/DatingSimOverlay.vue` — renders choices, subtitles, game HUD on stage |
| **Story Selector** | `packages/stage-ui/src/components/scenes/StorySelectorModal.vue` — curated storyline presets picker |
| **Storyline presets** | `packages/stage-ui/src/constants/dating-sim/storylines.ts` — preset definitions |
| **Settings page** | `packages/stage-pages/src/pages/settings/dating-sim.vue` |
| **Renderer Stage integration** | `packages/stage-ui/src/components/scenes/RendererStage.vue` — branches the render on **whether this window has a driver adapter**: with one, a card's `extensions.airi.avatar` renders a `MountHost` (or `UnavailableModelView`) and there is no legacy branch; without one (web/Pocket), it mounts `packages/stage-ui/src/components/scenes/RendererStageLegacy.vue`, the four-format scene renderer and the only renderer such a window will ever have. The dating-sim DSL listeners (motion triggers, expression changes, costume swaps) live in that child, so a driver window writes no legacy renderer state (P3-D18, P3-D26) |
| **Control Strip integration** | `packages/stage-ui/src/components/scenarios/layout/ControlStrip.vue` — adjusts stage size when dating sim is on/off |

**Key types:** `GamePhase` (`'idle' | 'conversation' | 'map' | 'action'`), `MoodState` (`'low' | 'normal' | 'high' | 'max'`), `Choice`

**Settings (localStorage):** `airi:dating-sim:game-mode` (`open_ended`/`goal_driven`), `airi:dating-sim:max-score`, `airi:dating-sim:max-turns-temp`, `airi:dating-sim:scenery-route`, `airi:dating-sim:show-choice-weights`, `airi:producer:context-depth`

---

## 11. Discord Integration

| Concept | Path |
| :--- | :--- |
| **Service (main process)** | `apps/stage-tamagotchi/src/main/services/airi/discord/index.ts` |
| **Slash command definitions** | `packages/stage-ui/src/stores/modules/discord.ts` (`COMMANDS_VERSION` — currently `11`; bump on command-shape change to force re-registration) |
| **Settings store** | `packages/stage-ui/src/stores/modules/discord.ts` |
| **Settings page** | `packages/stage-pages/src/pages/settings/modules/messaging-discord.vue` |
| **Vision plumbing** | Intercepts Discord attachments → `chatOrchestrator.ingest` as base64 |
| **Tool call availability** | Discord messages flow through the same `performSend` pipeline as desktop inputs. Tools are NOT passed explicitly by the Discord store, but `chat.ts:297` falls through to `toolsResolver.value` (set to `builtinTools` at `index.vue:728`). All built-in tools (text journal, widgets, stickers, MCP, dating sim) are available from Discord. The only exception is VLM turns (image attachments) — tools are stripped for all sources, not just Discord. |
| **Full spec** | [`feat-discord-revamp.md`](./feat-discord-revamp.md) |
| **Architecture doc** | [`design-discord-bot-integration.md`](./design-discord-bot-integration.md) |

---

## 12. MCP Architecture

| Concept | Path |
| :--- | :--- |
| **Config file** | `%AppData%/airi/mcp.json` (Electron `userData`) |
| **Electron service manager** | `apps/stage-tamagotchi/src/main/services/airi/mcp-servers/index.ts` — stdio connection, lifecycle, tool listing/delegation |
| **IPC Eventa contracts** | `electronMcpListTools`, `electronMcpCallTool` in `apps/stage-tamagotchi/src/shared/eventa.ts` |
| **Renderer bridge** | `packages/stage-ui/src/stores/mcp-tool-bridge.ts` — exposes `listTools()`, `callTool()`, `getRuntimeStatus()` cross-window via `window.__AIRI_MCP_BRIDGE__` |
| **Builtin meta-tools** | `apps/stage-tamagotchi/src/renderer/stores/tools/builtin/mcp.ts` — `mcp_list_tools`, `mcp_call_tool` |
| **Settings** | `packages/stage-ui/src/stores/mcp.ts` — server command, args, connected state |
| **Google Search Grounding (Gemini)** | `packages/stage-ui/src/stores/modules/live-session.ts` — conditioned on `isGroundingEnabled` |

---

## 13. BroadcastChannels

Cross-window communication relies on named `BroadcastChannel` instances. This is the **canonical registry** — the source of truth is the code (`grep -r "BroadcastChannel" packages apps`), not this table; keep both in sync when adding a channel.

> ⚠️ **Two API styles coexist.** Most channels use VueUse `useBroadcastChannel({ name })`; three use the raw `new BroadcastChannel(...)` constructor (`airi::beat-sync`, `dating-sim-sync`, and the SDK's `airi:model-driver:{driverId}:shared`). **Naming is inconsistent** — three conventions are in use: `airi-kebab`, `airi:snake`, and the odd `airi::beat-sync` (double colon). Match the exact existing string when adding a sender or receiver; do not "normalize."
>
> **Ownership rules** (no `pinia-plugin-synced` in this fork): single persistence owner per namespace (`isMainWindow()` leader writes, secondaries `hydrateFromStorage()` + live deltas), follower-only secondaries, watchers never re-emit snapshots. Full SOPs in `airi-broadcast-channels` §2.5–2.7.

| Channel Name | Publisher / Domain | Purpose |
| :--- | :--- | :--- |
| `airi-chat-input-bridge` | chat orchestrator | Ingestion pipeline — secondary windows post input to main window |
| `airi-chat-stream` (`CHAT_STREAM_CHANNEL_NAME`) | `stores/chat/session-store.ts` (constant) | Streaming LLM deltas + journal refresh events across windows |
| `airi-chat-present` | `scenes/ControlStripHost.vue` | Chat presence/active-state relay |
| `airi-caption-overlay` | caption window | Caption text relay to the overlay window |
| `airi:cards-sync` | `modules/airi-card.ts` | AIRI card modifications across windows |
| `airi:background-sync` | `stores/background.ts` | Background image changes |
| `airi:display-models-sync` | `stores/display-models.ts` | Display model import/deletion |
| `airi:director-notes-sync` | director-notes system | Director note creation/archival (see §16) |
| `airi:short-term-memory-sync` | `stores/memory-short-term.ts` | Short-term memory block updates |
| `airi:lifetime-memory-sync` | `stores/memory-lifetime.ts` | Lifetime memory artifact changes |
| `airi-stores-live2d` | `stage-ui-three/src/stores/model-store.ts` | **Three.js / VRM** model-store sync (misleading name — it is VRM, not Live2D) |
| `airi-stores-stage-ui-live2d` | `stage-ui-live2d/src/stores/live2d.ts` | **Live2D** model-store sync (view updates, emotion/motion triggers) |
| `airi:model-driver:{driverId}:shared` | `stage-renderer-sdk/src/host/shared-value.ts` | **(raw `new BroadcastChannel`, one per driver per window)** RFC 0002 live values: `{v, kind, key, value, version, writer}`, carrying the value with a version per key (wall time, advanced past everything seen) and a writer-id tie-break, applied only when newer, never persisted (P3-D27) |
| `airi-stores-stage-ui-spine` | `stage-ui-spine/src/stores/spine.ts` | **Spine** model animation-state sync |
| `airi-stores-stage-ui-mmd` | `stage-ui-mmd/src/stores/mmd.ts` | **MMD/PMX** model animation-state sync |
| `airi-stage-model-ready` | `renderer/pages/actor.vue` | Model-loaded handshake so secondary windows know the stage model is ready |
| `airi-speaking-state` | `scenes/ControlStripHost.vue` | Character-speaking on/off relay for view sync |
| `airi:stage-capture` | `composables/use-stage-capture.ts` | Stage selfie request; posted by `layout/ControlStrip.vue` (selfie button), `settings/airi-card/CardListItem.vue` (avatar snapshot) and `stores/modules/discord.ts` (selfie replies); the stage answers with an Electron window screenshot, a model canvas composited over the background, or a model-only frame, and stores it as a `selfie` background |
| `airi:stage-selfie-viewfinder` | `renderer/pages/actor.vue` | Selfie camera viewfinder overlay toggle (WYSIWYG selfie feature) |
| `airi-intrusion-staging` | `stores/chat/intrusion-staging.ts` | Staged chat "intrusion"/proactive-message relay across windows |
| `airi:context-bridge-dedupe` | `stores/mods/api/context-bridge.ts` | Dedupes context-bridge messages across windows |
| `airi:store-reload` | `stores/sync-engine.ts` | Signals windows to reload in-memory store state after a sync/import |
| `airi:artistry-processing-state` | `modules/artistry-autonomous.ts` | Artistry generation in-progress state relay |
| `airi-theme-sync` | `packages/ui/src/composables/use-theme.ts` | Theme/hue changes across windows |
| `airi-control-strip-actions` | `renderer/pages/customizer.vue` | Control-strip customizer action bus |
| `airi:custom-vrma-sync` | `stage-ui-three/src/stores/custom-vrm-animations.ts` | Custom VRMA animation import/deletion sync |
| `airi::beat-sync` | `stage-shared/src/beat-sync/eventa.ts` | **(raw `new BroadcastChannel`, note `::`)** Audio beat detection & lip-sync amplitude relay across processes/windows |
| `dating-sim-sync` | `stores/dating-sim.ts` | **(raw `new BroadcastChannel`)** Dating-sim game-state sync across windows; a dedicated `live2d-dsl-bridge` channel relays DSL motion commands |
| `airi:inference:web-llm` | `plugins/inference-web-llm/src/web-llm/channel.ts` | Single-owner WebLLM coordinator (leader election over BroadcastChannel, preventing multi-window VRAM duplication) |
| `airi:nan0:state-sync` | `stage-ui/src/stores/modules/nan0.ts` | Single-owner Nan0 cognition state sync (Main Stage Window leader broadcasts emotional vectors, reflex badges, and executive decisions to secondary windows like Chatbox) |

---


## 14. Key Directories

| Directory | Role |
| :--- | :--- |
| `packages/stage-ui` | Core business logic, components, Pinia stores, database layer |
| `packages/inference-sdk` | The host, not the providers: wire contract, provider contract (taxonomy + manifest + the four runtime interfaces), GPU gate, VRAM ledger, worker residency host, cache utilities. Every provider client lives with its provider in `plugins/inference-*` |
| `packages/worker-sdk` | Generic worker lifecycle: contract, serve shell, client, prime handshake, faults, restart, liveness, pluggable transports |
| `plugins/inference-transformers` | Provider workers on `@huggingface/transformers`: whisper, vad, blip, moondream, attention-guard, background-removal, embeddings (+ the embeddings client that spawns its own worker) |
| `plugins/inference-onnxruntime` | Provider workers on `onnxruntime-web`: laya, moss, pocket-tts, flowmdm (motion diffusion, the first provider on `@proj-airi/worker-sdk`) |
| `plugins/inference-kokoro` · `plugins/inference-web-llm` · `plugins/inference-web-rwkv` · `plugins/inference-needle` | One provider each, one framework dependency each |
| `packages/stage-ui/src/stores/modules/` | All feature modules (consciousness, speech, hearing, vision, discord, artistry, etc.) |
| `packages/stage-ui/src/stores/chat/` | Chat-specific stores (session, stream, context, orchestrator) & decomposed pure helpers (error-formatter, tool-bridge, intrusions, grounding-assembler) |
| `packages/stage-ui/src/stores/providers/` | Provider adapter helpers and converters |
| `packages/stage-ui/src/database/` | `storage.ts` + `repos/` (persistence layer) |
| `packages/stage-ui/src/libs/inference/` | The app's binding to the SDK: `runtime.ts` (worker URLs + status sink + `NativeAI` cache) and a barrel that re-exports `@proj-airi/inference-sdk` |
| `packages/stage-ui/src/libs/search/` | Semantic search index (`layered-memory.ts`) |
| `packages/vad` | Voice-activity detection: `BaseVAD`/`VADEvents` types, the `createVADStates` microphone graph, the `VAD` segmentation policy over the Silero `InferenceProvider<'signal'>` client (`src/client.ts`, one reading per frame), and the AudioWorklet (`@proj-airi/vad/process.worklet`) |
| `packages/stage-ui/src/` (no `workers/`) | `src/workers/` is **gone**: VAD moved to `packages/vad`, the Kokoro model/voice catalog to `plugins/inference-kokoro/src/kokoro/`, and every worker entry lives in `plugins/inference-*` |
| `packages/stage-ui/src/composables/` | Business-oriented Vue composables |
| `packages/stage-ui/src/components/scenarios/` | Scenario-specific UI components |
| `packages/stage-ui-three` | Three.js 3D rendering, VRM |
| `packages/stage-ui-live2d` | Live2D rendering |
| `packages/stage-ui-spine` | Spine rendering |
| `packages/stage-ui-mmd` | MMD/PMX rendering (MikuMikuDance) |
| `packages/stage-ui-three-performance-runtime` | Performance runtime for three.js |
| `packages/stage-pages` | Shared settings pages, card editor, module pages |
| `packages/stage-shared` | Constants (`emotions.ts`, `events.ts`), utilities (`text.ts` — `healMozibake`) |
| `packages/stage-layouts` | Layout components shared across apps |
| `packages/ui` | Primitive components built on reka-ui |
| `packages/i18n` | Central translations (YAML managed via `scripts/yaml-manager.js`) |
| `packages/audio-pipelines-transcribe/` | Audio transcription pipelines |
| `packages/model-driver-lipsync/` | Lipsync driver for model expressions |
| `packages/model-driver-mediapipe/` | MediaPipe driver for face/body tracking |
| `packages/plugin-protocol/` | Canonical plugin grammar: `airi_plugin_manifest.json` schema + announce shape (§4.1 of `docs/design-plugin-architecture.md`) — types only, no execution |
| `packages/plugin-sdk/` | The plugin platform core (§5): registry/policy/hooks/host/bridge-hub (§9: announce, late-join, delivery gating, §9.3 backoff) plus runtime entries — `./plugin-host` (agnostic), `./plugin-host/node`, `./plugin-host/web`, `./types` |
| `apps/stage-tamagotchi/src/renderer/libs/plugin-host/` | The paired renderer platform instance (handover P1/P2/P3): `index.ts` boots the platform over `createBundledSource` (P4 moved the bundled vocabulary into plugin-sdk core — there is no app-local `bundled.ts` anymore); `relay.ts` mirrors canonical disk records through the same platform (serve-source, enablement copy, staleness-retaining list) |
| `packages/server-runtime/` | Server runtime (powers services/ and plugins/). Hub seams for platform layers: `AppOptions.connections.onOpen` hands every peer a dispatch-only `HubPeerConn` (message/auth/close observation — never interception), and `routing.middleware` is consulted on the default relay path. `Server.getPort()` surfaces an ephemeral (`port: 0`) bind after `start()` (handover P3, for live-hub suites) |
| `apps/stage-tamagotchi/src/main/services/airi/plugins/bridge.ts` | The 6121 bridge adapter (§9, §10.4): translates `module:announce`/`plugin:sdk` wire events into platform frames and enforces the platform's delivery verdict via a late-bound routing middleware. Announcements WITHOUT a contract `manifest` stay transport-only — legacy companions (pocket, vscode, stage-mate) are invisible to the platform and their relay is byte-for-byte unchanged |
| `apps/stage-tamagotchi/src/main/services/airi/channel-server/index.ts` | Channel server owner (token + port 6121): exposes `onPeerConnection()` / `addRoutingMiddleware()` as late-bound arrays so `setupPluginHost` can ride the hub without owning auth (§9.1) |
| `apps/stage-tamagotchi/src/main/services/airi/plugins/relay.ts` + `scheme-resolve.ts` + `scheme.ts` | Canonical-side relay projection (`toRelayEntries`, `relayRoots`), the Electron-free `airi-plugin://` allowlist resolver (all §5.5 rules, unit-proven), and the thin `protocol` registration/handler glue around it |
| `packages/inference-sdk/src/provider-plugin-bridge.ts` | The §6.3 bridge-provider destination (handover P3): `providers.v1.*` RPC over a `SessionView` (`createBridgeProviderRpc` — reserved `{v,callId,op}` envelope, timeout that also cancels, close drains) and `installBridgeProviders` (validates the contribution, refuses functions, installs registry-owned remote entries with D3 per-call config). The wire vocabulary lives HERE, not in plugin-sdk (§6.3: the bridge is destination-agnostic) |
| `packages/inference-sdk/src/provider-sdk-hook.ts` | The `providers` destination hook (handover P5, `./provider-sdk-hook`): in-process api-pin + owned install, bridge install behind the live-attempt guard, disable closes the RPC and withdraws by address, collisions reported. Structurally an `SdkHook` while importing NOTHING from plugin-sdk — hosts register it, the contract is checked at their call site. One hook, both platforms (tamagotchi renderer, stage-web served lane) |
| `packages/stage-renderer-sdk/src/host/drivers-sdk-hook.ts` | The `model-drivers` destination hook (handover P4, exported via `./host`): extracts the §7.1 pair `{ manifest, createManager }` from a handed-off namespace, asserts §8.2 (plugin id === driver id), buffers per-address contributions BEFORE the one-shot `registry.load`, and turns them into `DriverTableEntry` rows whose loaders read the LIVE cells (so §10.6 reload reaches `createManagerFor`). Disable mirrors into the derived flag; `reconcile(isAddressEnabled)` is the D2 hydration; the bridge direction is deliberately absent (§7.1). Imports nothing from plugin-sdk (structural `SdkHook`) |
| `packages/stage-renderer-sdk/src/host/driver-conformance.ts` | The §10.1 driver conformance kit (`./driver-conformance`): framework-free battery over `install → load → withdraw` mirroring platform call order; fixtures via `driverKitManifest`/`driverKitNamespace`. First-party lane is `driver-conformance.test.ts`; two sabotage lanes prove it bites |
| `apps/stage-tamagotchi/src/main/services/airi/plugins/bundled.ts` | Main's bundled plugin records (P4): imports `@proj-airi/model-driver-live2d/airi_plugin_manifest.json` directly — the driver package is the single truth for its plugin identity (§8.2) — and hands `setupPluginHost` the source plus the hook key |
| `packages/server-sdk/` | Server SDK — `ClientOptions.manifest` (handover P3) rides inside `module:announce`'s `data.manifest`; a client without one is a legacy peer (§10.4 fork) |
| `packages/server-shared/` | Shared server types |
| `packages/stream-kit/` | Streaming utilities |
| `packages/electron-eventa/` | Electron Eventa bindings |
| `packages/font-*` | Font packages (allseto, departure-mono, xiaolai) |
| `apps/stage-tamagotchi` | Electron app (main + renderer). Desktop stage: fully self-contained in-process runtime. |
| `apps/stage-web` | Web app (hosted at `/airi/web-stage/` on GitHub Pages via `.github/workflows/deploy-frontends.yml`; build with `pnpm run build:web:pages`). Web stage: relies on `apps/server` as its backend service. `src/libs/plugin-host.ts` (P5) boots the served plugin platform from `main.ts`, non-blocking: `createPluginsApiSource` over the same-origin `/api/plugins`, the destination providers hook, and — web being the only process — localStorage `airi:plugins:v1` as the CANONICAL enablement store (§13 D2; the desktop renderer merely copies) |
| `apps/stage-pocket` | Mobile app (Capacitor iOS/Android). Pocket stage: hosted natively by Capacitor. |
| `apps/server` | Dedicated backend service for the Web Stage (`apps/stage-web`) topology (WebSocket channel server, API proxy, storage). Required for web-stage deployments. P5 adds the static plugin tree: `services/plugins.ts` + `routes/plugins.ts` at `/api/plugins` (env `PLUGINS_ROOT`), the web lane's disk-plugin host (§5.5 rule 5 over http) |
| `.github/workflows/deploy-frontends.yml` | Frontends CI deploy workflow (builds Docs to `/airi/` root and Web Stage to `/airi/web-stage/`; local build via `pnpm run build:pages`) |
| `docs/design-web-stage-pages-deployment.md` | Web Stage GitHub Pages deployment architecture & surface reference |
| `apps/stage-tamagotchi/src/main/services/airi/` | Main process services (discord, widgets, MCP) |
| `scripts/` | Utility scripts (`yaml-manager.js`, `pr_summary.sh`) |
| `crates/` | ❌ Removed (formerly legacy Tauri desktop app; superseded by Electron `apps/stage-tamagotchi`) |
| `docs/` | Proposal docs, reference sheets, how-to guides |
| `docs/content/en/docs/` | In-app manual content (vitepress) |
| `scripts/motion-export/` | ONNX texture-export lineage (`compile_onnx.py`, `inspect_sampler.py`, `test_onnx_parity.py`) |
| `docs/proposal-echo-chips-rwkv-synthesis.md` | Echo chips synthesis proposal |
| `docs/memory_lab/` | Memory-lab experimental docs (rich journal, activation, STMM/LTMM specs) |
| `docs/design-text-to-motion.md` | Supersedes `proposal-text-to-vrma-system.md` as canonical motion design |
| `docs/project-testing-parity.md` | Canonical test suite catalog, assertion boundaries, runner matrix, and regression protection blueprint |
| `docs/design-plugin-sdk-handover.md` | PLAN (not contract): how `providers` and `model-drivers` SDK hooks turn plugin hand-offs into live contributions — artifact model (runtime plugins must be prebuilt JS), paired-host topology, Live2D pilot, e2e program |

---

## 15. Nicknames Index

| Nickname | Resolves To |
| :--- | :--- |
| **"chatbox"** | `ChatArea.vue` / `InteractiveArea.vue` / `renderer/pages/chat.vue` |
| **"control strip" / "the strip"** | `ControlStrip.vue` / `ControlStripHost.vue` (always-on-top status bar / mini-control tray) |
| **"the island" / "original island" / "og island"** | ❌ Deprecated — was `controls-island/index.vue` (removed `e10223f2e`). Now resolves to the Control Strip (`ControlStripHost.vue`) — see §17. |
| **"the floating widget" / "the standalone window" / "the tamagotchi"** | Actor Stage Window — window manager `apps/stage-tamagotchi/src/main/windows/stage/`, UI `packages/stage-ui/src/components/scenes/RendererStage.vue` (formerly `scenes/Stage.vue`, §17). |
| **"the rich journal"** | `design-prospective-rich-journal.md` |
| **"dreaming"** | Memory consolidation via proactive idle tasks |
| **"vibe indicator"** | Emotional dashboard in the chatbox |
| **"pencil artistry"** | `CardCreationTabArtistry.vue` |
| **"the staging_widgets thing"** | `apps/stage-tamagotchi/src/renderer/stores/tools/builtin/widgets.ts` |
| **"the backends"** | `packages/stage-ui/src/stores/providers.ts` |
| **"the brain"** | `packages/stage-ui/src/stores/modules/` |
| **"chat bubble context menu"** | `action-menu/index.vue` |
| **"bubble layer" / "user bubble layer"** | `user-item.vue` |
| **"edit mode"** | Inline editing inside `user-item.vue` |
| **"system prompt builder"** | `buildSystemPrompt()` in `airi-card.ts` (core) + `refreshActiveSystemMessage()` in `session-store.ts` (enrichment). The composition layer that templates character card, acting, artistry, memory, and runtime overlays into the final system prompt. |

---

## 16. Lessons Learned

### Ingestion & Input Pipeline

- **Main vs. Secondary Windows**: The Main Window is the Control Strip (serving `/` or `#` route, where `isMainWindow` is `true`). Secondary windows (Chatbox `#/chat`, Actor Stage `#/actor`) are not the main window.
- **A stage window boots the stage before the app (P3-D33)**: The Actor Stage (`#/actor`) is one avatar in a transparent window, so `App.vue` defers the chain every other window runs at start — server-channel config and its WebSocket, the IndexedDB restore scan, chat/STMM hydration, analytics, the orchestrator — until **that window's own** model reports mounted (`renderer/libs/stage-window-boot.ts`, capped at 5 s), because those IndexedDB scans and socket handshakes ran on the same thread as the renderer's chunk import and Cubism parse. It is not the app-wide `airi-stage-model-ready` broadcast: the chat window renders a stage too and would answer it, ending the deferral before this window's avatar exists. The whisper dock is the window's one reader of the deferred stores and calls `chatSessionStore.initialize()` (idempotent) when it generates suggestions. A new startup step in `App.vue` is therefore in the *deferred* half for that window unless it is added above the `isStageWindow` branch.
- **The Control Strip does not load the text journal**: `bootWindow` used to `await textJournalStore.load()` for the main window. That store's `load()` is not a cheap read: it awaited `layeredMemory.init()` — which spawns the transformers.js search worker and pulls `onnxruntime-web` into a window that draws no journal surface — and then fired `backgroundIndexAll()`, loading the bge embedding model. A cold start measured 34.5 s of splash stall there. The strip renders no journal reader; the chat composer, journal preview, `text_journal` tool and dream-state promotion all call `load()` themselves (idempotent per user). The one remaining eager reader in that window is the proactivity sensor tick (`updateSensors`), which only runs when the active card enables heartbeats or grounding.
- **The Control Strip never resolves a stage model**: In Electron the strip draws no character — the Actor Stage window does, through the model-driver host — so four boot-path reaches into the display-model catalog were removed: `settingsStore.initializeStageModel()` in `runStageActorStep`, the strip branch of `performUpdateStageModel`, `syncCardState`'s model-local emotion maps, and `ControlStripHost`'s `stageModelRenderer` mapping sync (which now runs only on the web build, the one host that renders `RendererStage`). `useSettingsStageModel` and `syncCardState` instantiate `useDisplayModelsStore()` lazily inside the code that needs it, and `ControlStrip.vue` reads the catalog only when the avatar picker opens — so instantiating a store in that window no longer starts the catalog's self-load scan. The strip's `stageModelRenderer` therefore stays `undefined` there; its `ControlStripHost` branches that switch on it are legacy web paths.
- **The Control Strip does not list TTS voices at load**: `useSpeechStore()` used to call `loadVoicesForProvider()` on mount. That runs the provider's config validation and, for a remote provider, an HTTP round-trip — for a list only the voice picker renders. It now runs when the `gemini-voice` popover opens (and on provider change, as before). Synthesis does not need it: a missing voice object is rebuilt from `activeSpeechVoiceId` in the playback path. The speech pipeline and playback manager are still constructed when the host mounts because they are pure allocations (queues plus listener registration, no device I/O); registering the host lazily would deadlock the first cross-window intent, since the strip is the only registered host.
- **Fire-and-Forget Pitfall**: Input textareas in secondary windows call `chatStore.ingest`, which historically posted to the main window over `BroadcastChannel('airi-chat-input-bridge')`. If the main window was deadlocked or HMR-reloaded, the message was swallowed.
- **Verification Loop**: Each `ingest` generates a `clientMessageId`, returns a promise with a 5-second timeout watching for `session-updated` broadcasts. On timeout, the UI restores draft text and shows a toast.
- **Unicode Healing**: `healMozibake` in `packages/stage-shared/src/text.ts` repairs mis-decoded UTF-8 byte streams. Iterate by code point (`for (const char of text)`) not by index — supplementary plane characters (emojis, ZWJs) split into invalid surrogates under indexed access.
- **Shared Chat Composer logic**: The input ingestion pipelines for desktop layouts (`ChatArea.vue`) and mobile portrait views (`MobileInteractiveArea.vue`) are unified using the `useChatComposer` composable, ensuring synchronized attachments capabilities and safe chat error handling (preventing incorrect `.pop()` bugs when message ingestion rejections occur).
- **The web shell no longer hydrates chat sessions**: `apps/stage-web/src/App.vue` used to `await chatSessionStore.initialize()` in its boot chain. Hydration is now consumer-driven: the stage's chat surfaces (`stage-layouts/.../InteractiveArea.vue` landscape, `MobileWhisperSheet.vue` portrait) call `chatSessionStore.ensureInitialized()` on mount, and on-demand consumers that can be reached without a chat surface check readiness at their point of use (`MessagingDiscord`, proactivity's heartbeat tick, `resetAllSessions`/`deleteSession`, data-maintenance exports). That keeps the session-index scan off `/settings` deep links and gives stage-pocket hydration it never had. Because any consumer may now trigger the boot, the remote-presenter gate moved into `initialize()` itself: with the web-only `settings/remote-host/enabled` flag set, it returns without loading or forking a local session. The store also publishes its own `window.airi.chat` debug handle (a lazy getter set at construction, web build only) instead of being listed by the app shell; `apps/stage-web/src/main.ts` publishes the remaining handles through `modules/debug-bridge.ts`, which defines every entry as a lazy getter on the merged `window.airi` object. Listing a store for debugging therefore never constructs it — the card store's IndexedDB load, the display-model catalog scan and the providers store's WebGPU probe are not debug costs on a route that never uses them — and a store that registers itself cannot be clobbered by a later write.
- **The web shell no longer resolves the stage model**: `apps/stage-web/src/App.vue` used to `await loadDisplayModelsFromIndexedDB()` and then `await initializeStageModel()` on every route. Resolution now belongs to the surfaces that draw a model: hydrating the active card resolves it, the stage page calls `updateStageModel('stage page mounted')` on mount **only when nothing is resolved yet**, and the other draw sites already did (`step-finale`, `ModelSettingsLegacyPreview`, the settings models page). Two guards keep that consumer-driven boot from becoming three resolutions of one model: `updateStageModel()` absorbs a request for an id it is already resolving (only *concurrent* duplicates collapse — a settled store still honours an explicit same-id refresh, which the VRM/MMD reload paths call), and the card store's concept-stack watcher only reacts to in-place concept changes, not to the card switch that boot performs (`syncCardState` reads its `rendererUninitialized` gate before any resolution has awaited, so all three boot callers entered it). Ordering is still enforced where the lookup happens: `useDisplayModelsStore().ensureLoaded()` memoizes the catalog load the store's setup starts, and `performUpdateStageModel()` awaits it before resolving (the `getDisplayModel()` guard alone is not enough: it waits out `displayModelsFromIndexedDBLoading`, which only the non-silent load sets, so a preset could read as a missing model). The catalog scan itself is single-flight (`scanInFlight`/`scanDirty` in `stores/display-models.ts`): concurrent callers — the picker, a sync-engine download, a capability probe — share one pass and collapse into one trailing pass, instead of scanning the same keys concurrently and each assigning `displayModels`. With the shell out of the picture the store is constructed only when a consumer asks, so a `/settings` deep link no longer reads the catalog, mints blob URLs for the active model, or pre-decodes MMD textures for a stage it never renders.
- **The character orchestrator boots lazily, but its spark inlet does not**: every app's `App.vue` used to call `characterOrchestratorStore.initialize()`, which registered the `spark:notify`/`spark:emit` listeners, started the 2 s attention tick and installed `window.simulateAssistant`. `Client.onmessage` drops an event whose type has no registered listener (`packages/server-sdk/src/client.ts`), so a lazily started orchestrator would silently lose every spark that arrived before it started. The inlet is now a separate boot seam: `registerSparkIngress(channel)` opens the two listeners (cheap, constructs nothing, and is called before the channel connects so they attach on connect) and the first spark calls `ensureInitialized()`. That method is idempotent, gates a remote presenter off before the store is constructed, and starts the tick. The tick also drains due notebook tasks — nothing schedules tasks today (`notebook.scheduleTask` has no callers), so waking on demand costs nothing; a future task scheduler must wake the runtime or its reminders never fire.

### Plugin Platform Bridge (§9 of `docs/design-plugin-architecture.md`)

- **Establishment is a transport signal, never token handling**: the 6121 hub owns auth; the platform learns session establishment only through `HubPeerConn.onAuthenticated` (fired by `setupApp`'s dispatch-only `connections.onOpen` seam). If plugin-platform code ever reads or validates a token, the §9.1 boundary is broken — move the check to the channel layer.
- **The legacy fork is `module:announce.data.manifest`**: the bridge adapter forwards an announcement to the platform hub ONLY when it carries the contract `manifest`. Old companions (pocket, vscode, stage-mate, memory-pgvector) send manifest-less announces and must stay transport-only — recording them would create bogus registry entries, and gating on them would break their relay. `platform.bridgeDeliveryAllowed()` answers three ways (`null` = not platform traffic, `false` = cut, `true` = allowed); a routing middleware that coerces `null` to `false` silently drops every legacy peer's events.
- **Reconnect vs squatter is decided by record STATE, not by the announcement**: a bridge re-announcing its own `id` whose record is `disconnected`/`invalid`/terminal-faulted reclaims it; the same `id` against a live record is a late join — rejected with no record created, so a griefing client can never quarantine a healthy address (rejected listings use the synthetic `bridge-listed:<connId>` address). Delivery is gated on enablement + the established session and must never wait for hand-off completion, because the hand-off flip is synchronous and channels exist before any SDK await settles.

### Provider hand-off via the renderer platform (redesign v8, `docs/design-plugin-sdk-handover.md` P1)

- **The word "plugin" is loaded in this repo.** `plugins/provider-*`/`plugins/inference-*` are source packages exporting a `ProviderPlugin`; the plugin platform (`packages/plugin-sdk`) records are manifest-addressed hand-off subjects. P1 unified the first kind into the second as **bundled records** on a paired renderer instance (`apps/stage-tamagotchi/src/renderer/libs/plugin-host/`): main keeps the canonical store and bridge, the renderer runs `createPlatform({ store: null })` — in-memory policy only, never persisted (D1/D2).
- **Shared definition registry makes install ORDER the precedence.** Both provider packages read the same global table, and `provider-online`'s `plugin.ts` snapshots it after `provider-local` has populated it, so online's contribution is a superset (83 ⊇ 12 local + 71 own). First install wins duplicated ids (`ollama`, `lm-studio`, …), so the record list is deliberately ordered local → online to reproduce what the old sorted glob yielded. Reordering `RENDERER_PLUGIN_RECORDS` silently changes which package's definition ships.
- **Acquisition, not eager load, preserves §5.4**: `start()` discovers the bundled records and loads zero bytes; the stage-ui seams pull `platform.ensureLoaded(address)` when a surface first asks. Mount is gated on discovery and a failed platform degrades to "catalogue reports itself missing", never a blank window.
- **Destination-side ownership is the withdrawal unit**: `createProviderPluginRegistry` attributes every catalogue id and service to the handing-off record address; `disable` withdraws exactly that record's contributions, re-enable re-hands the CACHED namespace without a byte re-acquisition, and refused duplicate ids land in `collisions()` (kept/rejected per address) instead of silently overwriting. Proven by `apps/stage-tamagotchi/src/renderer/libs/plugin-host/providers.test.ts` running the real platform against the real provider modules.
- **The P2 mirror is a source, not a side channel** (`src/renderer/libs/plugin-host/relay.ts` + `src/main/services/airi/plugins/relay.ts`): main answers `electronPluginRelayList` with a pure projection of canonical state — grammar-invalid and **terminal-faulted records never relay** (mirroring a discarded removal would mask the disappearance the mirror must fault on itself), `enabled` copies canonical policy, and each recordKey travels as a base64url token in the served URL (`airi-plugin://local/<token>/<relpath>`; the token sits in the PATH because standard-scheme hosts get lowercased). The renderer feeds that into a `createServedSource`-backed source through the real state machine: enablement sync uses `enable`/`disable`, never a direct state write; a failed list fetch **keeps the last snapshot** so transient IPC errors cannot disappearance-sweep (§7.2). `platform.view()` deliberately does NOT expose `sourceId` — mirror membership is `recordKey.startsWith(`${sourceId}:`)`.
- **§5.5 rule 5 proven mechanically**: E2E-2 runs the identical relay source over a `file:` URL transport against real temp folders and real dynamic imports (multi-chunk relative graph included); Electron's scheme handler adds only bytes, and its security rules live in the Electron-free `scheme-resolve.ts` (traversal refusals decode BEFORE judging, realpath containment rejects a live junction escape, artifacts are `.js`/`.mjs` only — a `.ts` entry is a refusal, per §5.2).
- **Two runtime traps on the import leg**: `new Function('u', 'return import(u)')` throws "A dynamic import callback was not specified" anywhere but a native ESM host (vite-node included) — a plain `import(/* @vite-ignore */ url)` is the correct escape from build-time resolution; and recursive `fs.rm` HANGS over a Windows junction (observed, 10s+), so teardown must `rmdir` reparse points before sweeping the tree.
- **§10.1 kit**: `packages/inference-sdk/src/provider-conformance.ts` (`./provider-conformance`) is the destination's executable definition — structural guard, api pin, idempotent re-hand-off, withdraw-by-address neighbour-safe, and the timeout item only where a lane has an await boundary at all (the in-process install is synchronous; hook budgets stay the platform core's own suite). Both lanes pass the same battery in `provider-conformance.test.ts`, with sabotage lanes proving the kit is not vacuous; a future destination runs this kit rather than re-authoring parallel assertions.
- **The tamagotchi web typecheck gate silently ran an ancient vue-tsc.** `typecheck:web` hard-coded `../../node_modules/vue-tsc` — a root phantom at 2.2.12 while the app declares `^3.1.8` and its own link resolves 3.2.5. Worse than the version: when 2.2.12 hits one template-expressions parse failure it emits zero semantic diagnostics for the whole project, so the renderer lane never typechecked anything (11 real errors surfaced the moment the declared binary ran — all fixed). Scripts must invoke their workspace's own resolved binaries; and `assert-model-driver-guards.mjs` now skips `out/` like `dist/` does, because scanning minified bundles flags the *allowlisted* sources a second time under hashed asset names — the guard only ever "passed in CI" because CI checkouts have no build output.

### Bridge providers on the live hub (redesign v9, `docs/design-plugin-sdk-handover.md` P3)

- **The envelope is reserved, and spread ORDER is the enforcement.** `createBridgeProviderRpc` sends `{ ...payload, v, callId, op }` — the payload spread FIRST. The first cut spread the envelope first and a peer echoing `callId: 42` inside its payload could forge the correlation id so its `cancel` never matched. Same lesson read from the other side: inbound frames whose `v`/`callId` don't belong to a pending call are silently ignored — the channel is shared, strangers' traffic must not throw.
- **Workspace packages exporting `./dist` serve app suites STALE code.** `packages/server-runtime` and `packages/server-sdk` both resolve their `exports` to build output (dist is gitignored). `apps/stage-tamagotchi`'s tests compile and run against THAT — an src-only edit (e.g. `ClientOptions.manifest`) is invisible until `pnpm -F <pkg> build`. Symptom seen: an E2E suite got the OLD server behaviour while the same code run from inside the package (relative imports, real src) was green. Rebuild both dists after touching either package, before trusting app-level results.
- **Post-bind loopback probes lie on Windows ephemeral ports.** server-runtime's `waitForPortReady` TCP probe threw `EADDRNOTAVAIL 127.0.0.1 - Local (0.0.0.0:<port>)` when run immediately after a `port: 0` bind — the probe socket's source-port selection collides with the just-minted ephemeral listener. For ephemeral binds `srvx`'s `await instance.ready()` (plus `instance.url` parsing into `getPort()`) IS the proof the listener is up; the probe stays only for fixed ports. A test-only probe using `fetch` masked this until the real suite hit it (`as any` casts hide dead code — never cast away an option you have not seen typecheck).
- **A composite tsconfig pair forces MIRROR, not import.** The E2E-3 hub test lives in the main project (`tsconfig.node.json` covers `src/main/**` only) and cannot import the renderer hook file — the §6.3 destination logic in `bridge-providers.test.ts` is a deliberate mirror of the providers hook's `onHandoffBridge` (since P5 that code is `packages/inference-sdk/src/provider-sdk-hook.ts`; pre-P5 it was `renderer/libs/plugin-host/providers.ts`). Change one, change the other; the mirror is the contract's executable twin.
- **Supersession before mutation is the only safe hand-off order.** Every re-hand-off path fires `notifyDisable` before `onHandoffBridge` (core.ts/bridge.ts), so a stale async install can still race the re-enable. `installBridgeProviders` takes an `isActive()` predicate and checks it BEFORE touching the registry (throw `was superseded before its contribution landed`); the caller stores the placeholder rpc FIRST so `isActive` is exact. On any failure the rpc is `close()`d — a failed install must leave ZERO session listeners.
- **superjson preserves explicit `undefined`** (meta `{"key":["undefined"]}`), so a manifest-less client's `data.manifest` stays `undefined` across the hub and the legacy fork holds. The trap that broke a test instead: destructuring defaults (`{ manifest = announceManifest() }`) re-fire on an EXPLICIT `undefined` argument — use a `null` sentinel to mean "truly absent".
- **Companion keys must be honest: `Unfulfilled` is a valid listing.** None of the four `plugins/airi-plugin-*` companions serves `providers.v1.*` RPC tasks, so none may announce `sdkKeys: ["providers"]` — they carry their actual future hooks (`context`, `home-automation`) and devtools correctly shows those as unfulfilled (no hook registered under that key). The E2E-3 suite runs the four shipped `airi_plugin_manifest.json` files through `validateAnnounceGrammar` (a grammar-invalid manifest would REJECT and close the peer at announce — silent breakage without this check).
- **`unplugin-unused` fails `pnpm -F @proj-airi/airi-plugin-claude-code build` at HEAD** (`destr`, `vue` are declared dependencies with zero references in the package; the bundler completes before the buildEnd gate aborts). Pre-existing, unrelated to P3 — the package's `typecheck` script is ALSO broken (no local tsconfig: `tsc --noEmit` falls to the ROOT config and typechecks the whole monorepo). Both need their own cleanup pass; left untouched to keep the P3 diff scoped.

### Serving the web lane's plugin tree (redesign v9, `docs/design-plugin-sdk-handover.md` P5)

- **This Hono never exposes the `*` splat as a param.** `c.req.param('*')` is `undefined` even on a bare `app.get('/foo/*')` (verified against the installed build — docs say otherwise). The tail must be derived: `c.req.path.split('/').slice(c.req.routePath.split('/').indexOf('*'))` — `routePath` carries the mount prefix, so the handler stays correct under any mount.
- **Traversal negatives must be asserted at the service, not through `app.request()`.** The `Request` constructor runs WHATWG URL normalization, which collapses `%2e%2e` path segments before routing — an HTTP-level encoded-dot test passes while proving nothing. Only double-encoding (`%252e`) survives normalization into a handler; single-encoded dots, encoded separators and raw `..` belong in direct service calls (real servers, e.g. Node http adapters, hand the raw path through).
- **A Windows junction refuses plain `fs.rm`.** `rm(link)` without `recursive` throws EISDIR on a reparse point (POSIX symlinks unlink fine) — cleanup idiom is `rm(link).catch(() => rmdir(link))` BEFORE any recursive sweep; the other half of P2's hang lesson (deleting, not just hanging).
- **Workspace linking in this sandbox has a two-step face.** A full `pnpm install` wants to remove/relink `node_modules` (aborts no-TTY; forcing it endangers the whole tree) and `--offline` dies on unrelated packages' missing registry metadata. The safe procedure for a new `workspace:*` dependency: `pnpm install --lockfile-only` (rewrites only `pnpm-lock.yaml` — verify the diff is the expected `link:` lines) plus hand-creating the junction pnpm would have made (`New-Item -ItemType Junction apps/<app>/node_modules/@proj-airi/<dep>` → `packages/<dep>`). Never commit the package.json half without the lockfile half: CI installs `--frozen-lockfile`. (With escalations granted, a plain `pnpm install` does all of this correctly and takes ~27s — prefer it when available; pnpm's Windows junctions are the same shape the hand-made one has.)
- **A destination hook is destination code, not app code (P5 client half).** `createProvidersSdkHook` moved from the tamagotchi renderer into `packages/inference-sdk/src/provider-sdk-hook.ts`, generic over the provider type, typed only by STRUCTURAL mirrors of the platform's contract (`ProvidersSdkHook`/`ProvidersHookLog`/record `{ address }`) — the hook file imports nothing from plugin-sdk, and hosts' `registerSdkHook` call sites are where platform typing happens. Two platforms now register one interpretation (§11 hosts-are-transport); an app-local copy would have been a policy fork. `bundledManifest`/`createBundledSource` moved INTO plugin-sdk core with P4 (main's live2d record needed the same vocabulary; `sdkKeys` is required, grammar `minLength: 1`) — the renderer's app-local `bundled.ts` is deleted, both apps import from `@proj-airi/plugin-sdk/plugin-host`.
- **Entry arithmetic is grammar, not byte mechanics.** `resolveEntrypointPath` moved out of `runtimes/node` into the platform core beside `validateManifestGrammar`: the served web lane must resolve the same `entrypoints` field, and importing anything from the node runtime drags `node:url` into a browser bundle. `./plugin-host/node` no longer exports it — consumers re-pointed to `@proj-airi/plugin-sdk/plugin-host` (grammar.test, the main relay projection).
- **The served tree source keeps P2's failure laws over http.** `createPluginsApiSource` (runtimes/web): listing `{ plugins: [{slug, manifest}] }` → artifact `${listUrl-dir}/${encodeURIComponent(slug)}/${entry}`; a manifest with no entrypoint for this runtime still LISTS (marker path `plugins-api-missing:<slug>`) and faults at load (§5.1 load-time-only fault); a failed or non-OK refetch keeps the last snapshot so transient outages cannot disappearance-sweep, while a real removal sweeps via the list-membership `probe` (§7.2); reimport busts the module map with a fresh `#api-reload-N` fragment (§8.3, the relay's verified trick).
- **NEVER append to source files with shell text commands.** `Add-Content` (and `>>` in the same family) wrote a non-UTF-8 tail into `bundled.ts` — the file became unreadable to UTF-8 tooling while looking fine in the misre-decoding console. Recovery was `git checkout -- <file>` for a diff that was provably only the garbage append. The file tools (`write`/`edit`) are the only sanctioned way to change source content.
- **`apps/server` typecheck is red at HEAD — keep it exactly that way.** 18 pre-existing errors (`mock-db.ts` TS2315 generic-Database ×2, `unknown` from untyped `res.json()` in the characters/providers suites ×16). New code in this app must type its own json responses (`as { plugins: … }[]`) so the error set stays byte-for-byte; the app also has no `typecheck` script — run `pnpm -F @proj-airi/server exec tsc --noEmit -p tsconfig.json`.
- **The host is transport, not policy** (what the P5 route encodes): the listing validates manifests with the single grammar home (`@proj-airi/plugin-protocol`, shared now by transport AND host), artifacts are served independent of listing validity because the tree itself is the host's registry, manifest `id` never becomes a URL segment (§4.5 — slugs address, ids identify), and every refusal is one uniform 404.

- **`enabled.includes(address)` is NOT allowedness (P4, D2).** The policy store's `enabled` list only holds addresses a user EXPLICITLY enabled; a default-enabled record (the bundled category) never appears in it until touched. Reconciling derived driver flags against the raw list DISABLES the app's own bundled drivers on a fresh boot. The predicate is `platform.policy.isAllowed(address, record.category)` — disabled list first, explicit enabled, then the category default. Same reason the §7.4 hydration runs AFTER `registry.load`, never instead of it: load honors the state file, reconcile corrects it toward the platform, one direction only.
- **Bundled is enabled-but-unloaded: someone must ASK before the table is composed (P4).** `registry.load` (drivers) and `build()` (providers) are one-shot, so the composition that appends `hook.tableEntries()` must first `platform.ensureLoaded(address)` for every `model-drivers` record — idempotent, policy-respecting (a disabled record answers `null` and contributes nothing). `platform.enable()` alone re-hands ONLY bytes already cached; a never-loaded record stays invisible to the registry until asked. The ask belongs to the consumer (model-drivers build), not `setupPluginHost`, because a future host-less configuration must not fetch driver bytes for nothing.
- **The mediated toggle wraps `control` at the app composition, not inside the SDK (P4, §7.4).** `createModelDriverHostService` takes `mediation: { isSourced, route }`; the wrapper intercepts `setEnabled` for plugin-sourced ids — `route` calls `platform.enable/disable`, the hook mirrors the verdict back, and the handler acks with the flag that ACTUALLY settled (`registry.isEnabled` after the route) so the renderer can never believe a write the platform refused. First-party ids (the dev stub) keep writing their flag directly: §7.4's parenthetical — the platform is authoritative only for what it sourced.
- **Fixture identity must be parameterized before a second driver can run the full chain (P4).** The stub driver's ten answer sites hardcoded `STUB_DRIVER_ID`; a plugin-contributed clone settled no cue because the broker rejected an ack "naming another driver" — `TypeError: an acknowledgement ... named driver \`ai.moeru.airi.test.stub\` and nonce 1`. The harness now threads an optional `driverId` through `createStubMount`/`createStubRendererHalf`/`createStubManagerFactory`/`startStubProviderEntry` (default `STUB_DRIVER_ID`: 357→370 tests moved with zero edited assertions). Also `createManager` conventions: the registry calls `entry.loadManager()` and treats the RESULT as the factory `(handle) => manager` — wrapping the stub factory in another `async () =>` yields "createManager returned something that is not a ModelDriverManager", the exact double-wrap a contributed driver author will hit.
- **tsdown in-repo emits `.js`/`.d.ts` under `type: module` unless told otherwise (P4).** Only `packages/plugin-sdk` sets `format: 'esm'` (→ `.mjs`); `model-driver-magic-live2d`-style configs emit `.js` — so live2d's `entrypoints.electron` names `dist/manager.js` and its exports map types condition points at `./dist/*.d.ts`. The plan's §8.1 text said `.mjs`; source truth wins (docs follow). The entry module exports the pair itself (`export { LIVE2D_MANIFEST as manifest } from './manifest'`) so ONE artifact carries §7.1's two halves; the JSON import in main must be reachable via a dedicated exports entry (`./airi_plugin_manifest.json`).
- **The kit runs installs BEFORE `load()` because the registry load is one-shot (P4).** §10.1's battery order is the platform's: hand-offs buffer, one `load` freezes the table, then disable/re-hand-off/withdrawal exercise the live registry. A kit that loads first can never see a late contribution become known (§7.3 renderer loader rows are build-time) — the hook WARNs about that case rather than pretending it works. The timeout item needs an await boundary: the driver lane (buffer + flag flips) has none on first install, so the kit skips it exactly where the providers kit does, and the platform core's hook-budget suite owns the guard.

### Real-browser handover lane (redesign v16, `docs/design-plugin-sdk-handover.md` §10.7)

- **PIXI v6 systems are automatic; renderer PLUGINS are not — and only the `pixi.js` umbrella registers them (this repo has no `pixi.js`).** `FilterSystem` is wired in the Renderer constructor chain (`addSystem(FilterSystem, 'filter')`), so the Live2D shadow filter always worked; `BatchRenderer` is a PLUGIN looked up as `renderer.plugins.batch` by every `pluginName: 'batch'` child (caption `Text`, `Graphics`), and nothing in the modular graph or this repo ever calls `extensions.add(BatchRenderer)`. Symptom law: a model-only stage renders (Cubism draws through its own GL path and never touches the batcher), but the first frame that carries a caption throws `Cannot read properties of undefined (reading 'start')` inside `BatchSystem.setObjectRenderer`, the ticker unhandled-errors every RAF, and `capture()` (a full-stage render) returns null. Fixed in `model-driver-live2d/view.ts` `registerPixiRuntime()`. The legacy half was already written down in `docs/design-head-tethered-captions.md` §8.8 — its `ensureBatchRendererOnLiveRenderer` patches ALREADY-constructed renderers because `extensions.add` only reaches renderers built AFTER it, which is exactly right for the per-mount `new Application` in `start()`.
- **`MODEL_LOADED` is not pixels.** `onFirstFrame` fires right after the empty-stage first `app.render()` in `view.start()`, before any model child exists — a readiness-walk assertion can be green while nothing was ever drawn. Visual proof must read below the driver: copy the live canvas (legal at any moment because `preserveDrawingBuffer: true`) into a 2D context and count colored pixels, and/or take a Playwright `page.screenshot()`. Both are permanent assertions in `packages/handover-e2e/src/live2d-driver.browser.test.ts`.
- **vitest 4 browser-mode plumbing laws (all observed, not inferred):** custom `commands.*` handlers do NOT share module state with `globalSetup` (per-pool worker contexts) — cross the ephemeral port through a file rendezvous, not a singleton; `waitFor` is `vi.waitFor`, not a top-level export; CJS deps must be in `optimizeDeps.include` or the page import dies on "does not provide an export named 'default'" (reached `picomatch` via `@moeru/eventa` — the same trap `packages/inference-e2e` documents); an http fixture server needs `closeAllConnections()` before `close()` or Chromium's keep-alive sockets hang the run exit ("close timed out after 10000ms"); served plugin artifacts must carry `text/javascript` MIME — the browser refuses to `import()` anything else, so the fixture server mirrors `apps/server`'s headers exactly.
- **The served-provider chain is now proven end-to-end in Chromium** (`providers-served.browser.test.ts`, 11/11): real `/api/plugins` listing → real grammar → real dynamic import of a multi-file module graph → live plugin code calling `fetch` → collision refusal per address → disable/re-enable without a byte re-fetch → `reload({ reimport })` actually re-executing (the fixture server's request log proves the second GET) → localStorage policy surviving a fresh platform. Together with the live2d lane (10/10: real WebGL 2, Cubism core 5.0.0, the Hiyori archive through the production import entry, capture bytes verified as PNG with a caption on stage), the §10.7 matrix rows that were reserved for manual Electron runs have automated equivalents; the manual runs stay for the Electron shell itself (scheme handler, windows, IPC), not for the platform logic.
- **User-facing plugin management lives at `/settings/modules/plugins`** (`packages/stage-pages/src/pages/settings/modules/plugins.vue`, catalog item `mod-plugins`): the page rides the same `usePluginHostInspectorStore` bridge as `/devtools/plugin-host`. Desktop feeds it over IPC (`App.vue` → main's invoke table); web feeds it the in-process platform directly (`apps/stage-web/src/libs/plugin-inspector-bridge.ts`, attached in `main.ts` after `startServedPluginHost` resolves, tested via the fallback runner) — that platform now carries BOTH sources: served `/api/plugins` records and the bundled first-party records (`apps/stage-web/src/libs/plugin-bundled-records.ts`; the stage-web glob seam is deleted, rosetta §"Provider Pull" reflects it). One law both lanes keep: the projection mirrors main's snapshot shapes (same §5.6 vocabulary, `root` = disk folder on desktop vs the `/api/plugins` endpoint on web, `knownAtBoot` captured BEFORE the boot's discovery so first-sight survives). Settings scope is enable/disable + refresh + first-sight + validation reasons; sessions/transitions/reload/reimport stay in the devtools page — the two surfaces read one vocabulary, they do not fork it. Body labels are literals (the sibling modules-page convention); only `settings.pages.modules.plugins.{title,description}` are localized. Both pages watch `store.isAvailable` because the web bridge attaches after a network round-trip — mount-before-bridge is normal, not an error. NOTICE: `scripts/yaml-manager.js update` round-trips the whole file and re-wrapped ~150 unrelated lines in `id/settings.yaml` — always review the locale diff after a manager write and repair collateral reflow from the HEAD blob, never commit it. The repair has a second shape worth knowing (onboarding-parity round, 9 locales): rebuild = `git show HEAD:<file>` lines + the validated block inserted before the source-ordered anchor, written with `[IO.File]::WriteAllText` and explicit LF (PowerShell native redirections mangle UTF-8/CRLF); block extraction must stop at any line not starting with two spaces (`^\S` siblings count — a top-level key right after the block got swept in once and silently duplicated a root key, which the parser eats). For a NEW subtree, direct insertion from HEAD blobs (manager skipped entirely) is the clean path: additive-only diffs, verified by `audit` + `sync` + the locales suite.

### Legacy renderer detach (redesign v24, branch `model-driver-throwaway`)

- **The law.** All legacy renderers (`stage-ui-three|live2d|mmd|spine`) stay frozen and lose every importer. Per feature the order is: **the driver processes, the host presents** — read what the driver already produces (`ModelSummary.preview` P3-D21, `pullRows`, panels via `DriverPanelHost`, records the host itself writes) before touching anything; if the knowledge lives only inside a driver, build it **in the driver package** and surface it (the model settings page is the default host site); hard-delete with a ledger entry only when nothing can produce the result. `packages/stage-renderer-sdk/` carries zero diff and no interface may be added to **SDK or AIRI** — "if AIRI has no such knowledge or interface available to it, the feature is not AIRI's, it's the driver's. that's the rule." Guard `renderer-import` (`scripts/architecture-guards/legacy-patterns.json`) shrinks to the island: the 4 packages plus the stage-ui legacy closure (`RendererStageLegacy.vue`, `ModelSettingsLegacy*`, per-format panels, `ModelCustomizer`, hacker panels, `EmotionCalibrationStudio`, `HeadTetheredCaption`'s consumers, `features/motions` legacy-bound modules/tests, `stores/live2d.ts` shim) — every live app/package file imports only the machinery now.
- **Devtools pages were rewired, never deleted** (user rule): twin in-process hosts `apps/{stage-web,stage-pocket}/src/libs/model-drivers/dev-host.ts` feed the same adapter the tama eventa path uses; pages became MountHost/DriverPanelHost/ModelImportPanel/cue consoles. Web's Live2D DSL deck and the MediaPipe pose viewer died (no driver interface for a VM introspection or a camera pipeline that is not a driver); `beat-sync.vue` keeps its sandbox page-side and mounts driver Live2D only where the window injected a host; `stage-vfx.vue` became the VRM Stage Cue Harness (ACT verbatim + EXPRESSION/MOTION/GAZE/CAPTION/RESET-scopes/PROFILE/CAPTURE).
- **Cue shapes are strict and validated — two field bugs shipped in the first v24 pass.** `ExpressionCue` is `{ key, value?, resetAfterMs? }` — not `name`; `MotionCue` is `{ key, repeat?, crossfadeMs? }` — not `group/index`; `GazeCue` is `{ mode, point?, pointOfInterestId? }` with `RendererMountPoint` in **CSS px from the mount's top-left** — not normalized `x/y`; `CaptionCue` requires `utteranceId`; `ResetCue` requires `scope`. A `Record<string, unknown>` console cast hides all of this until runtime refusal — type cue literals against the contract, or send `{ ok:false }`-logging helpers.
- **Expressions cues cannot persist (the outfit gap).** Both drivers funnel `resetAfterMs ?? DEFAULT_EXPRESSION_HOLD_MS` (P3-D39): every host EXPRESSION cue returns to the profile's saved face after ~2s, and the contract offers no persistent-blend spelling. `airi-card.ts` therefore keeps the durable truth in the card record (`active_state.active_expressions`, which `applyOutfit` now reads instead of a live store) and cues only flash; a persistent outfit surface is driver-side work. Same root makes `isOutfitActive`, the expression-state LLM feed (`createExpressionsContext` → null), and the Control Strip motion/expression browse popovers dark — there is no capability listing on `ModelSummary`/`DriverInfo`.
- **Previews are presented, never generated (P3-D21 pattern).** Every driver stamps `ModelSummary.preview` on its row when a mount first renders the model, so thumbnail features read rows — `regenerateDisplayModelPreview` in `display-models.ts` now pulls each driver's rows via `hostState()`/`pullRows` and adopts the row preview instead of offscreen-rendering with the legacy generators, which are now importer-free (the store keeps pure-parser inlined copies of `live2d-cp437`/`spine-version` for zip classification, and a data copy of `DEFAULT_VFX_MAPPINGS` because the frozen `ModelCustomizer` imports that name from the store).
- **Barrel re-exports are side-doors for the detach.** `stage-ui/features/motions/live2d/index.ts` re-exports the legacy-bound `use-live2d-stage-ambient-motion`; a "clean" driver page importing the barrel was transitively loading the live2d store (Pixi/Cubism stack) again. The rewired tama devtools console imports `.../profiles` and `.../use-live2d-motion-magic` subpaths directly (two new `exports` entries in `stage-ui/package.json` — exports map, not deps). Sweep transitive pulls with a grep on the barrel, not only on the forbidden package names.
- **Feature ledger (all deliberate, each annotated at its cut or rewire):** strip motion/expression browsing and outfit active-state are REWIRED onto host records — the popovers list the card display model's `expressionCapabilities`/`motionCapabilities` (usable), clicks ride the short ACT token pipeline (`window.testMotion`) or the card's `active_expressions` record (`toggleCardExpression`), and `isOutfitActive`/the LLM expressions-context feed read that same record; only the driver-live read-back (currently-playing motion, in-2s-hold expression state) has no host surface and stays driver-side. Dating-sim moods and Discord selfie poses now ACT tokens (`unknown-key` refuses tokens the catalogue lacks — no legacy `triggerEmotion(name)` fallback); live2d head-tethered PIXI plank dark (component is an inert shell; drivers own bubble/CAPTION overlay); curation live-preview is EXPRESSION-cue only for live2d/vrm and needs a binding; tama idle cycling presents the card's `acting.idleAnimations` pool (fallback: the model's motion records) as MOTION cues — the custom-VRMA library contributes nothing; custom-VRMA/MMD-motion sync still transfers files but no host code loads them; factory reset cannot wipe driver storage (no interface); TTS prewarm-on-strip cut. The stage switch is the host (P3-D26): `RendererStage.vue` passes `legacyRendererAvailable: () => false`, so a window without a provided host shows `UnavailableModelView` (§5.6 row 3) instead of a legacy model — web/pocket production roots still lack the provider (only their devtools pages bootstrap in-process hosts).

### OpenAI-Compatible Tool Calls (Bridging & Gateways)

- **Manual Tool Call Indexing**: When manually constructing a tool call object inside the orchestrator pipeline (e.g., for bridged tool executions generated by parsing token markers), you **MUST** include the `"index": 0` field in the `tool_calls` object. Strict OpenAI/DeepSeek API gateways (like Console Go / OpenCode) enforce validation schemas on tool chunk structures; omitting the `index` property results in an immediate `400 Bad Request: Upstream request failed` error, even if the payload's structure is otherwise correct.

### Toast Notifications & Event Bridging

1. Renderer invokes `electronShowToast` (`defineInvokeEventa` in `shared/eventa.ts`).
2. Main process (`apps/stage-tamagotchi/src/main/index.ts`) handles it, targets the visible Chatbox (fallback: Actor Stage → Control Strip), and emits `electronShowToastEvent`.
3. Target window's `App.vue` listens and calls `toast()` from `vue-sonner`.
4. **Eventa Context Pitfall**: `targetWin.webContents.send('eventa:event:electron:show-toast', payload)` bypasses Eventa's serializer. Correct dispatch:
   ```typescript
   const { context, dispose } = createContext(ipcMain, targetWin)
   context.emit(electronShowToastEvent, payload)
   dispose()
   ```

### Autonomous Artistry & Director Notes Sync

- **Flow**: LLM turn triggers `runArtistTask` → Director LLM grades visual interest (1-100) → saves `DirectorNote` via `recordDirectorDecision()` → `history.vue` reactively merges notes with chat messages, sorted by `createdAt`, rendered by `DirectorNoteBubble.vue`.
- **Cross-Window Sync**: Pinia stores are per-window. Writing to IndexedDB from one window doesn't update in-memory state in others. Fix: broadcast modifications over `BroadcastChannel('airi:director-notes-sync')` — each store instance listens, filters by active `sessionId`, and updates locally.

### Model Persistence & IndexedDB Serialization

- **Vue 3 Reactivity vs Native Binary Serialization**: `JSON.stringify()` on native Web API binary objects (`File`, `Blob`, `ArrayBuffer`) strips non-enumerable prototype getters and returns `{}`. Passing objects containing `File` references through `JSON.stringify(model)` destroys binary payloads on disk. Always un-proxy models using `toRaw(model)` and `toRaw(model.file)` before calling `localforage.setItem(id, cleanModel)`.
- **Eager Component Watchers on Store Data**: Attaching `{ deep: true }` watchers to store data inside UI wrapper components (`mmd.vue`, `live2d.vue`, `vrm-expressions.vue`) causes watchers to fire immediately when the component mounts on model selection or page navigation. Avoid eager persistence watchers in UI components — delegate storage actions to explicit store methods triggered by user events or debounced handlers.
- **Centralized Model Mapping Persistence**: Store model mappings (`emotionMappings`, `motionMappings`, `hiddenExpressions`, `hiddenMotions`, `favoriteExpressions`) directly on `DisplayModelFile` (1:1 with the model object) using a single store action (`displayModelsStore.updateDisplayModelMappings()`) to prevent scattered duplicate write paths.
- **Lightweight Model Catalog vs On-Demand Binary Loading**: Catalog items in `displayModels.value` carry lightweight metadata (name, format, tags, groups, previewImage) with `file: undefined` to prevent multi-megabyte `File`/`Blob` memory bloat across local models. Full model binary payloads must be loaded on-demand via `displayModelsStore.getDisplayModel(id)`.

### Storage Keys & unstorage Normalization

- **The key naming rule (P3-D24): `.` separates namespaces; each namespace is letters, digits, `_` and `-`; no `/`, no empty namespace.** `packages/stage-ui/src/database/storage.ts` mounts `unstorage` drivers over IndexedDB, and `unstorage`'s `normalizeKey` rewrites every `/` and `\` in a key to `:`, then composes returned keys as `<mountpoint><normalized>`. Three consequences: a dotted key round-trips byte-identical (so a scan prefix needs no reconstruction), a slash-separated key from another subsystem comes back as `:` and only survives because the app's port restores it, and a scan must never hand its own prefix to `getKeys` as a base — the filter runs on the *composed* string and matches nothing. The model-driver spaces follow the rule (`model-drivers.models.{id}`, `airi-driver.{driverId}.{key}`, `model.{id}.bytes`); the wider app catalog (`local:chat/sessions/{id}` and friends) still uses `/` and relies on the port. Because a driver id is itself dotted, two ids that nest are refused at load (`core/registry.ts`), or the shorter driver's scan would list the longer one's records.
- **Symptom to recognize:** a list is empty while a known key reads back fine. Check the prefix scan (and the backend's `getKeys` semantics) before the consumer — the empty list is the storage layer, not the consumer. Guards: `apps/stage-tamagotchi/src/renderer/libs/model-drivers/storage.test.ts` (both backend shapes) and `packages/model-driver-live2d/src/storage.test.ts` (the dotted layout).
- **A per-model record needs a trailing segment, not just the id (P3-D25).** `settings.model.{modelId}.parameters` ends with `.parameters` for a reason: with the key ending at the id, `model_1` is a strict prefix of `model_10`, so a scan or a sweep for one model takes the other's with it. `modelSettingsPrefix()` in `packages/model-driver-live2d/src/settings.ts` returns the trailing-dot form, and `settings.test.ts` pins the pair. The driver's `model.{id}.profile.{pid}` layout is safe by the same argument (the `PROFILE_INFIX` carries the dot).
- **`HostServices.storage.watch` is one window, not the app (P3-D27).** The adapter builds its `DriverStorageHub` per window (`host/adapter.ts`), so a write in the Settings window notifies the preview mount beside it and nothing in the actor window. The symptom is exact and was mistaken for a driver bug: dragging an appearance slider updates the preview and leaves the stage stale until it reloads. The answer is the SDK's **second port**, `HostServices.sharedValue` (`host/shared-value.ts`): in-memory values, synchronous to read, carried on `airi:model-driver:{driverId}:shared` with the value itself, a version per key (wall time, advanced past everything seen, so a window that opens late still writes above values it never received) and the writer id as tie-break, so a receiver applies only a newer write and two same-tick writes resolve to one winner in every window; the wire carries `v: 1` and a message from another revision is dropped undecoded. The driver's own `sync.ts` (identity-only, re-read) was the first answer and is gone: it could not carry an uncommitted value, and it required every panel write to be durable before it could be announced. The SDK owns this transport because the values cross a window boundary; the driver owns the **keys**, which AIRI never reads.
- **`storage` is a commit, and the driver chooses when (P3-D28).** `HostStorageInterface.set` is one backend write that resolves when the value is stored; there is no write-behind queue and no implicit delay. The split is: a control's `input` publishes a live value (`sharedValue`), its `change` commits the record (`storage.set`), and a discrete control does both. That is what makes a drag cost nothing on the IndexedDB path and what lets the driver — not the SDK — own the commit point; an earlier revision queued writes in the hub and was removed with the reason for it (a drag never calls `storage` now). A hard kill inside an interaction loses the last uncommitted frame, not a record, and a live value is invisible to a window that opens after the last write. Guards: `packages/stage-renderer-sdk/src/host/{shared-value,storage}.test.ts` and `packages/model-driver-live2d/src/settings.test.ts`.
- **The profile body is a draft, and the panel shows when it differs (P3-D29).** The appearance panel does not commit on release: every control publishes the live body, the mount follows it, and the profile record changes only when the user presses **Save** — because the body is a composition (scale, anchor, offsets, opacity, resting expression) judged as a whole, not a knob. The panel says which state it is in: `dirty = !isProfileBodyEqual(draft, stored)` (`packages/model-driver-live2d/src/profile.ts`), amber "unsaved changes" and an enabled Save while they differ, "saved" when they match. Closing the window with a draft leaves the mounts drawing a value the record does not hold, which is exactly what the amber state warns about; the render and parameters panels still commit on release because a frame cap or a pinned parameter has no meaningful half-applied set.

### HMR & State Lifecycle Resilience

- **HMR State & Multi-Window Pitfalls**: Without `acceptHMRUpdate`, saving `.ts` store files triggers full page reloads across open Electron windows. Wiring soft HMR (`acceptHMRUpdate`) patches store state in-place, but requires 0A–0D taxonomy gates: (0A) Prerequisite module splits for multi-store files (`hearing.ts`, `character/index.ts`); (0B) Pure state stores; (0C) Vertical completion gate landing single `dispose` ledgers, `effectScope()` disposers, async epoch guards, and `acceptHMRUpdate` atomically in one change; (0D) Hard invalidation (`import.meta.hot.invalidate()`) for WebGPU allocators, workers, and AudioContext.
- **Key Mitigation Rules**: (1) Exactly ONE `import.meta.hot.dispose()` callback per module to prevent Vite `disposeMap` overwrites; (2) `hmrEpoch` checks post-await in streaming loops; (3) Controlled accept callbacks for ABI invalidation before store patching; (4) Repository-relative links and `pnpm -F @proj-airi/stage-tamagotchi dev` execution.
- **Canonical Reference**: Full technical architecture, remedies, and mitigation strategies are documented in [`docs/project-hmr-resilience-architecture.md`](./project-hmr-resilience-architecture.md).

### Multi-Window Single-Leader Cognition (Nan0 & Stage Architecture)

- **Single-Owner Invariant**: `Nan0Kernel` is strictly owned, instantiated, and executed by the **Main Window (`#/`)**, where `isMainWindow()` is `true`. Secondary windows (such as Desktop Chatbox `#/chat` and Actor Stage `#/actor`) are UI display mirrors.
- **Why Secondary Windows Must NOT Run Nan0Kernel**: Instantiating a second kernel or running `prepareTurn()` in secondary windows creates split-brain state, duplicate System 1 shadow inference, double emotional decay, and competing `localStorage` writes.
- **Enforcement & Guard**: `ensureKernel()` and `prepareTurn()` explicitly enforce `if (!isMainWindow()) throw/warn`. Secondary windows hydrate on mount/card change via `hydrateFromStorage()` and receive live streaming state over `BroadcastChannel('airi:nan0:state-sync')`.
- **Regression Protection**: Tested under `packages/stage-ui/src/stores/modules/nan0.test.ts` ("strictly prohibits secondary windows from running prepareTurn or booting Nan0Kernel").

### Proactive Heartbeats vs. Dream State Gating Invariants

- **Heartbeats Are For Active Users**: Heartbeats represent an active desktop companion checking in periodically (`now - lastHeartbeatTime >= intervalMs`).
- **Presence Gate (`pauseWhenAfk`)**: The only presence gate on heartbeats is to prevent speaking to an empty desk (`idleTimeSec >= afkThresholdMinutes`, default 5m). When the user is away, heartbeats pause to conserve tokens and avoid talking to an empty room.
- **The Inverted Inactivity Antipattern (Deadlock)**: Never require the user to be inactive/idle (`idleTimeSec >= interval`) to trigger a heartbeat. Requiring continuous inactivity prevents the AI from speaking while the user is using the PC, and mathematically deadlocks with `pauseWhenAfk` whenever `intervalMinutes > afkThresholdMinutes`.
- **Dream State Is The Strict Inverse**: Background memory consolidation (`dreamState`) strictly requires the user to BE away (`strictAfkGating: true`, `idleTimeSec >= afkThresholdMinutes`). Never conflate Dream State's idle requirement with Heartbeats. Pure gating logic is centralized in `evaluateHeartbeatGating` (`proactivity-telemetry.ts`) and tested under `packages/stage-ui/src/stores/proactivity.test.ts`.

### Web-RWKV In-Browser Quantization (`from_reader` vs `from_prefab`)

- **The "Broken Kernel" Fallacy**: When testing quantized RWKV models in-browser, `Int8` and `NF4` via `Session.from_reader()` emit corrupted token salad. Do NOT conclude the WGSL quantization matrix-vector kernels are broken. The kernels run identically and cleanly in native Rust and in the browser.
- **Root Cause**: The compute shader quantization pass (`quantize_mat_int8.wgsl` / `quantize_mat_nf4.wgsl`) executed on-the-fly during `Session.from_reader()` suffers from buffer synchronization / workgroup race issues inside browser WebGPU, corrupting weights during quantization.
- **Canonical Remedy**: Deliver quantized models as pre-baked `.prefab` CBOR binaries loaded via `Session.from_prefab(bytes, SessionType.Chat)`. This bypasses in-browser quantization entirely, loads in ~5.8s, saves 38%–58% in download size and VRAM, and yields 100% coherent English with native `<think>` reasoning. Details in [`docs/design-web-rwkv-quantization-architecture.md`](./design-web-rwkv-quantization-architecture.md).

---

## 17. Deprecated & Removed Surfaces

> **Do not resurrect these paths.** They were removed deliberately. Cite them as deprecated; if you find a reference, retarget it to the current replacement.
>
> ⚠️ **Upstream Divergence Warning (`controls-island`)**: Upstream (`moeru-ai/airi`) still actively maintains and patches `controls-island` (e.g. Wayland hover fixes, menus). In this fork, the entire monolithic island was deleted in `e10223f2e` when the desktop architecture was decoupled into the standalone **Actor Stage** (`windows/stage`, `RendererStage.vue`) and **Control Strip** (`windows/main`, `ControlStrip.vue`). All upstream PRs or commits modifying `controls-island` are obsolete for this fork and must be ignored during upstream review.

| Removed path | Removed in | Replaced by | Why removed |
| :--- | :--- | :--- | :--- |
| `apps/stage-tamagotchi/src/renderer/components/stage-islands/controls-island/index.vue` | `e10223f2e` | `packages/stage-ui/src/components/scenes/ControlStripHost.vue` + settings stores `packages/stage-ui/src/stores/settings/controls-island.ts` (shared) & `apps/stage-tamagotchi/src/renderer/stores/controls-island.ts` (renderer) | Control UI consolidated into the Control Strip + settings stores; stray "island" assets removed in the captions overhaul |
| `apps/stage-tamagotchi/src/renderer/components/stage-islands/controls-island/gemini-controls.vue` | `e10223f2e` | `apps/stage-tamagotchi/src/renderer/pages/notice/gemini.vue` + `stores/modules/live-session.ts` | Gemini Bidi session UI moved to a dedicated `notice` panel, out of the island overlay |
| `packages/stage-ui/src/components/scenes/Stage.vue` | `0cd85fb09` | `packages/stage-ui/src/components/scenes/RendererStage.vue` | Stage/background layer rewritten; the WYSIWYG selfie/camera capture feature landed on `RendererStage.vue` |

### Partially alive (name kept, surface changed)

| Surface | Status | Current home |
| :--- | :--- | :--- |
| Control Strip / "the strip" / `controls-island` **store** | ✅ **Active** | `packages/stage-ui/src/stores/settings/controls-island.ts` (shared) + `apps/stage-tamagotchi/src/renderer/stores/controls-island.ts` (renderer) + `packages/stage-ui/src/components/scenes/ControlStripHost.vue` (UI shell). The *settings stores* still exist under the old `controls-island` name; the old *component directory* is gone. |
| `customizer` window / `pages/customizer.vue` | ✅ **Active** | Unchanged — Control Strip customizer action bus uses `airi-control-strip-actions` channel (§13) |
| `widgets` window / `artistry-bridge.ts` | ✅ **Active** | `main/services/airi/widgets/` + `renderer/stores/tools/builtin/widgets.ts` |

## Relevant Skills

- [[airi-app-entry-wiring]]
- [[airi-artistry-comfyui-widgets]]
- [[airi-binary-safety]]
- [[airi-broadcast-channels]]
- [[airi-caption-subsystem]]
- [[airi-character-rendering]]
- [[airi-codebase-verification]]
- [[airi-code-testing-hygiene]]
- [[airi-data-persistence]]
- [[airi-dating-sim-engine]]
- [[airi-desktop-chatbox]]
- [[airi-desktop-lifecycle-power-throttling]]
- [[airi-infra-library-references]]
- [[airi-interaction-pipelines]]
- [[airi-ipc-eventa]]
- [[airi-llm-dispatch-gateway]]
- [[airi-local-inference-engines]]
- [[airi-mcp-integration]]
- [[airi-memory-retrieval-engine]]
- [[airi-memory-systems]]
- [[airi-release-packaging-deploy]]
- [[airi-scenes-backgrounds]]
- [[airi-stage-mate-unity]]
- [[airi-stage-ui-surfaces]]
- [[airi-tool-registry-builtin-tools]]
