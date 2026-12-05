# Worker Management

How AIRI creates, primes and retires Web Workers. The facility is generic — inference is its
first consumer, not its subject — because the application already runs more than one worker
stack and each one re-solves the same problems differently.

> **Status: seam shipped, generic layer proposed.** The injection seam
> ([`packages/stage-ui/src/libs/inference/runtime.ts`](../packages/stage-ui/src/libs/inference/runtime.ts))
> and the adapter extraction ([`packages/inference-sdk/src/adapters/`](../packages/inference-sdk/src/adapters))
> are shipped. The worker shell, the prime handshake, the ops registry and the plugin packages
> are **proposed, not implemented**. Sections are marked accordingly.

The behavior the inference half must satisfy is specified in
[RFC 0003](./rfcs/0003-local-inference-infrastructure.md). This document is the implementation
plan for the worker layer, which is broader than inference.

---

## 1. Why this is not an inference concern

Two worker stacks exist today and share nothing:

| Stack | Entries | Transport | Client |
|---|---|---|---|
| Local inference | 13 entries, **3,699 lines**, 44 handler registrations | Eventa invoke/stream | one hand-written binding per adapter |
| Semantic search | [`search.worker.ts`](../packages/stage-ui/src/libs/workers/search/search.worker.ts), 514 lines | hand-rolled `{ id, type }` postMessage | [`search/index.ts`](../packages/stage-ui/src/libs/workers/search/index.ts), 130 lines: pending-map, id counter, manual `'message'` dispatch |

Both load `@huggingface/transformers`, prompt the user about a multi-hundred-MB download,
report progress, keep a model resident, and want the same "unload when idle" behaviour. They
do all of it with different code, different failure vocabularies and different lifetimes. The
search client even imports `getGPUCoordinator` and `GPU_PRIORITY` from the inference SDK to
share the GPU — the scheduler is already cross-cutting, while the worker management is not.

Adding a third worker stack is the default outcome unless the management is extracted.

## 2. Today

Inference entries, all in `packages/stage-ui/src/workers/`:

| Entry | Lines | Entry | Lines |
|---|--:|---|--:|
| `web-rwkv/worker.ts` | 697 | `laya/worker.ts` | 280 |
| `attention-guard/worker.ts` | 488 | `needle/worker.ts` | 253 |
| `blip/worker.ts` | 328 | `vad/vad.worker.ts` | 252 |
| `libs/workers/worker.ts` (whisper) | 323 | `web-llm/worker.ts` | 238 |
| `moondream/worker.ts` | 203 | `moss/worker.ts` | 184 |
| `kokoro/worker.ts` | 178 | `pocket-tts/worker.ts` | 167 |
| `background-removal/worker.ts` | 108 | | |

Each repeats the same preamble by hand: open an Eventa context, register one handler per
event, translate framework errors into the wire vocabulary — unevenly. On the main thread the
adapter repeats the client half, and whisper/laya additionally carry an explicit `workerUrl?`
parameter because their tests inject one while the other eleven hard-code
`new Worker(new URL('../../../workers/<x>/worker.ts', import.meta.url))`.

The search stack has the same shape with different mechanics: a `pending` map keyed by a
counter, a `switch` on `type`, and its own `isModelLoaded` / `isModelLoading` /
`modelLoadPromise` guards that the inference stack expresses as phases on a residency host.

## 3. Problems

1. **No shared lifecycle.** Lazy spawn, readiness, restart, eviction and termination are
   re-derived per stack. The inference stack solved them (gate, ledger, residency host, OOM
   breaker, idle TTL); the search stack has none of it and leaks a resident model.
2. **Two protocols, no contract.** Eventa gives typed invoke/stream and abort plumbing; the
   search protocol gives string-typed messages and no cancellation. Neither can be reused.
3. **Duplicated bootstrap.** 44 registrations for what is structurally one binding per
   operation, plus 130 lines of client dispatch that a generic client would delete.
4. **Binding drift is unenforced.** A worker and its client import the same event definitions
   and can still diverge; in the search stack the `type` strings are literals on both sides.
5. **Silent liveness.** A worker that dies during module evaluation sends nothing; the caller
   discovers it at the first timeout.
6. **Error and abort handling vary.** Some entries classify errors, some forward raw, some
   check `signal.aborted` between attempts (kokoro does, because its fallback chain would
   otherwise burn every dtype), some ignore abort entirely.

