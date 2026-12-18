---
name: airi-provider-core-registry
description: >-
  Define/register provider backends: defineProvider metadata, capabilities, model/voice discovery, config validators, registry wiring, model-cache contracts. Runtime accounts use airi-provider-store-instances; settings forms use airi-provider-ui-pages; inference workers use airi-local-inference-engines.
---

# AIRI Provider Core Registry & Local Model Cache Architecture

This skill provides step-by-step instructions for implementing, extending, and maintaining AIRI's provider architecture and on-device model cache oversight system. A "provider" is a backend service for AI capabilities such as LLMs (chat), TTS (speech), STT (transcription), or generative artistry.

---

## 1. Overview & Surface Map

### Core Concepts & Key Paths

- **Provider Interfaces:** Defining the expected config (using Zod schemas) and initializing the provider backend (e.g. `createOpenAI`, `createWebRwkvChatProvider`).
- **Capabilities & Metadata:** Specifying what the provider can do (`tasks: ['chat', 'vision', 'text-generation']`) and defining localized strings for the UI.
- **Registration:** every provider lives in a directory named after its id, either in `plugins/provider-local` (on-device engines) or `plugins/provider-online` (cloud vendors). Each package's `providers/index.ts` imports them for their side effect and exports `listProviders()`; each package also exports `src/plugin.ts` built with `defineProviderPlugin`, and each app installs every `plugins/provider-*/src/plugin.ts` it discovers (`installProviderPlugins` in `main.ts`). No app source names a provider package.
- **Local Model Cache Oversight:** Transparent tracking of on-device model downloads across OPFS and Cache Storage with per-model eviction and telemetry.

### Crucial File Paths

- [`plugins/provider-online/src/types.ts`](plugins/provider-online/src/types.ts) — source of truth for `ProviderDefinition`, `ProviderInstance`, `ModelInfo`, `VoiceInfo`, and framework-agnostic `ProviderTranslationFn`.
- [`packages/stage-ui/src/stores/providers/definition.ts`](packages/stage-ui/src/stores/providers/definition.ts) — the same contract, structurally, as the app is allowed to see it. The app never imports a provider package, so a new member the app needs is added here too.
- [`packages/stage-ui/src/stores/providers/catalog.ts`](packages/stage-ui/src/stores/providers/catalog.ts) — the catalogue the composition root registers; `listProviderDefinitions()` / `getProviderDefinition()` read it.
- [`packages/stage-ui/src/stores/providers/derived.ts`](packages/stage-ui/src/stores/providers/derived.ts) — catalogue queries that replace id comparisons (`providerProvides`, `providerOffering`).
- [`plugins/provider-local/src/providers/index.ts`](plugins/provider-local/src/providers/index.ts) / [`plugins/provider-online/src/providers/index.ts`](plugins/provider-online/src/providers/index.ts) — the side-effect imports that compose each package's `listProviders()`.
- [`packages/stage-ui/src/libs/inference/stores.ts`](packages/stage-ui/src/libs/inference/stores.ts) — registers every model cache store this build has with the SDK's cache registry.
- [`packages/stage-ui/src/components/scenarios/settings/model-cache-manager.vue`](packages/stage-ui/src/components/scenarios/settings/model-cache-manager.vue) — the cache index (one row per registered store).
- [`packages/inference-sdk/src/provider-settings/provider-cache-section.vue`](packages/inference-sdk/src/provider-settings/provider-cache-section.vue) — a provider's own models and cache state; the host injects its provider store and definition.
- [`scripts/audit-provider-agnostic.mjs`](scripts/audit-provider-agnostic.mjs) — the boundary gate.

---

## 2. Local In-Browser Model Cache & Storage Oversight

To ensure transparency and prevent silent multi-gigabyte disk usage, AIRI adheres to a strict **Storage Oversight Protocol** for all on-device inference weights.

### 2.1 The Four On-Device Storage Scopes

In [`cache-utils.ts`](packages/stage-ui/src/libs/inference/cache-utils.ts) and native bridges, local models are routed to their optimal storage engine:

| Storage Backend | Directory / Scope | Used By Engine | Model Types |
| :--- | :--- | :--- | :--- |
| **Native App Sandbox** | CoreML Model Storage | **Apple Core AI / Native ANE** | Gemma 4 E2B IT, Kokoro CoreML iOS, Pocket-TTS CoreML, CoreML Stable Diffusion 1.5 |
| **OPFS** (Origin Private File System) | `web-rwkv/` | **Web-RWKV** | `rwkv7-g1d-*.safetensors`, `.state` cartridges |
| **OPFS** | `nano-reader-browser-model-store` | **MOSS TTS** | `moss-tts-nano-100m` weights |
| **Cache Storage API** | `transformers-cache` | **Transformers.js / ONNX Runtime** | Kokoro TTS, Whisper STT, FlowMDM, BLIP Vision, WD14, Moondream2, MODNet, CLIP |
| **Cache Storage API** | `webllm/model`, `webllm/wasm`, `webllm/config` | **WebLLM** (`@mlc-ai/web-llm`) | Qwen 3.5 (0.8B/4B), Gemma 3 (1B), Ministral 3 Reasoning (3B), Phi 4 Mini (3.8B) |
| **Cache Storage API** | `needle-cache` | **Needle 2 (WASM/CPU)** | 14 MB Cactus SAN 45M aside generator for conversational pacing |

