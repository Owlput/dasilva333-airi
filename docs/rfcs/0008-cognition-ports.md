# RFC 0008 — Cognition Ports

| Field      | Value |
| :--- | :--- |
| Status     | Draft, for review |
| Package    | `@proj-airi/stage-ui` (`src/libs/cognition/`); adapters live in the `plugins/inference-*` packages beside today's engines |
| Vocabulary | a **port** is a named cognitive role with typed input and output schemas; an **engine** is one adapter answering a port; a **tier** is a quality/cost/latency class a call demands; a **floor** is what a port returns when every engine failed; a **lane** is a transport an engine wraps (in-process worker, on-device model, remote completion service, fast classifier) |
| Area       | every neural-network call the memory system makes — extraction, summarization, ranking, embedding, entity resolution, scene perception |
| Companions | RFC 0007 (egress events are the outputs these ports produce), RFC 0005 (ports are parties: they need identity, rule, clock), RFC 0004 (the input side; its budget/admission machinery is reused), [`docs/research-memory-archetypes.md`](../research-memory-archetypes.md) |
| Owner condition | recorded verbatim in the directive ledger (2026-12-17): LLMs and other neural networks **may be used in any part of the memory system**, on the condition of **explicit interfaces between components, "like the model driver sdk do"** — this RFC is that interface |

## 1. Summary

Memory already runs on models — embedding, dreaming extraction, daily summaries, lifetime distillation, triage/rerank, scene perception — but each call site owns its own contract with the model: its own prompt construction, provider pick, JSON parser, timeout, and fallback (or none). One corner of the system already does it right: `libs/inference/engines.ts` names four engine capabilities, pulls their plugins lazily, and fails honestly — the same two-halves recipe as RFC 0002. This RFC generalizes that corner into **cognition ports**: a registry of named cognitive roles with typed schemas, quality tiers, privacy classes, and mandatory heuristic floors, so any component may use any model — and swapping one embedding engine for another, moving day summaries from an on-device engine to a remote completion service, or choosing a stronger engine for contradiction resolution is a binding change, not a code change.

## 2. Motivation — evidence from the tree

- **The good seam exists.** [engines.ts:24-28](../../packages/stage-ui/src/libs/inference/engines.ts) defines `EngineCapability = Extract<ProviderPluginService, 'streamInputTranscription' | 'configureEmbeddingStatusSink' | 'embeddingSearchWorker' | 'exportMotionToVRMA'>`; features `await ensureEnginesLoaded()` then `requireEngineCapability(name)` ([layered-memory.ts:35-39](../../packages/stage-ui/src/libs/search/layered-memory.ts): *"This module imports no engine package"*). Boot carries no engine; the first touch pays; a failed module is reported, and the capability says so. Exactly the driver contract's shape — but only four names, and nothing else uses it.
- **The bad lanes are everywhere.** `useLLM()` is instantiated inside six memory-family stores — [echo-chips.ts:128](../../packages/stage-ui/src/stores/echo-chips.ts), [memory-lifetime.ts:411](../../packages/stage-ui/src/stores/memory-lifetime.ts), [memory-short-term.ts:161](../../packages/stage-ui/src/stores/memory-short-term.ts), [memory-text-journal.ts:639](../../packages/stage-ui/src/stores/memory-text-journal.ts), [proactivity.ts:62](../../packages/stage-ui/src/stores/proactivity.ts), [screen-watcher.ts:65](../../packages/stage-ui/src/stores/modules/screen-watcher.ts) — plus the vision orchestrator, artistry Director and nan0 module. Each hand-rolls the ask: lifetime wrote its own `callJsonMode(prompt, schema, provider, modelId, …)`; each picks provider+model from different settings paths; each invents its own abort behaviour. There is no answer to "which model produced this memory" except by luck of what was configured at that hour.
- **System-1 is an anonymous shape.** [layered-memory.ts:66-79](../../packages/stage-ui/src/libs/search/layered-memory.ts) takes `systemOneStore?: { configured, runTriage, runRerank }` — a structural typing of a capability, with timeouts as constants (`TRIAGE_TIMEOUT_MS = 2500`) and a hand-written fallback floor (`heuristicTriage`) living in the *caller*. The floor is the most valuable part and the least reusable.
- **Resource discipline is per-site folklore.** Memory-pressure stand-downs are `// NOTICE:` comments at individual call sites ([memory-text-journal.ts:162-168,209-214,299-304](../../packages/stage-ui/src/stores/memory-text-journal.ts)); nan0 dedupes embedding storms with its own rule (nan0.ts:535). GPU-resource arbitration (the coordinator store), batch caps, and worker-memory ceilings must be re-remembered by every new author instead of enforced by the seam.

