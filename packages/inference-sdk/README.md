# @proj-airi/inference-sdk

The machinery every on-device inference worker sits on: one wire contract, one
provider contract, one failure vocabulary, one GPU arbitration gate, one VRAM
ledger, one residency host.

It names the interfaces; it does not implement providers. A worker entry, its
main-thread client and its model/voice catalog live together in the
`plugins/inference-*` package that owns the provider — the same split as
`@proj-airi/stage-renderer-sdk` and the model drivers.

> **Status: `0.1.0`, private and source-only.** The package has no build step —
> `exports` point straight at `src/*.ts`, the apps alias it to source in their
> Vite configs, and `stage-ui` consumes it through a workspace link. Third-party
> distribution would need a build and a published contract; neither exists yet.
>
> The behavior this package implements is specified in
> [`docs/rfcs/0003-local-inference-infrastructure.md`](../../docs/rfcs/0003-local-inference-infrastructure.md).

## Entries

| Entry | What it holds |
| :--- | :--- |
| `.` | Everything below, re-exported |
| `./contract` | The Eventa wire contract: per-engine load / generate / transcribe / process / decide / unload events, `LoadStreamItem`, `consumeLoadStream`, `signalWithTimeout`, `createIdleTimeout` |
| `./runtime` | The injection surface: `configureInferenceRuntime({ updateStatus, removeStatus, nativeModelCache })`, `updateInferenceStatus`, `removeInferenceStatus`, `getNativeModelCache()` |
| `./status` | `InferenceModelStatus` / `InferenceModelState`, the shape the host's reactive store holds |
| `./provider-contract` | What a provider is: `ProviderKind` (`convert` / `generate` / `decide` / `measure`) as manifest data, `InferenceProviderManifest`, the one interface every `plugins/inference-*` package implements — `InferenceProvider<M, In, V>` with `invoke(input, options)` → `ProviderStream<M, V>` of `Progress<M, V>` = `{ value, done }` — `ProviderRuntime` (that interface with the payload erased, what the directory loads), the `unary` / `fromText` / `fromGenerate` adapters that keep a provider's implementation one line, and `encodeWav` for the container an audio player asks for. `findProviders({ writes })` narrows that stream's value type from the query. Every call names a `profileId` (`./profile`): one configured instance — endpoint, credential, knobs — whose values belong to the provider, which keeps them in the `ProviderStorage` (`./storage`) its host scoped to it and builds the four profile members with `createProfileStore(storage, declaration)` (`./profile-store`). `DEFAULT_PROVIDER_PROFILE_ID` is the whole profile of a provider that declares nothing. It says how a provider answers, not how a caller reads it |
| `./consume` | How a caller reads a stream: `settle(stream)` requires the item marked `done` and rejects `INFERENCE_FAILED` without one; `latest(stream)` is last-write-wins and answers the most recent value, which is what a `continuous` provider means. Neither is a member of `InferenceProvider` |
| `./chat` | The chat artifact, and the only place the SDK names tools: `ChatRequest` (model, messages, tools), `ChatOutput` (its four items — `text-delta`, `reasoning-delta`, `tool-call`, and the closing `finish`), `ChatProvider` = `InferenceProvider<'chat', ChatRequest, ChatOutput>`, `ChatTurn` and `settleChat` to drain a stream into it. Data only — the provider parses the service's wire and the model's template, and runs the turn's tool loop through the executor the caller passes |
| `./cache-contract` | `ModelStore` — what the SDK needs from wherever a host keeps model bytes (`owns`, `measure`, `has`, `clear`, optional `match`/`put`). No imports, no storage API, no provider name |
| `./cache-registry` | The directory a host or provider registers its stores in: `registerModelStore`, `getModelStore`, `listModelStores`, `unregisterModelStore` |
| `./cache-stores` | The implementations, parameterised: `createCacheStorageStore`, `createOpfsStore`, `createWebRwkvStore`, `createWebLlmStore`, `createNativeStore`. Every name and directory is an option, so the module still knows no provider |
| `./cache-utils` | The cache questions, answered over the registered stores: `isModelCached`, `getModelCacheSize`, `clearModelCache`, `clearSingleModelCache`, `formatBytes` |
| `./cache-key` | The SHA-256 model-URL cache key helper |
| `./providers/vad` | Silero VAD input/output shapes (`VADInput`, `VADOutput`) |
| `./providers/web-llm` | WebLLM payload types (kept separate so the contract does not have to be one file per provider) |
| `./protocol` | Error classification, abort and timeout errors, request ids, worker error sanitization |
| `./constants` | Model ids, model names, model catalogs, timeouts, restart bounds |
| `./gpu-executor` | The gate: priority, aging, cooperative yield, abort, concurrency 1 |
| `./gpu-resource-coordinator` | The ledger: budget, pressure levels, LRU eviction, allocation tokens |
| `./gpu-worker-host` | Residency: lazy spawn, restart backoff, OOM circuit breaker, inactivity TTL, device-loss promotion |
| `./coordinator` | Process-wide singletons and per-model VRAM estimates |

## What this package does not own

Two things stay with the host application, because the SDK structurally cannot
own them, and are injected through `./runtime` instead:

1. **UI status state.** The app owns the reactive store; the SDK pushes
   `InferenceModelStatus` patches into the injected `updateStatus` / `removeStatus`
   sinks (both no-ops when unconfigured).
2. **The platform-native model cache.** Listing/deleting models held by a native
   plugin goes through the injected `NativeModelCache`; unconfigured reads as
   empty.

A third stayed here until 2026-12-06 and is now deliberately gone: **worker
scripts.** Each provider spawns its own entry (`new Worker(new URL('./worker.ts',
import.meta.url), { type: 'module' })`), so neither the app nor this package maps
a provider kind to a URL, and the SDK enumerates no providers at all.

In AIRI the binding is `packages/stage-ui/src/libs/inference/runtime.ts`; the
worker scripts themselves live in `plugins/inference-*/src/<provider>/worker.ts`,
beside their clients.

## Notes

`kokoro-js` is a dev dependency for a single type — the voice key on the Kokoro
generate request is derived from it rather than spelled out, so the wire contract
cannot drift from the runtime that loads the voices. Nothing is imported at
runtime.

## Verification

```bash
pnpm -F @proj-airi/inference-sdk typecheck
pnpm -F @proj-airi/inference-sdk test
```

The suites run in a Node environment with workers mocked, so they establish gate
ordering, ledger arithmetic and host lifecycle — not real GPU inference. Provider
clients and their suites live in the provider's own plugin
(`pnpm -F @proj-airi/inference-<framework> test`).