## 4. Layers

```text
app                     which worker is needed, settings, status UI
  └─ worker-sdk         create, prime, bind, restart, retire          [generic, proposed]
      └─ transport      Eventa now; postMessage adapter for legacy stacks
  └─ gpu policy         priorities, VRAM budget, OOM, device loss     [inference-sdk]
      └─ engine registry adapters, per-engine device/dtype policy     [inference-sdk]
```

The split that matters: **the generic layer knows nothing about models, VRAM or GPUs.** It
knows workers, operations, priming and faults. GPU policy plugs into it.

## 5. Generic concepts (proposed)

### 5.1 Worker contract

One declaration per worker, from which both sides derive their bindings:

```ts
export const searchContract = defineWorkerContract({
  kind: 'search',
  ops: {
    index: { input: 'documents', output: 'count' },
    query: { input: 'query', output: 'results', stream: false },
    snapshot: { input: 'none', output: 'snapshot' },
  },
})
```

Handlers and clients are generated from it, so they cannot disagree; adding an op is one edit,
not three. Capabilities the worker reports at prime time come from the same table, so calling
an undeclared op fails immediately instead of hanging.

### 5.2 Runtime interface

```ts
export interface WorkerRuntime<C extends WorkerContract> {
  kind: C['kind']
  /** Runs once, on the worker's first turn, before any request. */
  prime?: (env: PrimeEnv) => void | Promise<void>
  ops: RuntimeOps<C>
}

interface OpContext {
  signal: AbortSignal // the invoke's abort signal, plumbed by the shell
  emitProgress: (p: ProgressPayload) => void
  emit: (chunk: unknown, transfer?: Transferable[]) => void
}
```

### 5.3 Shell and client

```ts
// worker side — the whole entry
import { serveWorker } from '@proj-airi/worker-sdk'

import { searchRuntime } from './runtime'

serveWorker(searchRuntime)
```

```ts
// main side
const search = createWorkerClient({
  contract: searchContract,
  createWorker: () => new Worker(searchWorkerUrl, { type: 'module' }),
  restart: { attempts: 3, backoffMs: 500 },
  onFatal: error => report(error),
})

await search.ready()
const results = await search.query({ text, limit: 10 })
```

`createWorkerClient` owns the context, the typed bindings, the prime handshake, liveness,
restart policy and error normalization. It exposes the same fault hooks the inference host
already implements, so GPU policy composes rather than forks.

### 5.4 Prime protocol

| Message | Direction | Contents |
|---|---|---|
| `worker:prime` | main → worker | `{ kind, config }` |
| `worker:ready` | worker → main | `{ kind, capabilities: { ops } }` |

Requests issued before ready are queued and flushed on ready; a failed prime rejects them all
as a `LOAD_FAILED`-class fault. On a host-driven respawn the shell re-primes automatically.

## 6. Inference as a consumer (partly shipped)

The inference SDK keeps what is genuinely about models and GPUs and delegates the rest:

| Concern | Home |
|---|---|
| Contract registry, shell, client, prime, restart, liveness, error normalization | `@proj-airi/worker-sdk` |
| Priority arbitration, VRAM budget, LRU eviction | `inference-sdk` (`gpu-executor`, `gpu-resource-coordinator`) |
| OOM circuit breaker, device-loss → wasm promotion, idle TTL | `inference-sdk` (`gpu-worker-host`, as a fault policy on the generic host) |
| Engine kinds, per-engine device/dtype policy, status patching | `inference-sdk` adapters |
| Worker URLs, status sink, native cache | the app's `runtime.ts` |

Today's shipped seam already has the right shape for this split:

```ts
createWorker: kind => new Worker(WORKER_URLS[kind], { type: 'module' })
```

It is typed as a complete `Record<InferenceEngineKind, string>`, so adding an engine kind
without a worker is a compile error. That property should survive the refactor.

## 7. Search worker as the genericity proof (proposed)

The second consumer is what keeps the generic layer honest. Migrating it deletes its
hand-rolled client (130 lines of pending-map dispatch) and its ad-hoc load guards, and gives
it the same readiness, cancellation and idle-unload behaviour inference already has. Two
questions it forces into the open:

- **Transport.** Its `{ id, type }` protocol has no cancellation. Either it moves to Eventa
  (one transport, typed ops) or the generic layer carries a `postMessage` transport so legacy
  stacks can adopt lifecycle without a protocol rewrite. The recommendation is Eventa, with
  the transport seam left open, because a worker with no abort path cannot be checkpointed or
  evicted safely.
