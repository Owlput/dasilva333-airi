# Worker Management

How AIRI creates, primes and retires Web Workers. The facility is generic — inference is its
first consumer, not its subject — because the application already runs more than one worker
stack and each one re-solved the same problems differently.

> **Status.** Two of three pieces are shipped. The injection seam
> ([`packages/stage-ui/src/libs/inference/runtime.ts`](../packages/stage-ui/src/libs/inference/runtime.ts))
> and the adapter extraction ([`packages/inference-sdk/src/adapters/`](../packages/inference-sdk/src/adapters), since moved into each engine plugin)
> shipped first. The generic layer now exists as
> [`packages/worker-sdk/`](../packages/worker-sdk) — contract, serve shell, client, prime
> handshake, fault vocabulary, restart, liveness — and the 13 engine entries have been moved out
> of the app into six per-framework plugin packages.
>
> **Not done, deliberately:** nothing consumes the generic layer yet, and the app still points
> at the vacated worker paths. That is the adaptation pass, which comes last (see §9).

The behavior the inference half must satisfy is specified in
[RFC 0003](./rfcs/0003-local-inference-infrastructure.md). This document is the implementation
plan for the worker layer, which is broader than inference.

---

## 1. Why this is not an inference concern

Two worker stacks exist today and shared nothing:

| Stack | Entries | Transport | Client |
|---|---|---|---|
| Local inference | 13 entries, **16,396 lines** (28 files) | Eventa invoke/stream | one hand-written binding per adapter |
| Semantic search | [`search.worker.ts`](../plugins/inference-transformers/src/embeddings/worker.ts) | hand-rolled `{ id, type }` postMessage | [`search/index.ts`](../plugins/inference-transformers/src/embeddings/client.ts): pending-map, id counter, manual `'message'` dispatch |

Both load `@huggingface/transformers`, prompt the user about a multi-hundred-MB download,
report progress, keep a model resident, and want the same "unload when idle" behaviour. They
did all of it with different code, different failure vocabularies and different lifetimes. The
search client even imports `getGPUCoordinator` and `GPU_PRIORITY` from the inference SDK to
share the GPU — the scheduler was already cross-cutting, while the worker management was not.

Adding a third worker stack was the default outcome unless the management was extracted.

## 2. The layers

```text
app                     which worker is needed, settings, status UI
  └─ worker-sdk         create, prime, bind, restart, retire          [shipped]
      └─ transport      an RPC seam; Eventa and in-memory ship today
  └─ gpu policy         priorities, VRAM budget, OOM, device loss     [inference-sdk]
      └─ engine registry adapters, per-engine device/dtype policy     [inference-sdk]
```

The split that matters: **the generic layer knows nothing about models, VRAM or GPUs, and
nothing about threads, `postMessage` or Eventa.** It knows workers, operations, priming and
faults. GPU policy plugs into it; the wire plugs in underneath it.

## 3. The transport seam (the part that makes it reusable)

Everything above `src/transport/types.ts` is written against two interfaces:

```ts
interface ClientConnection {
  invoke(eventId: string, request: unknown, options?: { signal?: AbortSignal }): Promise<unknown>
  stream(eventId: string, request: unknown, options?: { signal?: AbortSignal }): AsyncIterable<unknown>
  onFault(listener: (fault: WorkerFault) => void): () => void
  close(): void
}
interface ClientTransport { connect(): ClientConnection }

interface ServeConnection {
  handle(eventId: string, handler: UnaryHandler): () => void
  handleStream(eventId: string, handler: StreamHandler): () => void
  close(): void
}
```

Two implementations ship:

| Implementation | Module | What it is |
|---|---|---|
| Eventa over a `Worker` | `./transport/eventa-main` + `./transport/eventa-worker` | The real thing: `@moeru/eventa/adapters/webworkers` on each side, with the main half adding what Eventa lacks (see §5.4) |
| In-memory | `./transport/in-memory` | Direct calls in one thread. Carries the suites, and serves anyone who wants the lifecycle without a thread |

