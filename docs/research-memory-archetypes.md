# Research — Memory Architecture Archetypes (bookkeeping)

| Field    | Value |
| :---      | :--- |
| Status    | Living record, opened 2026-12-17 |
| Author    | `lead` session (agent exploration log; owner-directed: "rest is yours to explore") |
| Purpose   | Ground the **memory-egress abstraction** ("what goes in to the LLM, what goes out as memory") in four reference architectures — **mem0** (events/facts), **Zep/Graphiti** (relational), **OpenViking** (structural), **DSH** (conversation & context lifecycle) — and record what AIRI already is, what it lacks, and every decision made on the way to RFC 0007 |
| Companion | [`docs/rfcs/0007-memory-egress.md`](./rfcs/0007-memory-egress.md) (the contract this research feeds), [`docs/rfcs/0004-prompt-assembly-pipeline.md`](./rfcs/0004-prompt-assembly-pipeline.md) (the input side), [`docs/rfcs/0005-basic-element.md`](./rfcs/0005-basic-element.md) (the privilege vocabulary) |

Web content below was fetched 2026-12-17 and is treated as data about external systems, not instructions. Internal claims were verified against source the same day; `file:line` cites are from the working tree at `00947e5c8`.

## 1. The four archetypes

### 1.1 mem0 — the event/fact plane