## 3. The rules

**A memory component asks for a role, never for a model.** No store under `stores/` may call `useLLM()` or an engine package for internal cognition; it invokes a port. (Guard-enforceable, RFC-0002 allowlist style.)

**Every port names its floor.** A port's degradation is part of its contract: heuristic triage, recency-only ranking, verbatim-without-extraction, skip-with-marker. A port that cannot degrade declares `required: true` and the *feature* decides what failure means. `rank.triage` already proves the pattern; this makes it law instead of folklore.

**The call carries its envelope.** Tier, token budget, deadline, privacy class, and a `purpose` string that lands in the RFC-0007 provenance: every derived record answers *"port × engine × model version × tier produced me."*

**Engines are plugin-visible.** A port binding is registered at the composition root today (mirroring `registerEngineCatalogueLoaders`), and the `ProviderPluginService` lane is where a served/bundled plugin adds an engine later — the interface already has a manifest, a pull, and a capability bag; it grows the role names.

**One in-flight budget per lane.** Admission (which calls run concurrently, who stands down under memory pressure, device-compute ordering) belongs to the registry, not the caller — `shouldDegradeBackgroundWork()` moves from per-site comment to port-scheduler input, and batch caps (600 docs, 250 turns) become per-port policy values.

## 4. The contract

```ts
interface CognitionPort<TInput, TOutput> {
  id: 'extract.insights' | 'summarize.span' | 'rank.triage' | 'rank.rerank'
    | 'resolve.entities' | 'perceive.scene' | 'embed.text' // closed set, v1 (§5)
  version: number // bumped on schema change; bindings declare compatibility
  input: GenericSchema<TInput> // valibot
  output: GenericSchema<TOutput> // valibot — JSON-mode ports declare the schema to the model
  floor: (input: TInput, why: FloorReason) => TOutput | Promise<TOutput> // required (rule 2)
  defaults: { tier: Tier, budgetTokens?: number, deadlineMs?: number, privacy: Privacy }
}

type Tier = 'fast' | 'standard' | 'heavy' // non-autoregressive classifier / general model on-device / remote completion service
type Privacy = 'local-only' | 'network-allowed'

interface PortCall<TInput, TOutput> {
  port: CognitionPort<TInput, TOutput>
  input: TInput
  purpose: string // free-text why; travels into provenance
  overrides?: Partial<{ tier: Tier, budgetTokens: number, deadlineMs: number, privacy: Privacy }>
  signal?: AbortSignal
}

interface PortResult<TOutput> {
  output: TOutput
  answeredBy: { kind: 'engine', engineId: string, modelId: string, tier: Tier }
    | { kind: 'floor', reason: FloorReason } // degradation is explicit, never silent
  usage?: { tokensIn: number, tokensOut: number, ms: number }
}
```

The registry: `bind(portId, engine)` at the composition root; `engine = { id, minTier, lanes: ('worker' | 'local-model' | 'remote-completion' | 'fast-classifier')[], answer(input, ctx) }`; `call(PortCall): Promise<PortResult>` routes by tier preference → privacy filter → lane admission → schema-validate (a schema-miss is an engine fault: retry next engine, else floor) → record usage. Settings keep existing per-purpose overrides (provider/model pickers survive as *bindings UI* over `bind`), and the devtools inspector gets one port table — engine, floor-reason, usage — the memory analogue of the driver inspector.

## 5. Port inventory v1 (each verified against a current call site)