A third is expected and now cheap: the semantic-search worker's `{ id, type }` protocol can
implement these four methods and adopt the lifecycle **without rewriting its wire format**. That
was an open question in the previous draft; the seam answers it, and the search migration no
longer forces an Eventa port first.

`ClientTransport.connect()` is called once per spawned worker, so a connection never has to
survive its worker — which is what makes respawn a one-liner rather than a state machine.

## 4. Contract, shell, client

### 4.1 One declaration

```ts
export const searchContract = defineWorkerContract({
  kind: 'search',
  ops: {
    index: unaryOp<DocumentBatch, number>(),
    query: unaryOp<Query, SearchResult[]>(),
    snapshot: unaryOp<void, Snapshot>(),
    progress: streamOp<{ to: number }, number>(),
  },
})
```

The contract holds **ids and types only**, so both the worker bundle and the main thread can
import it without dragging an engine into the other's graph. `kind` prefixes every event id
(`search:query`), and validation runs at module evaluation: a kind of `worker` (reserved for the
prime protocol), a colon in an id, or a non-`unaryOp`/`streamOp` entry throws immediately.

From the same object:

- **Runtime** = `{ contract, prime?, ops }` — the ops table is typed per operation, so a missing
  handler is a compile error.
- **Client** = one typed method per operation, `(request, options?) => …`. A `void` request
  makes the parameter omittable, so `client.snapshot()` reads naturally with no runtime
  guessing about which argument was the request.

### 4.2 Serve shell

```ts
// the whole worker entry
import { createEventaServeConnection } from '@proj-airi/worker-sdk/transport/eventa-worker'
import { serveWorker } from '@proj-airi/worker-sdk/serve'

serveWorker(searchRuntime, createEventaServeConnection())
```

`serveWorker` enforces three policies and nothing else:

1. **Fail at boot, not on the first request.** A handler table that disagrees with the contract
   in either direction throws before the worker serves anything.
2. **Prime once.** The first `worker:prime` runs `prime({ config })` and answers with the
   capability list; later ones are idempotent. A *failed* prime is not cached, so the next
   handshake retries it.
3. **Faults leave as plain objects.** Every rejection is normalized before it crosses the
   transport, because engine errors (`GPUPipelineError`, some `DOMException`s) are frequently
   not structured-cloneable.

### 4.3 Client

```ts
const search = createWorkerClient({
  contract: searchContract,
  transport: createEventaClientTransport({ createWorker: () => new Worker(url, { type: 'module' }) }),
  restart: { attempts: 3, backoffMs: 500 },
  primeConfig: { device: 'webgpu' },
  onFatal: fault => report(fault),
})

await search.ready()                   // { kind: 'search', ops: [...] }
const results = await search.query({ text, limit: 10 })
```

What the client owns:

| Concern | Behaviour |
|---|---|
| Spawn | Lazy. Nothing is created until `ready()` or the first operation. |
| Prime | Single-flight. Operations issued before the handshake finishes await it rather than queueing copies of it; a failed prime rejects them all with the same fault. |
| Capability gate | Every call is checked against the report. A worker built from an older contract fails the call immediately with a message naming what it *does* serve, instead of hanging. |
| Liveness | A worker that dies during module evaluation sends nothing. The transport's fault signal rejects in-flight calls with a fault in them. |
| Restart | Opt-in (default `attempts: 0`), **consecutive** budget, reset on every successful prime. A respawn re-primes eagerly. The request that was in flight when the worker died is **rejected, not replayed** — replaying a generation with side effects is worse than failing it. |
| Errors | Everything a caller can catch is a `WorkerFaultError` carrying the engine's own `name`, so classification keeps working. Caller cancellation is the exception: it surfaces as an `AbortError`, not a fault. |
| Teardown | `terminate()` closes the connection; further calls reject. |

### 4.4 The prime handshake

| Message | Direction | Contents |
|---|---|---|
| `worker:prime` (invoke request) | main → worker | `{ kind, config? }` |
| `worker:prime` (invoke response) | worker → main | `{ kind, ops: string[] }` |

