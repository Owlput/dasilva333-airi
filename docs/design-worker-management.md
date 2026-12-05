# Worker Management

How AIRI creates, primes and retires Web Workers. The facility is generic — inference is its
first consumer, not its subject — because the application already runs more than one worker
stack and each one re-solved the same problems differently.

> **Status.** Two of three pieces are shipped. The injection seam
> ([`packages/stage-ui/src/libs/inference/runtime.ts`](../packages/stage-ui/src/libs/inference/runtime.ts))
> and the adapter extraction ([`packages/inference-sdk/src/adapters/`](../packages/inference-sdk/src/adapters))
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
| Semantic search | [`search.worker.ts`](../packages/stage-ui/src/libs/workers/search/search.worker.ts) | hand-rolled `{ id, type }` postMessage | [`search/index.ts`](../packages/stage-ui/src/libs/workers/search/index.ts): pending-map, id counter, manual `'message'` dispatch |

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

## 6. Inference as a consumer (pending)

The inference SDK keeps what is genuinely about models and GPUs and should delegate the rest:

| Concern | Home | Status |
|---|---|---|
| Contract registry, shell, client, prime, restart, liveness, error normalization | `@proj-airi/worker-sdk` | shipped, unused by inference |
| Priority arbitration, VRAM budget, LRU eviction | `inference-sdk` (`gpu-executor`, `gpu-resource-coordinator`) | shipped |
| OOM circuit breaker, device-loss → wasm promotion, idle TTL | `inference-sdk` (`gpu-worker-host`) | shipped |
| Engine kinds, per-engine device/dtype policy, status patching | `inference-sdk` adapters | shipped |
| Worker URLs, status sink, native cache | the app's `runtime.ts` | shipped, now stale (§9.1) |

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
package per underlying framework. Entry points stay **per engine** inside each package, so the
blast radius of a crash is unchanged: one worker per engine, as today.

| Package | Engines | Files | Lines | Framework |
|---|---|--:|--:|---|
| [`plugins/inference-transformers`](../plugins/inference-transformers) | whisper, vad, blip, moondream, attention-guard (+ `engine/`), background-removal | 10 | 2,764 | `@huggingface/transformers` (+ `tesseract.js` for the OCR stage) |
| [`plugins/inference-onnxruntime`](../plugins/inference-onnxruntime) | laya, moss, pocket-tts | 9 | 11,134 | `onnxruntime-web` (9,152 of those lines are vendored `.js`) |
| [`plugins/inference-kokoro`](../plugins/inference-kokoro) | kokoro | 1 | 178 | `kokoro-js` |
| [`plugins/inference-web-llm`](../plugins/inference-web-llm) | web-llm | 1 | 238 | `@mlc-ai/web-llm` |
| [`plugins/inference-web-rwkv`](../plugins/inference-web-rwkv) | web-rwkv, `cache`, `safetensors`, `stop` | 6 | 1,829 | `@cryscan/web-rwkv-wasm` (plus a 1.45 MB vocab JSON) |
| [`plugins/inference-needle`](../plugins/inference-needle) | needle | 1 | 253 | none — procedural |

Every package is private, source-only (no build step, `exports` point at `src/*.ts`), declares
exactly the framework it needs, and typechecks on its own. Each moved file was byte-identical to
its source at move time, so history follows across the rename.

What stayed in the app, and why:

- `workers/vad/{index,manager,vad}.ts` — the main-thread `VAD`/`createVADStates` classes. They
  import app code (`libs/audio/vad`, the inference barrel): app policy, not engine code.
- `workers/kokoro/{index,types,constants}.ts` — the legacy `KokoroWorkerManager` and the UI
  model/voice catalog (`KOKORO_MODELS`, `getKokoroVoiceList`).
- `libs/workers/search/` — the second stack (§3).
- `libs/workers/types.ts` — legacy message shapes for the pre-Eventa protocols. Now dead: the
  whisper worker was its last consumer. Delete it in the adaptation pass.

## 8. Verification

```bash
pnpm -F @proj-airi/worker-sdk typecheck   # tsc --noEmit
pnpm -F @proj-airi/worker-sdk test        # 6 files / 64 tests, node environment
pnpm -F @proj-airi/inference-sdk test     # 12 files / 161 tests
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
| 2 | Repoint the app at the six plugin packages (worker URLs, `libs/index.ts`) | pending — §9.1 |
| 3 | Kokoro adapter as the first consumer, behind its existing API (18 tests are the gate) | pending |
| 4 | Search worker as the second consumer — the genericity gate | pending |
| 5 | Transformers group adapters (whisper 13, background-removal 7 suites gate it) | pending |
| 6 | ONNX group, then web-llm + web-rwkv (extra ops, two-asset prime config) | pending |
| 7 | Delete the last app-side shims; leave the app with the URL map, status sink and settings | pending |

### 9.1 The adaptation gap, exactly

`packages/stage-ui/src/libs/inference/runtime.ts` still imports the 13 `?worker&url` paths that
no longer exist. This is **invisible to `tsc`** — `vite/client` declares a wildcard module for
`*?worker&url`, so a missing target still typechecks — and fails only when Vite resolves it, i.e.
at `stage-web` build or dev-server start. Nobody should read "stage-ui typechecks" as "the app
builds" until this is repointed.

One dangling reference was *not* invisible and is already fixed: `libs/index.ts` re-exported the
whisper worker module (`export * from './workers/worker'`), which broke `stage-ui`'s typecheck
outright. The line was removed; the app's typecheck is green again.

## 10. Risks and open questions

- **Vite statically analyses worker URLs.** Neither layer can construct a worker from a runtime
  string; a static `?worker&url` import must happen in app or plugin code. This is why entries
  stay per-package and per-engine rather than one generic entry.
- **Cross-package `?worker&url` is still unproven here.** A source-only package exporting a `.ts`
  worker entry may work in dev and fail a production build; the six packages now exist, so phase
  2 is where this gets answered. Fallbacks: a Vite alias per plugin, or a per-plugin
  `worker-url.ts` module.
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