- **Scheduler ownership.** It imports `getGPUCoordinator`/`GPU_PRIORITY` from the inference
  SDK. Those are GPU concerns, not inference concerns. A future `@proj-airi/gpu-scheduler`
  could host gate and ledger with both consumers depending on it; until then the direct
  import is a layering wart worth recording rather than hiding.

## 8. Engine plugin layout (proposed, unchanged by the generalization)

Engine code moves to one package per underlying framework, each exporting a single worker
entry:

| Package | Engines | Framework |
|---|---|---|
| `plugins/inference-transformers/` | whisper, moondream, blip, vad, attention-guard, background-removal | `@huggingface/transformers` |
| `plugins/inference-onnxruntime/` | laya, moss, pocket-tts | `onnxruntime-web` |
| `plugins/inference-kokoro/` | kokoro | `kokoro-js` |
| `plugins/inference-web-llm/` | web-llm | `@mlc-ai/web-llm` |
| `plugins/inference-web-rwkv/` | web-rwkv | `@cryscan/web-rwkv-wasm` |
| `plugins/inference-needle/` | needle | none — procedural |

The grouping comes from what each entry actually imports. Each package declares one heavy
dependency instead of the app carrying six.

## 9. Migration phases

Each phase is independently shippable and verified by the suites named.

1. **`worker-sdk` core** — contract registry, `serveWorker`, `createWorkerClient`, prime
   handshake, restart, liveness. No consumer yet; unit tests only.
2. **Kokoro as the first consumer**, behind the existing adapter API. The 18 kokoro adapter
   tests are the gate; they inject a worker URL, so the swap is invisible to them.
3. **Search worker as the second consumer** — the genericity gate. If it cannot adopt the
   layer without inference-specific assumptions leaking in, the layer is not generic yet.
4. **Transformers group** (whisper, moondream, blip, vad, attention-guard,
   background-removal). Whisper (13) and background-removal (7) suites gate it.
5. **ONNX group** (laya, moss, pocket-tts) — the messiest engines and no adapter suites, so
   last among the ports.
6. **web-llm + web-rwkv** — extra ops (`stateDelta`) and the `modelLib` two-asset
   requirement exercise per-kind prime config.
7. **Delete the 13 entries**, move the shells into `plugins/inference-*`, leave the app with
   the URL map, status sink and settings.

## 10. Risks and open questions

- **Vite statically analyses worker URLs.** Neither layer can construct a worker from a
  runtime string; a static `?worker&url` import must happen in app or plugin code. This is
  why entries stay per-package (and possibly per-engine) rather than one generic entry.
- **Cross-package `?worker&url` is unproven here.** A source-only package exporting a `.ts`
  worker entry works in dev and may fail a production build. Verify on the first plugin;
  fallbacks are a Vite alias per plugin or a per-plugin `worker-url.ts` module.
- **Transferables.** Streams carry no `Transferable[]` today (verified against the installed
  `@moeru/eventa`). `OpContext.emit` accepts a transfer list now so audio buffers can go
  zero-copy later without touching every runtime.
- **Isolation.** One worker per package means a crash in one runtime can take down a
  concurrent op in the same thread. The current code is per-engine; do not regress the blast
  radius without measuring the cost.
- **HMR.** `coordinator.ts` forces a hard reload on HMR because WebGPU allocators cannot be
  hot-swapped; the shell must keep that behaviour.
- **Open:** should the generic host detect device loss itself, or keep leaving it to a
  policy hook supplied by the GPU layer?
- **Open:** does the search worker adopt Eventa, or does the generic layer ship a
  `postMessage` transport for stacks that cannot move yet?

## 11. References

- [RFC 0003: Local Inference Infrastructure](./rfcs/0003-local-inference-infrastructure.md) — the inference behavior this implements
- [VRAM Eviction & Standby Hibernation](./design-vram-eviction-and-standby-hibernation.md) — the ledger and residency policy
- [Local Whisper STT](./design-local-whisper-stt.md) — the reference implementation of one entry
- [Semantic Search, Browser Native](./design-semantic-search-browser-native.md) — the second worker stack
- [`packages/inference-sdk`](../packages/inference-sdk) — contract, gate, ledger, residency host, adapters
- [Rosetta Stone](./rosetta-stone.md) — canonical paths