The previous draft described this as two messages (`worker:prime` / `worker:ready`). It is one
invoke pair instead: Eventa gives request/response correlation for free, and a fire-and-forget
`ready` event would need its own correlation to be usable. The information exchanged and the
ordering guarantees are identical; the consumer-facing name `ready()` is unchanged.

### 4.5 Fault vocabulary

`WorkerFault` is `{ name, message }` and nothing else. `name` carries the classification (the
inference layer keys OOM and device-loss handling off names such as `GPUOutOfMemoryError`);
`message` carries the human text. Normalization is idempotent and total: `undefined`, strings,
`Error`s, partial Error-likes and objects whose getters throw all land in the same shape without
throwing. An `Error` is never treated as an already-normalized fault — telling those two apart
is the whole job.

## 5. What the generic layer deliberately does not do

- **No GPU awareness.** No priorities, budgets, devices or residency. `inference-sdk` keeps
  `gpu-executor`, `gpu-resource-coordinator` and the OOM/device-loss policy in `gpu-worker-host`,
  and composes them as a fault policy above this layer.
- **No model loading.** `prime` is the handshake, not the load. A primed-and-idle worker stays
  cheap; costly preparation belongs to an operation.
- **No timeouts on operations.** Only the handshake has a budget (`primeTimeoutMs`, default 10s),
  because only the handshake has no other way to notice a wedged worker. Operation budgets stay
  with the caller's signal.
- **No transferables.** Eventa stream emits carry no `Transferable[]` today; the seam could take
  one later without touching runtimes, but it is not there now and is not pretended to be.

## 6. Inference as a consumer (first one shipped)

The inference SDK keeps what is genuinely about models and GPUs and should delegate the rest:

| Concern | Home | Status |
|---|---|---|
| Contract registry, shell, client, prime, restart, liveness, error normalization | `@proj-airi/worker-sdk` | shipped; **first consumer: the FlowMDM engine** (§7) |
| Priority arbitration, VRAM budget, LRU eviction | `inference-sdk` (`gpu-executor`, `gpu-resource-coordinator`) | shipped |
| OOM circuit breaker, device-loss → wasm promotion, idle TTL | `inference-sdk` (`gpu-worker-host`) | shipped |
| Engine kinds, per-engine device/dtype policy, status patching | `inference-sdk` adapters | shipped |
| Worker URLs, status sink, native cache | the app's `runtime.ts` | shipped, repointed at the plugin packages (§9.1) |

The shipped seam already has the right shape for this split:

```ts
createWorker: kind => new Worker(WORKER_URLS[kind], { type: 'module' })
```

It is typed as a complete `Record<InferenceEngineKind, string>`, so adding an engine kind
without a worker is a compile error. That property should survive the adaptation.

The inference adapters are **not** migrated: they still hand-roll their Eventa bindings on top of
`gpu-worker-host`. Moving them onto `createWorkerClient` is phase 2+ below, and it is gated by
their 50 adapter tests rather than by new code.

## 7. Engine plugin layout (shipped as a move, not yet wired)

The 13 entries and their internals moved out of `packages/stage-ui/src/workers/` into one
package per underlying framework. Two more engines joined underneath by the same rule, having
never belonged in `workers/`: the search embedding worker (from `libs/workers/search/`) and the
FlowMDM motion pipeline (from `utils/flowmdm/`, then still main-thread — now a
worker of its own). Entry points stay **per engine** inside each package, so the
engine** inside each package, so the blast radius of a crash is unchanged: one worker per engine,
as today.