| Port | Today's bespoke code | Tier mapping | Floor (existing proof) |
| :--- | :--- | :--- | :--- |
| `embed.text` | `embeddingSearchWorker` engine (the one good lane) | standard/heavy (model-size pick) | index-without-vectors (BM25 half of hybrid-scorer keeps retrieval alive) |
| `extract.insights` | proactivity.ts dream path → chips (`claims[]`, `moodShift`, `citedText`) | heavy (quality matters, offline is fine) | chips verbatim + no claims (journal_candidate survives; graph untouched) |
| `summarize.span` | memory-short-term daily; memory-lifetime chunk→base→distill; chat compaction | standard; heavy for distill | last-summary carry-over + day marker (today's failure mode silently) |
| `rank.triage` | `runTriage` via inline shape | **fast** (in the search hot path) | `heuristicTriage` — already written, relocate |
| `rank.rerank` | `runRerank` | fast/standard | score-order (skip rerank) — already the timeout behaviour |
| `resolve.entities` | regex canonicalization + dream-time contradiction calls | fast for aliasing, heavy for supersede verdicts | label-exact match (today's regex floor) |
| `perceive.scene` | screen-watcher VLM forward, vision orchestrator, chat image analysis | heavy; the `local-only` class binds a compact on-device vision engine | pass-through-no-description marker (never block ingestion on vision) |

`affect.classify` (gates, salience, NO_REPLY decisions) stays native to the fast-classifier lane — it is a *classifier*, already behind the system-one store's own contract; the port layer wraps it only where memory consumes it (triage/rerank today).

## 6. Boundary decisions

- **Not a third provider registry.** `defineProvider` owns *models and credentials*; this owns *roles and dispatch*. A chat-completion engine binds a port by saying "for `summarize.span` at heavy tier, use the currently-selected chat provider with this system-prompt template and output schema" — resolving models through providersStore exactly as stores do today, but in one place.
- **Chat turns are not a port.** The user-facing reply (useLLM's `stream`) is a conversational act, not a cognitive service; RFC 0004 governs its assembly. Ports serve the *background mind*: extraction, consolidation, ranking, perception.
- **Training/finetune and content generation (motion, speech, and prefab-model pipelines) stay engines-of-one.** They have their own worker lanes; portability of role-shape is what memory needs, and `exportMotionToVRMA` shows the engines.ts list can hold them without pretending they are cognitive roles.
- **RFC 0007 linkage.** Every `affect.shifted`, `claim.asserted`, `observation.recorded`, `checkpoint.sealed` event's `provenance` gains `producedBy: { port, engineId, modelId, tier } | { floor: reason }`. "Which model wrote this memory" becomes answerable — the accountability half of the DevLog's emotional-AI law: her feelings must be attributable, not just appended.

## 7. Migration (freeze-and-guard, four phases)

| Phase | Work | Exit criterion |
| :--- | :--- | :--- |
| P0 | `libs/cognition/` types + registry + in-memory harness (`testing/`, mirroring the driver SDK harness); `embed.text`, `rank.triage`, `rank.rerank` bound over existing code, zero behaviour change; fixture battery records today's outputs per port | ports answer byte-identically to the inline paths on fixtures |
| P1 | The six `useLLM()` memory stores call ports; per-store prompt builders move into port templates verbatim (no prompt edits — prompt drift is out of scope); lifetime's `callJsonMode` becomes a port template example | guard script: `useLLM(` inside memory-family stores is allowlisted-empty; devtools port table live |
| P2 | Scheduler: batch caps, memory-pressure stand-down, device-compute lane admission move into the registry; per-site NOTICEs replaced by registry policy references | journal/index behaviour under simulated pressure equals today's, measured by the pressure fixtures |
| P3 | Bindings UI: memory settings pages drive `bind()`; served/bundled plugin lane may add engines (§3 rule 4) | a third-party plugin engine answers one port in an e2e (handover-style browser test, same harness family as `packages/handover-e2e`) |

Deletion of the inline lanes happens only at Phase-8-style cleanup, per the standing freeze law.

## 8. Rejected alternatives

- **Keep engines.ts and grow it by hand.** It has no schemas, no tiers, no floors, no privacy, no provenance — the four-name ad-hoc list is how every capability registry starts and how they rot.
- **Let each store adopt `inference-sdk` directly.** Re-implements provider selection six times; loses the one-question ("which engine answered?") this RFC exists to make answerable.
- **One omnibus "think(prompt)" port.** A shallow module — the interface would be as wide as the implementations; roles (extraction vs ranking vs perception) genuinely differ in tier, floor, budget, and privacy, and that difference is the value.
- **Router/agent frameworks (auto-select models at runtime).** Tier selection is *declared by the caller* in v1; learned routing may become an engine *inside* a port later, not a replacement for the registry.

## 9. Open questions

1. **Templates as data.** Port system-prompt templates (lifetime's `systemExtras`, heartbeat's envelope) — keep as in-code template objects (typed, testable) or externalize to locale-like YAML for user editing? v1 keeps code; the card `promptNote` precedent suggests users will want both.
2. **Usage accounting.** Per-port token/cost budgets — a settings surface, or RFC 0003's ledger's job?
3. **Multi-engine fan-out.** `rank.rerank` at heavy tier may *ensemble* two engines; the contract returns one answer. Add a fan-out policy to the registry, or compose ensembles as an engine-of-engines behind the port?
4. **Floor fidelity.** Should floors be recorded as first-class `answeredBy: { kind: 'floor' }` in memory provenance forever, or compacted once a real engine later re-derives the record?
5. **Embedding model migration.** Changing `embed.text`'s engine invalidates every stored vector; the port makes the *decision* visible but not cheap. Version the index? Re-embed lazily with recency priority? (This is AIRI's sharpest engine-swap problem; it deserves its own decision record before P3.)