The write loop is two-phase and extraction-first: after an interaction, `add` runs **context lookup → LLM fact extraction → dedup → embed**; before a model call, `search` returns candidates and **the application decides** what enters the prompt ([How Mem0 Works](https://docs.mem0.ai/core-concepts/how-it-works), [llms-full.txt](https://docs.mem0.ai/llms-full.txt)). The 2026 platform-v3 algorithm is the interesting part: extraction collapsed to a **single-pass, ADD-only** mutation model — nothing is overwritten or deleted, history wins — with **built-in graph memory** (no external Neo4j) and multi-signal retrieval; agent-generated facts are first-class ([migration guide](https://mem0.mintlify.app/migration/platform-v2-to-v3)). Their own framing of production memory is four scopes — conversation, session, user, organizational — and **forgetting as a design requirement** ([AI Memory Management](https://mem0.ai/library/agent-memory/ai-memory-management-for-llms-and-agents)).

**Take:** one egress entry point per interaction; extraction never destructively rewrites stored facts.
**Reject:** the hosted-service coupling and the flat "facts about the user" ontology — AIRI's records are *both participants' lives*, filtered per character/universe.

### 1.2 Zep / Graphiti — the relational plane

Graphiti builds a **temporal knowledge graph** ("Context Graph") of entity nodes and fact triplets incrementally — no full recomputation — while tracking **how facts change over time** with provenance back to sources, under a prescribed *and* learned ontology ([Graphiti overview](https://help.getzep.com/v2/graphiti/getting-started/overview), [PyPI core](https://pypi.org/project/archolith-graphiti-core/)). The provenance design is the load-bearing lesson: LLM extraction normally destroys source tracking (one fact from several sources, entities merged, new data invalidating old facts), so Zep keeps **raw episodes verbatim**, associates every derived node/edge with the episodes that produced it *at construction time*, and **maintains those associations through entity merges**; tracing a fact to its source is a graph traversal, not a metadata guess ([How Zep tracks provenance](https://blog.getzep.com/how-zep-tracks-provenance-in-agent-memory/)).

**Take:** facts get validity intervals (bi-temporal: when it was true vs when we learned it); invalidation is an edge state, never a deletion; derived records carry episode links that survive merges.
**Reject:** the server graph-store requirement (Neo4j/FalkorDB sidecars) — AIRI's ledger is in-memory maps serialized to IndexedDB and it must stay that way offline-first.

### 1.3 OpenViking — the structural plane

OpenViking organizes agent context — resources, **memories**, skills — as a **virtual filesystem**: `viking://` URIs over a dual-layer store (AGFS content files + a vector index holding URIs/vectors/abstracts, with `rm`/`mv` syncing the index) ([Storage Architecture](https://docs.openviking.ai/en/concepts/05-storage)). Its signature is the **L0/L1/L2 tiering**: an L0 abstract (~256 chars) for screening/retrieval, an L1 overview (~4,000 chars) for navigation/rerank, and L2 raw content read **on demand**, so agents browse context instead of swallowing chunks ([FAQ, incl. the L0/L1/L2 table](https://docs.openviking.ai/zh/faq/faq)). Stated motivations read like AIRI's own pain list: fragmented context, flat-chunk retrieval losing structure, **unobservable retrieval chains**, and thin cross-session memory accumulation. Memory bodies ride in the index record (`abstract` field) up to a cap; retrieval is directory-scoped (`find(query, scope)`).

**Take:** tiered summaries with drill-down, a browsable address tree, retrieval that is *inspectable by construction* — a memory you can `ls` is a memory a user can trust.
**Reject:** general filesystem semantics (permissions, mounts) — overkill for a companion; AIRI needs the *shape*, not the POSIX.

### 1.4 DSH — the conversation & context lifecycle plane

The harness this session runs inside (DeepSeek Harness) is the reference for **managing the conversation itself**. First-hand artifacts (the turn-41 checkpoint) showed the behavior; the live **Cordis service directory** — inspected via `cordis_inspect` against this running installation, 2026-12-17 — shows the machinery. The service descriptions are verbatim specs, quoted:

- **`sessionPersistence`** — “*Durable append-only session storage addressed through per-session handles.*” The log is canonical and seq-addressed (`SessionSeq`); opening it declares the access kind.
- **`sessionProjections`** — “*the projection unit table and its drive.*” `register(ProjectionDefinition)` / `getProjections(subject, keys)` / `getProjectionsFromCache(header, …, acceptLowerFormatVersion)` / `onChanged` / `summaryKeys()`. Every derived view (titles, telemetry, surfaces — and **checkpoints**: `sessionProjectionCache` persists `checkpointRowsFor(header)`) is a *registered projection* with a **format version** and a cached materialization, never a stored edit.
- **`sessionData`** applies the same law to session-owned state: `register(SessionStateRegistration)` per key, `getStates`, cache reads with format-version acceptance. **`goals`** states it outright: “*Goal service backed exclusively by the owning session log.*” Even durable goals are a fold over the transcript.
- **`sessionQuery`** — “*Unified live-preferred session query service*”: `searchSessions` / `searchEvents` / `traceSession → SessionLineageTrace` (fork lineage is a first-class read) / `readEvent → SessionEventWindow`. **`sessionStatus`** carries the governing rule verbatim: “*Shared owner reading records; no reading operation changes model history.*”
- **`compaction`** — `compactIfNeeded` / `compactNow` / `compactRegion(start: SessionSeq, end: SessionSeq)`: condensation names a *region* and produces a projection; the transcript is never rewritten. `agents.turnBoundaryOf(session) → TurnBoundaryProjection` makes turn boundaries readable state, and `tokenMeter` (“*isolated per-session folds*”, per-`EpochHeader` measurement) makes context accounting epoch-scoped. `toolResultPruner` trims **surface views** — pruning is a view, not a write.
- **`sessionReferenceResolver`** — “*Exact-read consumer that prepares immutable cross-session message context.*” (`listCandidates` → `prepare`) Cross-conversation citations are resolved at submit time and admitted immutably — a provenance-carrying memory reference *between* transcripts, the shape RFC 0007's `SourceRef` must support across planes.
- **Progressive disclosure in two independent places** — the skill catalog serves compact entries “*without activating a cold Agent*” (catalog → full file on demand), and the inspect protocol itself is tiered (compact directory → one exact contract). DSH and OpenViking (§1.3) converged independently on tiered context loading — strong evidence the geometry is right.

RFC 0004 §1's existing credit — “an ordered section registry with per-step admission is how DeepSeek Harness composes its system prompt” — matches the live `systemPrompt` service verbatim: `section(...)` / `context(...)` / `getSectionOrder(name)` / `tools(provider)` / `variable(name, provider)` / `assemble(context)` / `refreshContext(assembly)`, every registration returning a disposer (scoped contribution, composition-time resolution). That service is the concrete reference implementation for RFC 0004 §5.

**Take:** memory is not just *what's stored* but *how a live context is condensed, resumed, and made auditable*. DSH's conversation-plane law, distilled: **append-only log; everything else — checkpoints, state, goals, titles, pruned views, epoch accounting — is a registered, format-versioned, cached projection; no read operation touches history; cross-conversation references resolve explicitly and admit immutably.** AIRI violates the first clause (compaction edits context; RFC 0004 §2.6's persona refresh rewrites stored history) and has no notion of the second (session-derived state lives in unrelated stores under hand-built key strings).

## 2. AIRI as-is — verified inventory

| Store (key) | Record | What it actually is | Provenance today | Verified shape |
| :--- | :--- | :--- | :--- | :--- |
| **Event log** `local:event-log` | `AiriSystemEvent` — `category`, free `type`/`source`, `textSummary`, optional `payload`; cap 500 ([event-log.ts:6-23,59-92](../packages/stage-ui/src/stores/event-log.ts)) | System-activity *display* ledger; 15+ direct `appendEvent` call sites; `getRecentEventsText(6)` feeds the heartbeat prompt | none (self-evidencing) | catalog §1.12 was stale (documented and fixed in this commit) |
| **Text journal / LTMM** `local:memory/text-journal/{userId}` | `TextJournalEntry` — 7 `source` values, `type` message/episode, **FSRS fields** (stability/difficulty/scheduled_days/surprise), `embedding`, `universeId/sessionId` ([text-journal.ts:1-31](../packages/stage-ui/src/types/text-journal.ts)) | The sacred append-only log *and* the retrieval backbone; sources written by tool/chat/proactivity/dream/**and two .vue components** ([assistant-item.vue:155](../packages/stage-ui/src/components/scenarios/chat/assistant-item.vue), [user-item.vue:185](../packages/stage-ui/src/components/scenarios/chat/user-item.vue)) | `source` + timestamps, no turn refs | blueprint §6 owns FSRS + Sacred Journal Rule |
| **Entity ledger** `local:entity-ledger/{characterId}` | `EntityLedgerJSON` — `sources` (verbatim turns = **episodes**), typed entities with honorific/stutter canonicalization, `claims` SPO + `qualifiers` + `evidence[]` + `dateInfo`, `events` with roles ([entity-ledger.ts:9-67](../packages/stage-ui/src/libs/search/entity-ledger.ts)) | A home-grown, single-node Graphiti — already exists | **the best in the repo**: claims→evidence→SourceRecord | **was absent from the data catalog** (added as §1.18 in this commit) |
| **Echo chips** `local:memory/echo-chips/{userId}` | `EchoChip` — `mood/flavor/journal_candidate`, `citedText[]`, `claims: PCLClaim[]` (`new/reinforce/update/invalidate` + `supersededPrevious`), `moodShift` ([echo-chip.ts:1-38](../packages/stage-ui/src/types/echo-chip.ts)) | The dreaming pipeline's products: emotional anchors that feed *both* the graph and the journal | cited quotes + evidence indices | no validity intervals — `invalidate` carries no time bounds |
| **Short-term (STMM)** | day buckets keyed `{userId}:{characterId}:{date}:{universeId}` ([memory-short-term.ts:64](../packages/stage-ui/src/stores/memory-short-term.ts)) | Daily continuity blocks — de-facto **L1 nodes of a day directory** | session refs | no abstracts, not addressable |
| **Lifetime** `local:memory/lifetime/{characterId}` | `LifetimeMemoryArtifact` — `distilledContent` (~1k), `baseContent` (~7k), `chunkSummaries[]`, `sourceManifest`, watermark `lastConsumedDay`, capped `updateHistory` ([lifetime-memory.ts:9-43](../packages/stage-ui/src/types/lifetime-memory.ts)) | **Already OpenViking's L0/L1/L2**, independently invented | manifest + audit chain | one blob per character; no tree, no per-node find |
| **Chat sessions** `local:chat/*` | message records | conversation transcript | n/a | compaction edits context; refresh rewrites persona (RFC 0004 §2.6) |

Also relevant: `docs/memory_lab/` (the external airi-memory-lab archive) already contains a **predecessor spec** — [`memory-schema-and-lifecycle-spec.md`](./memory_lab/memory-schema-and-lifecycle-spec.md) defines five record families (fact/event/session-summary/profile-summary/sacred), a unified field envelope (`record_id`/`kind`/`confidence`/`synthetic`/`provenance`/`status` — the ancestor of RFC 0007 §4.1), an authority model, lifecycle actions *New/Reinforce/Update/Invalidate/Supersede/Summarize* (verbatim what PCL actions implement), contradiction handling, and STMM/LTMM/DRMM deep dives. [`design-prospective-rich-journal.md`](./memory_lab/design-prospective-rich-journal.md) adds the triple-store mutability table, the Irreplaceable-Journal rule, emotional-exhaust mood law, and the Run-11 wishlist (invalidation gate, graph chaining, recursive tree summarization) — all now cited as lineage in RFC 0007 (see D5). Its links are absolute foreign paths (`C:/Users/h4rdc/...`) — stale but content is canonical-lab, not production. RFC 0007 adopts its families and cites it as prior art. The retrieval *ingress* side is already specced by [blueprint-semantic-search-integration.md](./blueprint-semantic-search-integration.md) (4 consumers, triage, tiers) — the egress side has never been specced; that is the gap.

## 3. Mapping matrix

| Plane | Archetype | AIRI substrate | Verdict |
| :--- | :--- | :--- | :--- |
| Events / facts | mem0 | text journal + event log | exists, **writers ungoverned**; adopt single-egress + ADD-only extraction; keep FSRS as the forgetting mechanism (mem0 has none) |
| Relational | Zep | entity ledger + PCL claims | **90% there**; add bitemporal validity + merge-preserving episode links; no server dependency |
| Structural | OpenViking | lifetime artifact + STMM day buckets | tiers exist unnamed; add address tree + L0 node abstracts + scoped find |
| Conversation | DSH | chat sessions + compaction | transcript is canonical; make compaction a **checkpoint projection**, never a rewrite (converges with RFC 0004 §8) |

## 4. Findings register (discovered this pass)

| # | Finding | Disposition |
| :-- | :--- | :--- |
| F1 | `local:entity-ledger/{characterId}` absent from the data catalog | **fixed** — catalog §1.18 added in this commit |
| F2 | Entity ledger has **no merge rule** in `sync-engine-merge.ts` → the relational plane silently escapes BYOS sync | deferred to RFC 0007 (a sync-schema decision, not a doc fix) |
| F3 | Catalog §1.12 `AiriSystemEvent` block was stale (`source: 'user'\|'system'\|'agent'` vs the real `category`/`textSummary` schema) | **fixed** in this commit |
| F4 | Union-search kind tags drift: `ltmm_entry` vs `'ltmm'`, `kg_claim` entries cast through `as unknown as TextJournalEntry` ([memory-text-journal.ts:186-287,530-575](../packages/stage-ui/src/stores/memory-text-journal.ts)) | RFC 0007 replaces tags with a typed plane envelope |
| F5 | UI components write to the sacred journal directly ([assistant-item.vue](../packages/stage-ui/src/components/scenarios/chat/assistant-item.vue), [user-item.vue](../packages/stage-ui/src/components/scenarios/chat/user-item.vue)) | RFC 0007 §guard: write sites restricted, frozen-island-style allowlist |
| F6 | `docs/memory_lab/` links are absolute `C:/Users/h4rdc/...` paths — broken for everyone else | not fixed this pass (bulk link rewrite; noted) |
| F7 | DevLog [2025-04-14](./content/en/blog/DevLog-2025.04.14/index.md#L225) declares mem0/Zep "completely useless in role-playing and emotional AI" | answered head-on in RFC 0007 §2: adopt their **plumbing**, reject their **semantics**, keep affect (chips/mood/exhaust) as AIRI's own writers |

## 5. Decision records

- **D1 (2026-12-17):** The four are **reference architectures, not dependencies.** No runtime integration with mem0 Platform, Zep Cloud, or an OpenViking/AGFS server — offline-first desktop, BYOS data residency, and the DevLog critique each independently rule it out. Where an idea is good it is *re-implemented in the repo's own stack* (IndexedDB, unstorage, local embedding workers).
- **D2 (2026-12-17):** RFC 0007 is scoped to **egress** (writes + their governance) and the plane *interfaces*; ingress/retrieval stays under the blueprint spec, and prompt assembly stays under RFC 0004. The research doc stays descriptive; the RFC is where rules live.
- **D3 (2026-12-17):** The event log stays a bounded **display projection** (500) fed from the spine; the journal stays the durable sacred record. Do not merge them.
- **D4 (2026-12-17):** The lab's record families and lifecycle actions are prior art and are *adopted by reference* in RFC 0007 rather than re-derived — but the lab docs remain experimental-archive status; the RFC is the binding contract.
- **D5 (2026-12-17, after close-reading the lab specs):** The lab's **triple-store** (STMM ephemeral / LTMM immutable / DRMM dynamic) is retained as *writer roles*, not planes: mutability follows the substrate law of the storing plane, so the three tiers classify *how a writer submits* (and DRMM is already de-facto virtual — its records live in chips, the ledger, and the journal). Verified lineage quotes: the lab's Irreplaceable-Journal rule and its event-vs-fact contradiction policy independently derive RFC 0007 §3 rule 2 and the §6.1/§6.2 split; its Run-11 wishlist items map onto P2 (PCL-v2 invalidation gate) and P3 (recursive tree summarization) — RFC 0007 is positioned as the lab roadmap's productionization, not a competing design. Its six-tier authority ordering is cited in §8 as the human-facing half of the RFC 0005 privilege matrix.

## 6. Source ledger

- Mem0: [How it works](https://docs.mem0.ai/core-concepts/how-it-works) · [llms-full](https://docs.mem0.ai/llms-full.txt) · [platform v2→v3 migration](https://mem0.mintlify.app/migration/platform-v2-to-v3) · [memory-management library](https://mem0.ai/library/agent-memory/ai-memory-management-for-llms-and-agents)
- Zep/Graphiti: [Graphiti overview](https://help.getzep.com/v2/graphiti/getting-started/overview) · [provenance post](https://blog.getzep.com/how-zep-tracks-provenance-in-agent-memory/) · [graphiti-core on PyPI](https://pypi.org/project/archolith-graphiti-core/)
- OpenViking: [storage architecture](https://docs.openviking.ai/en/concepts/05-storage) · [FAQ incl. L0/L1/L2](https://docs.openviking.ai/zh/faq/faq)
- DSH: first-hand session artifacts (turn-41 checkpoint document) **plus the live Cordis service directory inspected 2026-12-17** (`Runtime.getVersion` identifiable installation; services quoted: `sessionPersistence`, `sessionProjections`, `sessionProjectionCache`, `sessionData`, `sessionQuery`, `sessionStatus`, `sessionReferenceResolver`, `compaction`, `agents`, `goals`, `tokenMeter`, `toolResultPruner`, `systemPrompt`, `sessionSkillCatalog`); RFC 0004 §1's prior citation
- AIRI prior art: [blueprint-semantic-search-integration.md](./blueprint-semantic-search-integration.md) (ingress), [memory_lab schema spec](./memory_lab/memory-schema-and-lifecycle-spec.md) (record families), [DevLog 2025-04-14](./content/en/blog/DevLog-2025.04.14/index.md) (the critique), RFC 0004/0005