| Package | Engines | Files | Lines | Framework |
|---|---|--:|--:|---|
| [`plugins/inference-transformers`](../plugins/inference-transformers) | whisper, vad, blip, moondream, attention-guard (+ `engine/`), background-removal, embeddings | 13 | 3,453 | `@huggingface/transformers` (+ `tesseract.js` for the OCR stage) |
| [`plugins/inference-onnxruntime`](../plugins/inference-onnxruntime) | laya, moss, pocket-tts, flowmdm | 18 | 13,539 | `onnxruntime-web` (9,152 of those lines are vendored `.js`) |
| [`plugins/inference-kokoro`](../plugins/inference-kokoro) | kokoro | 1 | 178 | `kokoro-js` |
| [`plugins/inference-web-llm`](../plugins/inference-web-llm) | web-llm | 1 | 238 | `@mlc-ai/web-llm` |
| [`plugins/inference-web-rwkv`](../plugins/inference-web-rwkv) | web-rwkv, `cache`, `safetensors`, `stop` | 6 | 1,829 | `@cryscan/web-rwkv-wasm` (plus a 1.45 MB vocab JSON) |
| [`plugins/inference-needle`](../plugins/inference-needle) | needle | 1 | 253 | none — procedural |

Every package is private, source-only (no build step, `exports` point at `src/*.ts`), declares
exactly the framework it needs, and typechecks on its own. Each moved file was byte-identical to
its source at move time, so history follows across the rename.

What stayed in the app, and why:

- Nothing. `src/workers/` is gone: the Kokoro engine — client, model catalog and voice
  catalog — moved to `plugins/inference-kokoro/src/kokoro/`, VAD to `packages/vad`, and the
  13 worker entries to `plugins/inference-*`.
  `stage-ui` no longer exports `./workers` or `./workers/*`.
- VAD did not stay after all: `libs/audio/vad.ts`, the `VAD` class and the AudioWorklet moved to
  `packages/vad` (`@proj-airi/vad`), which depends on the inference SDK for the adapter and on
  nothing from the app. Its consumers — `stores/ai/models/vad.ts`, the hearing pipeline and six
  `?worker&url` sites — import the package, and `stage-ui` re-exports it from `libs/audio` so
  existing import sites keep working.
- `libs/workers/types.ts` — deleted. Legacy message shapes for the pre-Eventa protocols; the
  whisper worker was its last consumer.
- `libs/search/` — the memory index and scoring stay in the app. Only the worker and its RPC
  client moved out; `layered-memory.ts` now imports `@proj-airi/inference-transformers/embeddings`.

The embedding engine is the first one whose worker entry is spawned by the package itself
(`new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })`) instead of by an app
`?worker&url` binding. A throwaway Vite build confirmed this emits and links a worker chunk when
the package is aliased to source, so the app no longer needs a URL for it — the shape FlowMDM also
uses, and the counter-example to the `?worker&url` map for the other entries (§9.1).

### 7b. The first `worker-sdk` consumer: FlowMDM motion

`plugins/inference-onnxruntime/src/flowmdm/` is the first engine built *on* the generic layer
rather than beside it. The pipeline used to run on the main thread, driven from a Pinia store:
CLIP over `@huggingface/transformers`, then a 50-step ONNX denoising loop, with no GPU slot and a
`setTimeout(0)` yield as its only concession to the UI.

| File | Owns |
|---|---|
| `contract.ts` | `kind: 'flowmdm'`, one streaming op `generate`, and the event union (`log`, `progress`, `result`). Both sides import it; neither writes a message shape by hand. |
| `worker.ts` | The runtime: `serveWorker({ contract, ops: { generate } }, createEventaServeConnection())` — CLIP, the ORT session and the loop. |
| `client.ts` | `createWorkerClient` over `createEventaClientTransport`, the GPU slot and cancellation; spawns its own entry with `new URL`. |
| `ddimSolver.ts` | The loop as an async generator: one event per step, a `result` last. |

Two properties come from that shape rather than from extra code:

- **Cancellation is real.** The caller's signal reaches the worker through the transport, which
  aborts the handler's context; returning from the handler closes the loop iterator at its next
  step boundary. The main thread never waits for fifty steps it no longer cares about.
- **It shares the GPU.** `GPU_PRIORITY.FLOWMDM_GENERATE` (20) puts text-to-motion behind every
  speech and vision unit, and the client calls `slot.yield()` on each event, so a queued TTS unit
  runs between steps instead of after the whole generation.