### 2.2 Global Model Cache Manager (`model-cache-manager.vue`)

Mounted at the bottom of **`Settings > Providers`** (`providers/index.vue`, anchor `#model-cache-oversight`). It is an **index, not an editor**.

It draws **one row per registered `ModelStore`**, read from `listModelStores()` — never a list of model names kept in the component:

| Row | Source |
| :--- | :--- |
| size | `store.measure()`; a rejecting store renders as "Unavailable" instead of blanking the panel |
| provider links | the inverted declarations: every `ProviderDefinition` whose `cache.store` names this scope, resolved through the catalogue to `/settings/providers/<category>/<id>` |
| delete prompt | only when no definition declares the scope: the row asks, then `store.clear()` |

Nothing here deletes a model: the scope knows bytes, the provider knows model ids, and only the provider's page joins the two. The panel's one write is a scope no provider declares (`needle`'s pacing asset, a provider this build dropped) — nothing else can free those bytes, so it asks first.

To add a cache scope, register it in [`packages/stage-ui/src/libs/inference/stores.ts`](packages/stage-ui/src/libs/inference/stores.ts) (or from the plugin that owns the bytes, as Laya does in `plugins/inference-onnxruntime/src/laya/store.ts`) with **no provider names at all**. A provider claims it by declaring `cache: { store: '<id>' }`, and the panel links the two with no UI change. A scope nothing claims is the orphan case.

### 2.3 Per-Model Cache State & Eviction Contract

Each provider reports its own models and cache state on its page. The pieces:

- `ProviderDefinition.cache?: { store: string, key?: (modelId) => string | undefined }` — the store that holds this provider's models, and the substring the store knows a model by when it is not the model id (Kokoro's ids are dtypes; its file is `model_quantized.onnx`). Omitted means the provider has no on-device weights and gets no cache section.
- `store.has(key)` / `store.clear(key)` — presence and eviction of one model.
- `store.download(modelId, { onProgress })` — optional; the store fetches its own files (Laya).
- `store.perModel` — `false` for a single-slot scope (`web-rwkv`, `web-llm`, `moss`): `has` cannot tell its models apart and `clear` empties the slot, so the page shows one "installed checkpoint" row instead of a list.

