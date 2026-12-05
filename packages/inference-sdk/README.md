# @proj-airi/inference-sdk

The machinery every on-device inference worker sits on: one wire contract, one
engine contract, one failure vocabulary, one GPU arbitration gate, one VRAM
ledger, one residency host.

It names the interfaces; it does not implement engines. A worker entry, its
main-thread client and its model/voice catalog live together in the
`plugins/inference-*` package that owns the engine — the same split as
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
| `./runtime` | The injection surface: `configureInferenceRuntime({ createWorker, updateStatus, removeStatus, nativeModelCache })`, `createEngineWorker(kind)`, `getNativeModelCache()` |
| `./status` | `InferenceModelStatus` / `InferenceModelState`, the shape the host's reactive store holds |
| `./engine-contract` | What an engine is: `EngineKind` (`convert` / `generate` / `decide` / `measure`), `InferenceEngineManifest`, and the four runtime interfaces (`ConvertEngine`, `GenerateEngine`, `DecideEngine`, `MeasureEngine`) every `plugins/inference-*` package implements |
| `./cache-utils` | Model cache inspection and eviction across Cache Storage, OPFS and the injected native cache |
| `./cache-key` | The SHA-256 model-URL cache key helper |
| `./engines/vad` | Silero VAD input/output shapes (`VADInput`, `VADOutput`) |
| `./engines/web-llm` | WebLLM payload types (kept separate so the contract does not have to be one file per engine) |
| `./protocol` | Error classification, abort and timeout errors, request ids, worker error sanitization |
| `./constants` | Model ids, model names, model catalogs, timeouts, restart bounds |
| `./gpu-executor` | The gate: priority, aging, cooperative yield, abort, concurrency 1 |
| `./gpu-resource-coordinator` | The ledger: budget, pressure levels, LRU eviction, allocation tokens |
| `./gpu-worker-host` | Residency: lazy spawn, restart backoff, OOM circuit breaker, inactivity TTL, device-loss promotion |
| `./coordinator` | Process-wide singletons and per-model VRAM estimates |

## What this package does not own

Three things stay with the host application, because the SDK structurally cannot
own them, and are injected through `./runtime` instead:

1. **Worker scripts.** A `?worker&url` import has to live in the bundler's own
   project, so the app imports one entry per engine and hands over a
   `createWorker(kind)` factory. An adapter that is used before
   `configureInferenceRuntime` throws with that instruction.
2. **UI status state.** The app owns the reactive store; the SDK pushes
   `InferenceModelStatus` patches into the injected `updateStatus` / `removeStatus`
   sinks (both no-ops when unconfigured).
3. **The platform-native model cache.** Listing/deleting models held by a native
   plugin goes through the injected `NativeModelCache`; unconfigured reads as
   empty.

In AIRI that binding is `packages/stage-ui/src/libs/inference/runtime.ts`; the
worker scripts themselves live in `plugins/inference-*/src/<engine>/worker.ts`,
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
ordering, ledger arithmetic and host lifecycle — not real GPU inference. Engine
clients and their suites live in the engine's own plugin
(`pnpm -F @proj-airi/inference-<framework> test`).