The barrel is deliberately narrow: worker internals (`getClipEmbedding`, `getDenoisingSession`,
`runDdimLoop`) are **not** re-exported. Rollup keeps a re-exported module's imports even when the
re-export is unused, so exporting them put `onnxruntime-web` and `transformers` into every
consumer's main chunk. Measured on a throwaway build of a consumer entry: **904 kB → 43 kB**, with
the engine code living only in the 942 kB worker chunk.

## 8. Verification

```bash
pnpm -F @proj-airi/worker-sdk typecheck   # tsc --noEmit
pnpm -F @proj-airi/worker-sdk test        # 6 files / 64 tests, node environment
pnpm -F @proj-airi/inference-sdk test     # 12 files / 164 tests
pnpm -F @proj-airi/inference-e2e test     # 2 files / 10 tests, real browser + real model (opt-in)
```

Each plugin package carries `typecheck: tsc --noEmit`; the six of them compile clean.

The worker-sdk suites are:

| Suite | What it pins |
|---|---|
| `contract.test.ts` (15) | Id derivation, reserved namespace, validation of kinds and op names |
| `faults.test.ts` (15) | Total normalization (`undefined`, hostile getters, cross-realm Error-likes), clone-safety, error identity |
| `serve.test.ts` (10) | Boot validation both directions, prime-once, prime retry, plain-object faults across the wire, stream faults, cancellation, dispose |
| `client.test.ts` (14) | Lazy spawn, single-flight prime, capability gate, crash → fault, no replay, restart and its budget, caller abort, terminate |
| `transport/eventa.test.ts` (5) | The real Eventa adapters over a paired fake `Worker`: unary, stream order, `onerror` → fault, stream cancel → handler abort, terminate |
| `worker-stack.test.ts` (5) | Everything composed: primed config reaching the runtime, indexing/search, mid-stream cancellation, restart losing worker state, engine-named faults |

## 9. Migration status

| Phase | Scope | Status |
|---|---|---|
| 1 | `worker-sdk` core: contract, shell, client, transports, prime, restart, liveness | **done** |
| 2 | Repoint the app at the six plugin packages (worker URLs, `libs/index.ts`) | **done** — §9.1 |
| 3 | Kokoro adapter as the first consumer, behind its existing API (18 tests are the gate) | pending |
| 3a | FlowMDM motion engine on `worker-sdk` — the first real consumer (§7b) | **done** |
| 4 | Search worker as the next consumer — the genericity gate | pending |
| 5 | Transformers group adapters (whisper 13, background-removal 7 suites gate it) | pending |
| 6 | ONNX group, then web-llm + web-rwkv (extra ops, two-asset prime config) | pending |
| 7 | Delete the last app-side shims; leave the app with the URL map, status sink and settings | pending |

### 9.1 The adaptation, and how the cross-package URL was answered

> **Superseded 2026-12-06.** The `?worker&url` map this section argues for is gone: every engine
> now spawns its own entry with `new Worker(new URL('./worker.ts', import.meta.url))`, which two
> engines (`embeddings`, `flowmdm`) did from the start. The obligation moved to the build — each
> `inference-*` plugin must be aliased to source and excluded from `optimizeDeps` in every app (it
> is, in all three apps and both e2e configs). The rest of this section records why the map was
> chosen at the time, including the failure mode that still applies to any `?worker&url` left.

`packages/stage-ui/src/libs/inference/runtime.ts` used to import the 13 `?worker&url` paths that no
longer existed after the move. That is **invisible to `tsc`** — `vite/client` declares a wildcard
module for `*?worker&url`, so a missing target still typechecks — and fails only when Vite resolves
it, i.e. at `stage-web` build or dev-server start. It is repointed now: each entry is imported off
the plugin's `exports` map instead of `stage-ui`'s tree.

```ts
import whisperWorkerUrl from '@proj-airi/inference-transformers/whisper/worker.ts?worker&url'
```