`ModelStore` deliberately has **no** `providerIds`: the relation is declared once, by the provider. Do not reintroduce a host-side list, and never guess a provider↔scope relation from `owns(providerId)` — a permissive `owns` (transformers') accepts every id.

The aggregate helpers in `@proj-airi/inference-sdk/cache-utils` (`getModelCacheSize`, `isModelCached`, `clearModelCache`, `clearSingleModelCache`) remain for callers that only have a model id (the card-creation tabs, the providers index badge); neither panel uses them.

### 2.4 Inline Provider Cache Panel

Every provider page renders `provider-cache-section.vue` through `ProviderSettingsPage`: the scope named by the definition's `cache.store`, the provider's own `listModels`, and one row per model with its cached state, a remove action, and a download when the store can fetch. Do not hand-write a cache panel per provider.

### 2.5 Other Declarations a Provider Owns

Three more members keep the app from comparing provider ids. Add to them instead of adding a branch:

- `defaults?: { model?, voice? }` — the values a fresh profile starts on. There is deliberately **no** `primaryFor`/`fallbackFor`: no provider is preselected for a capability, and no fallback exists unless the user defines one. `stores/faculty-defaults.ts` keeps only policy (`factorySafeDefaults()` returns blank bindings), and `requireFaculty()` throws when a capability was never bound.
- `taskModels?: Record<task, ModelInfo[]>` / `taskVoices?: Record<task, VoiceInfo[]>` — the catalogue a task picker renders, so the vendor's list lives with the vendor instead of a Vue file. Falls back to the provider's own `listModels`/`listVoices` when absent.
- `engine?: 'web-llm' | 'native'` — this provider is an on-device engine; the onboarding steps branch on it instead of comparing ids.
- `defaults.model` / `taskModels[task][0]` are read through `providerDefaultModel(id, task)`.
- `provides?: ProviderService[]` — named services beyond `tasks`, with the vocabulary in `@proj-airi/inference-sdk/provider-services` (`silentSpeech`, `virtualVoiceProfiles`, `singleSystemMessage`, `nativeModelDownload`, `salienceProbe`). Read them with `providerProvides()` / `providerOffering()` from `stores/providers/derived.ts`.
- `streamTranscription?: (options) => result` — a vendor that holds its own socket. The hearing store reads it from the catalogue, so no app file names the vendor module.

### 2.6 The Gate

`node scripts/audit-provider-agnostic.mjs` is the mechanical definition of done for this boundary: application code (`packages/stage-ui/src`, `packages/stage-pages/src`, `apps/<app>/src`) may not import an inference package other than `@proj-airi/inference-sdk`, and may not contain a provider id as a literal. Providers arrive as plugins (`@proj-airi/inference-sdk/provider-plugin`), so nothing has to name them; tests are the only exemption.

---

## 3. Core SOPs for Adding Providers

### 1. Pick the package

- **Local / on-device engine** → `plugins/provider-local/src/providers/<id>/index.ts`
- **Cloud vendor** → `plugins/provider-online/src/providers/<id>/index.ts`

The app never hears about either: both packages export `listProviders()` and one `plugin.ts`, and each app installs every `plugins/provider-*/src/plugin.ts` it finds. Adding a directory plus one side-effect import in that package's `providers/index.ts` is the whole registration; a new provider package needs no app change.

### 2. Declare the config, then the form

The config is a plain TypeScript interface, and `fields` is its one description — no zod schema, no second copy:

```ts
export interface MyAiConfig {
  apiKey?: string
  baseUrl?: string
  model?: string
}

const myAiFields = {
  apiKey: {
    control: 'password',
    labelKey: 'settings.pages.providers.provider.my-ai.fields.field.api-key.label',
    default: '',
  },
  baseUrl: providerTextField('my-ai', 'base-url', { default: 'https://api.example.com/v1' }),
  model: providerTextField('my-ai', 'model', { default: 'my-model' }),
} satisfies ProviderFormFields<MyAiConfig>
```

`satisfies ProviderFormFields<TConfig>` is the completeness check: a config variable without a field, or a field naming a variable that does not exist, is a compile error. Controls are `text | password | number | range | select | checkbox | key-values | textarea`; `section: 'advanced'` collapses a field, and `default` is what a fresh profile gets (a getter is allowed when the default depends on the device).

### 3. `defineProvider`

```ts
export const providerMyAi = defineProvider<MyAiConfig>({
  id: 'my-ai',
  order: 10,
  name: 'My AI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.my-ai.title'),
  description: 'A description',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.my-ai.description'),
  tasks: ['chat'],
  icon: 'i-lobe-icons:my-ai',

  fields: myAiFields,

  createProvider(config) {
    return createMyAi(config.apiKey)
  },

  // Only the members that apply; see §2.3–2.5.
  // cache: { store: 'transformers' },
  // defaults: { model: 'Xenova/moondream2' },
  // provides: [PROVIDER_SERVICES.singleSystemMessage],

  validationRequiredWhen: config => !!config.apiKey?.trim(),
})
```

### 4. Where the i18n keys live

Under `settings.pages.providers.provider.<id>.*` in `packages/i18n/src/locales/*/settings.yaml` — `title`, `description`, and one `label`/`description` per field. Read [`docs/settings-yaml.md`](docs/settings-yaml.md) and use `scripts/yaml-manager.js`; do not hand-edit locale trees.

---

## 4. Known Pitfalls & Failure Modes

- **Silent Downloads**: Never start downloading multi-hundred-megabyte weights without user confirmation or explicit UI state indication.
- **OPFS vs CacheStorage Routing**: Web-RWKV safetensors must go to OPFS (for memory-efficient chunked streaming); ONNX models must go to CacheStorage (for Transformers.js compatibility).
- **Zod Localization**: Do not use raw strings for user-facing UI labels in Zod. Always map them using `.meta()` with `t()`.
- **Single Model Deletion**: When implementing cache eviction, always test that `clearSingleModelCache` does not inadvertently purge sibling models in the same cache namespace.

---

## 5. Verification Workflows

1. **Typechecking**: Run `pnpm -F @proj-airi/stage-ui typecheck`.
2. **Cache Verification**: In the browser/Electron DevTools, inspect `Storage > Origin Private File System` and `Storage > Cache Storage` to confirm files are stored in the correct directory.
3. **UI Preview**: Open `Settings > Providers`; every registered store appears in `ModelCacheManager` with its measured size and a link to each provider it declares, and a scope with no provider asks before it deletes. A provider's own page lists that provider's models with cached state. `node_modules/.bin/tsx scripts/tests/provider-ui-harness/run.mts cache speech` asserts both in a browser — `speech` also checks that a real Kokoro load shows up as `Cached` on the provider page.

---

## Related Skills & References

- **Key Documents**: [[settings-yaml]], [[provider-catalog]], [[project-provider-metadata-catalog]], [[design-multi-instance-provider-studio]], [[proposal-generative-code-painting-rwkv-webllm]]

### Authoritative Design & Architecture Documents

- [docs/settings-yaml.md](docs/settings-yaml.md) — Canonical key→file map and yaml-manager guide (provider i18n keys).
- [docs/provider-catalog.md](docs/provider-catalog.md) — Provider catalog reference.
- [docs/project-provider-metadata-catalog.md](docs/project-provider-metadata-catalog.md) — Provider metadata catalog project.
- [docs/design-multi-instance-provider-studio.md](docs/design-multi-instance-provider-studio.md) — Multi-instance provider studio design.
- [docs/proposal-web-cors-proxy-bypass.md](docs/proposal-web-cors-proxy-bypass.md) — Web CORS proxy bypass proposal.