The answer to the §10 question is that this form **works, and needs no alias**: thirteen such
imports in one throwaway application build emitted thirteen worker chunks and linked each one from
the main chunk (probe root at the repo root, `worker.format: 'es'`, the `stage-web` aliases applied
so both resolution paths were covered — package `exports` for the four un-aliased plugins, the
source alias for `inference-transformers` / `inference-onnxruntime`). Two properties are worth
recording because they are build behaviour, not guesses: each worker is bundled as its own rollup
build, and identical `?url` artifacts collapse by content hash — the 24.9 MB ORT `.wasm` was emitted
**once** even though seven of the thirteen workers import `configureOrt()`.

The cost of the form is that a package cannot do it for itself: `?worker&url` has to appear in the
app build, so adding an engine means exporting the worker from the plugin's `exports` map **and**
adding one line to `runtime.ts`. The per-engine `new Worker(new URL('./worker.ts', import.meta.url))`
form the embedding and FlowMDM engines use avoids the second step but needs a Vite alias per plugin
and cannot be used when the app owns the handle (the URL map is typed as a complete
`Record<InferenceEngineKind, string>`, and adding an engine kind without a worker is a compile error).

One dangling reference was *not* invisible and is already fixed: `libs/index.ts` re-exported the
whisper worker module (`export * from './workers/worker'`), which broke `stage-ui`'s typecheck
outright. The line was removed; the app's typecheck is green again.

## 10. Risks and open questions

- **Vite statically analyses worker URLs.** Neither layer can construct a worker from a runtime
  string; a static `?worker&url` import must happen in app or plugin code. This is why entries
  stay per-package and per-engine rather than one generic entry.
- **Cross-package `?worker&url` works — settled, with a cost.** A source-only package exporting a
  `.ts` worker entry can be imported as `<pkg>/<engine>/worker.ts?worker&url` from app code, and an
  application build emits and links the chunk (§9.1). What it buys is one line in `runtime.ts` per
  engine and no Vite alias; what it costs is that the plugin cannot do it alone. The alternative is
  proven too: a package that spawns its own entry with
  `new Worker(new URL('./worker.ts', import.meta.url))` needs a source alias but no app-side URL, and
  that is why the embeddings and FlowMDM engines use it. Neither form is invisible to `tsc`, so a
  worker entry that moves must be caught by a build.
- **Eventa's stream client ignores the context signal.** Its unary client rejects pending
  invokes when the context aborts, but `defineStreamInvoke` only watches the caller's signal, so
  a stream to a dead worker waits forever. The Eventa transport here wraps every call in its own
  controller for exactly this reason. Worth reporting upstream.
- **One worker per engine means a crash takes out only that engine.** Do not trade that for one
  worker per package without measuring the blast radius.
- **HMR.** `coordinator.ts` forces a hard reload on HMR because WebGPU allocators cannot be
  hot-swapped; the shell must keep that behaviour.
- **Open:** should the generic host detect device loss itself, or keep leaving it to a policy
  hook supplied by the GPU layer? Current answer: a policy hook — the client reports faults, the
  GPU layer classifies them.
- **Open:** does the search worker adopt the in-memory/Eventa transports, or keep its own wire
  behind the same seam? The seam makes both viable; the choice is a phase-4 decision.

## 11. References

- [RFC 0003: Local Inference Infrastructure](./rfcs/0003-local-inference-infrastructure.md) — the inference behavior this implements
- [VRAM Eviction & Standby Hibernation](./design-vram-eviction-and-standby-hibernation.md) — the ledger and residency policy
- [Local Whisper STT](./design-local-whisper-stt.md) — the reference implementation of one entry
- [Semantic Search, Browser Native](./design-semantic-search-browser-native.md) — the second worker stack
- [`packages/worker-sdk`](../packages/worker-sdk) — the generic layer
- [`packages/inference-sdk`](../packages/inference-sdk) — contract, gate, ledger, residency host, adapters
- [Rosetta Stone](./rosetta-stone.md) — canonical paths
